import React, { useEffect } from 'react'
import type { CanvasNode, CanvasView, DragState } from './canvasModel'
import { isCanvasBackgroundTarget } from './canvasHitTest'

interface CanvasBoardPointerParams {
  menu: { x: number; y: number; nodeId?: string } | null
  exportMenuOpen: boolean
  setMenu: React.Dispatch<React.SetStateAction<{ x: number; y: number; nodeId?: string } | null>>
  setExportMenuOpen: React.Dispatch<React.SetStateAction<boolean>>
  rightPanRef: { current: boolean }
  spaceRef: { current: boolean }
  viewRef: { current: CanvasView }
  dragRef: { current: DragState | null }
  viewportRef: { current: HTMLDivElement | null }
  layerRef: { current: HTMLDivElement | null }
  setSelectedEdgeId: React.Dispatch<React.SetStateAction<string | null>>
  setSelection: React.Dispatch<React.SetStateAction<Set<string>>>
  setMarquee: React.Dispatch<React.SetStateAction<{ x: number; y: number; w: number; h: number } | null>>
  nodesRef: { current: CanvasNode[] }
  selectionRef: { current: Set<string> }
  pushHistory: () => void
  applyView: (next: CanvasView) => void
}

export function useCanvasBoardPointer({
  menu,
  exportMenuOpen,
  setMenu,
  setExportMenuOpen,
  rightPanRef,
  spaceRef,
  viewRef,
  dragRef,
  viewportRef,
  layerRef,
  setSelectedEdgeId,
  setSelection,
  setMarquee,
  nodesRef,
  selectionRef,
  pushHistory,
  applyView
}: CanvasBoardPointerParams) {
  const onViewportPointerDown = (event: React.PointerEvent): void => {
    if (menu) setMenu(null)
    if (exportMenuOpen) setExportMenuOpen(false)
    if (event.button !== 2) rightPanRef.current = false
    const pan = event.button === 1 || event.button === 2 || spaceRef.current
    if (pan) {
      event.preventDefault()
      dragRef.current = {
        kind: 'pan',
        sx: event.clientX,
        sy: event.clientY,
        vx: viewRef.current.x,
        vy: viewRef.current.y,
        moved: false
      }
      return
    }
    if (event.button !== 0 || !isCanvasBackgroundTarget(event.target, viewportRef.current, layerRef.current)) return
    setSelectedEdgeId(null)
    if (!event.shiftKey) setSelection(new Set())
    dragRef.current = {
      kind: 'marquee',
      sx: event.clientX,
      sy: event.clientY,
      cx: event.clientX,
      cy: event.clientY,
      additive: event.shiftKey
    }
    setMarquee({ x: 0, y: 0, w: 0, h: 0 })
  }

  const onNodePointerDown = (event: React.PointerEvent, node: CanvasNode): void => {
    if (event.button !== 0) return
    event.stopPropagation()
    if (menu) setMenu(null)
    setSelectedEdgeId(null)
    if (spaceRef.current) {
      dragRef.current = {
        kind: 'pan',
        sx: event.clientX,
        sy: event.clientY,
        vx: viewRef.current.x,
        vy: viewRef.current.y,
        moved: false
      }
      return
    }
    let nextSelection = selectionRef.current
    if (event.shiftKey) {
      nextSelection = new Set(selectionRef.current)
      if (nextSelection.has(node.id)) nextSelection.delete(node.id)
      else nextSelection.add(node.id)
    } else if (!selectionRef.current.has(node.id)) {
      nextSelection = new Set([node.id])
    }
    setSelection(nextSelection)

    const selected = nodesRef.current.filter((n) => nextSelection.has(n.id) && !n.locked)
    if (selected.length === 0) return

    const origins = new Map<string, { id: string; x: number; y: number; w: number; h: number }>()
    for (const item of selected) {
      origins.set(item.id, { id: item.id, x: item.x, y: item.y, w: item.w, h: item.h })
      if (item.type === 'group') {
        for (const child of nodesRef.current) {
          if (child.groupId === item.id && !child.locked) {
            origins.set(child.id, { id: child.id, x: child.x, y: child.y, w: child.w, h: child.h })
          }
        }
      }
    }
    dragRef.current = {
      kind: 'move',
      sx: event.clientX,
      sy: event.clientY,
      origins: [...origins.values()],
      movingIds: new Set(origins.keys()),
      moved: false
    }
  }

  const onResizePointerDown = (event: React.PointerEvent, node: CanvasNode, dir: string): void => {
    if (node.locked) return
    event.stopPropagation()
    event.preventDefault()
    pushHistory()
    const children =
      node.type === 'group'
        ? nodesRef.current
            .filter((child) => child.groupId === node.id)
            .map((child) => ({ id: child.id, x: child.x, y: child.y, w: child.w, h: child.h }))
        : []
    const aspectRatio =
      node.type === 'image' && !node.compare
        ? node.naturalWidth && node.naturalHeight
          ? node.naturalWidth / node.naturalHeight
          : node.w / Math.max(1, node.h)
        : null
    dragRef.current = {
      kind: 'resize',
      sx: event.clientX,
      sy: event.clientY,
      id: node.id,
      dir,
      aspectRatio,
      origin: { x: node.x, y: node.y, w: node.w, h: node.h },
      children
    }
  }


  // 滚轮围绕光标平滑缩放
  useEffect(() => {
    const el = viewportRef.current
    if (!el) return
    const onWheelNative = (event: WheelEvent): void => {
      event.preventDefault()
      const rect = el.getBoundingClientRect()
      const v = viewRef.current
      const sx = event.clientX - rect.left
      const sy = event.clientY - rect.top
      const nextScale = Math.min(4, Math.max(0.1, v.scale * Math.pow(1.0015, -event.deltaY)))
      const wx = (sx - v.x) / v.scale
      const wy = (sy - v.y) / v.scale
      applyView({ scale: nextScale, x: sx - wx * nextScale, y: sy - wy * nextScale })
    }
    el.addEventListener('wheel', onWheelNative, { passive: false })
    return () => el.removeEventListener('wheel', onWheelNative)
  }, [applyView])

  return { onViewportPointerDown, onNodePointerDown, onResizePointerDown }
}
