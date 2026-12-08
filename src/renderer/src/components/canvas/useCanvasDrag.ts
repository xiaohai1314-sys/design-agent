import { useEffect } from 'react'
import { CANVAS_MIN_SIZE, computeSnap, newEdgeId, type CanvasEdge, type CanvasNode, type CanvasView, type SnapGuide } from './canvasModel'

/**
 * 画布拖拽状态机的 window 级监听（自 CanvasBoard.tsx 原样外移）：
 * pan / marquee / connect / move / resize / wall-move 等全部 drag.kind 分支。
 * 状态本体（dragRef 等 ref 与派生 setState）仍归 CanvasBoard 所有，这里只负责事件循环。
 */
/** 正在拖拽的连线预览状态（CanvasBoard 的 state 与连线层共用） */
export type ConnectingState = {
  fromId: string
  fromSide: 'left' | 'right'
  toWorld: { x: number; y: number }
}

export interface CanvasDragHandlers {
  applyGraph: (nodes: CanvasNode[], edges?: CanvasEdge[]) => void
  applyView: (view: CanvasView) => void
  clientToWorld: (clientX: number, clientY: number) => { x: number; y: number }
  pushHistory: () => void
  setMarquee: (m: { x: number; y: number; w: number; h: number } | null) => void
  setSnapGuides: (g: SnapGuide[]) => void
  setConnecting: (c: ConnectingState | null) => void
  setSelection: (s: Set<string>) => void
  setSelectedEdgeId: (id: string | null) => void
  setMenu: (m: { x: number; y: number; nodeId?: string } | null) => void
  deleteSelected: () => void
  toggleLockSelected: (id?: string) => void
  startRename: (node: CanvasNode) => void
  setNotice: (n: string | null) => void
  refs: {
    dragRef: React.MutableRefObject<DragStateLike | null>
    nodesRef: React.MutableRefObject<CanvasNode[]>
    edgesRef: React.MutableRefObject<CanvasEdge[]>
    viewRef: React.MutableRefObject<CanvasView>
    selectionRef: React.MutableRefObject<Set<string>>
    selectedEdgeRef: React.MutableRefObject<string | null>
    rightPanRef: React.MutableRefObject<boolean>
    viewportRef: React.RefObject<HTMLDivElement | null>
  }
}

import type { DragState } from './canvasModel'
type DragStateLike = DragState

/** 从节点端口开始拉线：工厂化后 CanvasBoard 只保留一行接线（新交互归 useCanvasDrag，守行数预算） */
export function createStartConnect(deps: {
  clientToWorld: (clientX: number, clientY: number) => { x: number; y: number }
  dragRef: React.MutableRefObject<DragState | null>
  setConnecting: (c: ConnectingState | null) => void
}): (event: React.PointerEvent, node: CanvasNode, fromSide?: 'left' | 'right') => void {
  return (event, node, fromSide = 'right') => {
    event.stopPropagation()
    event.preventDefault()
    const toWorld = deps.clientToWorld(event.clientX, event.clientY)
    deps.dragRef.current = { kind: 'connect', fromId: node.id, fromSide, toWorld }
    deps.setConnecting({ fromId: node.id, fromSide, toWorld })
  }
}

export function useCanvasDrag(handlers: CanvasDragHandlers): void {
  const {
    applyGraph, applyView, clientToWorld, pushHistory,
    setMarquee, setSnapGuides, setConnecting, setSelection,
    setSelectedEdgeId, setMenu, deleteSelected, toggleLockSelected,
    startRename, setNotice, refs
  } = handlers
  const { dragRef, nodesRef, edgesRef, viewRef, selectionRef, selectedEdgeRef, rightPanRef, viewportRef } = refs
  useEffect(() => {
    const onMove = (event: PointerEvent): void => {
      const drag = dragRef.current
      if (!drag) return
      if (drag.kind === 'pan') {
        const dx = event.clientX - drag.sx
        const dy = event.clientY - drag.sy
        if (Math.abs(dx) + Math.abs(dy) > 3) {
          drag.moved = true
          if ((event.buttons & 2) === 2) rightPanRef.current = true
        }
        applyView({ ...viewRef.current, x: drag.vx + dx, y: drag.vy + dy })
        return
      }
      if (drag.kind === 'marquee') {
        drag.cx = event.clientX
        drag.cy = event.clientY
        const rect = viewportRef.current?.getBoundingClientRect()
        if (!rect) return
        setMarquee({
          x: Math.min(drag.sx, event.clientX) - rect.left,
          y: Math.min(drag.sy, event.clientY) - rect.top,
          w: Math.abs(event.clientX - drag.sx),
          h: Math.abs(event.clientY - drag.sy)
        })
        return
      }
      if (drag.kind === 'connect') {
        const toWorld = clientToWorld(event.clientX, event.clientY)
        drag.toWorld = toWorld
        setConnecting({ fromId: drag.fromId, fromSide: drag.fromSide, toWorld })
        return
      }
      if (drag.kind === 'move') {
        const scale = viewRef.current.scale
        let dx = (event.clientX - drag.sx) / scale
        let dy = (event.clientY - drag.sy) / scale
        if (Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5) {
          if (!drag.moved) pushHistory()
          drag.moved = true
        }
        // 智能吸附对齐（按住 Alt 临时关闭吸附）
        if (!event.altKey && drag.origins.length > 0) {
          const minX = Math.min(...drag.origins.map((o) => o.x + dx))
          const minY = Math.min(...drag.origins.map((o) => o.y + dy))
          const maxX = Math.max(...drag.origins.map((o) => o.x + o.w + dx))
          const maxY = Math.max(...drag.origins.map((o) => o.y + o.h + dy))
          const snap = computeSnap(
            { x: minX, y: minY, w: maxX - minX, h: maxY - minY },
            drag.movingIds,
            nodesRef.current,
            6 / scale
          )
          dx += snap.dx
          dy += snap.dy
          setSnapGuides(snap.guides)
        } else {
          setSnapGuides([])
        }
        const byId = new Map(drag.origins.map((o) => [o.id, o]))
        applyGraph(
          nodesRef.current.map((node) => {
            const origin = byId.get(node.id)
            return origin ? { ...node, x: origin.x + dx, y: origin.y + dy } : node
          })
        )
        return
      }

      // 缩放节点：图片默认保持等比缩放，按住 Shift 可自由比例
      const scale = viewRef.current.scale
      const dx = (event.clientX - drag.sx) / scale
      const dy = (event.clientY - drag.sy) / scale
      const { origin, dir, aspectRatio } = drag
      let x = origin.x
      let y = origin.y
      let w = origin.w
      let h = origin.h

      if (dir.includes('e')) w = Math.max(CANVAS_MIN_SIZE.w, origin.w + dx)
      if (dir.includes('s')) h = Math.max(CANVAS_MIN_SIZE.h, origin.h + dy)
      if (dir.includes('w')) {
        w = Math.max(CANVAS_MIN_SIZE.w, origin.w - dx)
        x = origin.x + origin.w - w
      }
      if (dir.includes('n')) {
        h = Math.max(CANVAS_MIN_SIZE.h, origin.h - dy)
        y = origin.y + origin.h - h
      }

      if (aspectRatio && !event.shiftKey) {
        const dw = Math.abs(w - origin.w)
        const dh = Math.abs(h - origin.h)
        if (dw >= dh) {
          h = Math.max(CANVAS_MIN_SIZE.h, w / aspectRatio)
          if (dir.includes('n')) y = origin.y + origin.h - h
        } else {
          w = Math.max(CANVAS_MIN_SIZE.w, h * aspectRatio)
          if (dir.includes('w')) x = origin.x + origin.w - w
        }
      }

      const sx = origin.w > 0 ? w / origin.w : 1
      const sy = origin.h > 0 ? h / origin.h : 1
      const childById = new Map(drag.children.map((c) => [c.id, c]))
      applyGraph(
        nodesRef.current.map((node) => {
          if (node.id === drag.id) return { ...node, x, y, w, h, autoSized: false }
          const child = childById.get(node.id)
          if (!child) return node
          return {
            ...node,
            x: x + (child.x - origin.x) * sx,
            y: y + (child.y - origin.y) * sy,
            w: Math.max(CANVAS_MIN_SIZE.w, child.w * sx),
            h: Math.max(CANVAS_MIN_SIZE.h, child.h * sy)
          }
        })
      )
    }

    const onUp = (event: PointerEvent): void => {
      const drag = dragRef.current
      dragRef.current = null
      setMarquee(null)
      setSnapGuides([])
      setConnecting(null)
      if (!drag) return

      if (drag.kind === 'connect') {
        const pt = clientToWorld(event.clientX, event.clientY)
        const target = [...nodesRef.current]
          .sort((a, b) => b.z - a.z)
          .find(
            (n) =>
              n.id !== drag.fromId &&
              n.type !== 'group' &&
              pt.x >= n.x &&
              pt.x <= n.x + n.w &&
              pt.y >= n.y &&
              pt.y <= n.y + n.h
          )
        if (target) {
          const exists = edgesRef.current.some(
            (e) => (e.from === drag.fromId && e.to === target.id) || (e.from === target.id && e.to === drag.fromId)
          )
          if (!exists) {
            pushHistory()
            applyGraph(nodesRef.current, [
              ...edgesRef.current,
              { id: newEdgeId(), from: drag.fromId, to: target.id, kind: 'manual' }
            ])
            setNotice('已建立节点连线（点击连线按 Delete 可删除）')
          }
        }
        return
      }

      if (drag.kind !== 'marquee') return
      const rect = viewportRef.current?.getBoundingClientRect()
      if (!rect) return
      const worldA = {
        x: (Math.min(drag.sx, drag.cx) - rect.left - viewRef.current.x) / viewRef.current.scale,
        y: (Math.min(drag.sy, drag.cy) - rect.top - viewRef.current.y) / viewRef.current.scale
      }
      const worldB = {
        x: (Math.max(drag.sx, drag.cx) - rect.left - viewRef.current.x) / viewRef.current.scale,
        y: (Math.max(drag.sy, drag.cy) - rect.top - viewRef.current.y) / viewRef.current.scale
      }
      const hit = nodesRef.current
        .filter(
          (node) =>
            node.x < worldB.x &&
            node.x + node.w > worldA.x &&
            node.y < worldB.y &&
            node.y + node.h > worldA.y
        )
        .map((node) => node.id)
      const next = new Set(drag.additive ? selectionRef.current : [])
      for (const id of hit) next.add(id)
      setSelection(next)
      setSelectedEdgeId(null)
    }

    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onUp)
    return () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onUp)
    }
  }, [applyGraph, applyView, clientToWorld, pushHistory])
}
