import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowLeft,
  Download,
  ExternalLink,
  FileText,
  FolderOpen,
  Group as GroupIcon,
  Image as ImageIcon,
  LayoutGrid,
  Maximize,
  Plus,
  Send,
  StickyNote,
  Trash2,
  Ungroup
} from 'lucide-react'
import clsx from 'clsx'
import type { AgentAttachment, Deliverable } from '@shared/protocol'
import {
  CANVAS_DEFAULT_VIEW,
  CANVAS_MIN_SIZE,
  baseName,
  canvasStorageKey,
  createNodeFromPath,
  defaultNodeSize,
  isImagePath,
  loadCanvas,
  nextZ,
  newNodeId,
  saveCanvas,
  toAttachment,
  type CanvasNode,
  type CanvasView
} from './canvasModel'

type Scope = 'task' | 'global'

interface CanvasBoardProps {
  activeTaskId: string | null
  activeTaskTitle?: string
  workspaceRoot?: string
  deliverables: Array<Deliverable & { turnNumber: number }>
  onBack: () => void
  onOpenPreview: (path: string, title: string) => void
  onSendToComposer: (items: AgentAttachment[]) => void
  onSelectTask?: (taskId: string) => void
}

type DragState =
  | { kind: 'pan'; sx: number; sy: number; vx: number; vy: number; moved: boolean }
  | { kind: 'marquee'; sx: number; sy: number; cx: number; cy: number; additive: boolean }
  | { kind: 'move'; sx: number; sy: number; origins: Array<{ id: string; x: number; y: number }>; moved: boolean }
  | {
      kind: 'resize'
      sx: number
      sy: number
      id: string
      dir: string
      origin: { x: number; y: number; w: number; h: number }
      children: Array<{ id: string; x: number; y: number; w: number; h: number }>
    }

const thumbCache = new Map<string, string>()

function useThumb(path?: string): string | null {
  const [url, setUrl] = useState<string | null>(() => (path ? (thumbCache.get(path) ?? null) : null))
  useEffect(() => {
    if (!path) {
      setUrl(null)
      return
    }
    const cached = thumbCache.get(path)
    if (cached) {
      setUrl(cached)
      return
    }
    let cancelled = false
    void window.designAgent.files.readThumb(path).then((res) => {
      if (cancelled || !res.ok || !res.dataUrl) return
      thumbCache.set(path, res.dataUrl)
      setUrl(res.dataUrl)
    })
    return () => {
      cancelled = true
    }
  }, [path])
  return url
}

const Thumb: React.FC<{ path?: string; className?: string; alt?: string }> = ({ path, className, alt }) => {
  const url = useThumb(path)
  if (!url) return <div className={clsx('bg-surface-hover', className)} />
  return <img src={url} alt={alt ?? ''} draggable={false} className={clsx('object-cover', className)} />
}

function fileIconFor(path: string): React.ReactNode {
  if (isImagePath(path)) return <ImageIcon className="w-4 h-4" />
  if (/\.(pdf)$/i.test(path)) return <FileText className="w-4 h-4" />
  return <FileText className="w-4 h-4" />
}

export const CanvasBoard: React.FC<CanvasBoardProps> = ({
  activeTaskId,
  activeTaskTitle,
  workspaceRoot,
  deliverables,
  onBack,
  onOpenPreview,
  onSendToComposer,
  onSelectTask
}) => {
  const [scope, setScope] = useState<Scope>(activeTaskId ? 'task' : 'global')
  const [nodes, setNodes] = useState<CanvasNode[]>([])
  const [view, setView] = useState<CanvasView>({ ...CANVAS_DEFAULT_VIEW })
  const [selection, setSelection] = useState<Set<string>>(new Set())
  const [marquee, setMarquee] = useState<{ x: number; y: number; w: number; h: number } | null>(null)
  const [menu, setMenu] = useState<{ x: number; y: number; nodeId?: string } | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [spaceDown, setSpaceDown] = useState(false)
  const [renamingId, setRenamingId] = useState<string | null>(null)
  const [renameValue, setRenameValue] = useState('')

  const viewportRef = useRef<HTMLDivElement | null>(null)
  const layerRef = useRef<HTMLDivElement | null>(null)
  const nodesRef = useRef<CanvasNode[]>([])
  const viewRef = useRef<CanvasView>(view)
  const selectionRef = useRef<Set<string>>(selection)
  const dragRef = useRef<DragState | null>(null)
  const spaceRef = useRef(false)
  const rightPanRef = useRef(false)
  const pastRef = useRef<CanvasNode[][]>([])
  const futureRef = useRef<CanvasNode[][]>([])
  const pendingLoadRef = useRef<string | null>(null)
  const dirtyRef = useRef(false)
  const storageKeyRef = useRef('')

  nodesRef.current = nodes
  viewRef.current = view
  selectionRef.current = selection

  const storageKey = useMemo(
    () => canvasStorageKey(scope === 'task' ? activeTaskId : null),
    [scope, activeTaskId]
  )
  storageKeyRef.current = storageKey

  // 载入当前作用域的画布
  useEffect(() => {
    pendingLoadRef.current = storageKey
    dirtyRef.current = false
    const state = loadCanvas(storageKey)
    nodesRef.current = state.nodes
    viewRef.current = state.view
    setNodes(state.nodes)
    setView(state.view)
    setSelection(new Set())
    pastRef.current = []
    futureRef.current = []
  }, [storageKey])

  // 没有活动任务时回落到全局画布
  useEffect(() => {
    if (!activeTaskId && scope === 'task') setScope('global')
  }, [activeTaskId, scope])

  // 防抖持久化；切换作用域时跳过第一次（避免用旧节点的数据覆盖新画布）
  useEffect(() => {
    if (pendingLoadRef.current === storageKey) {
      pendingLoadRef.current = null
      return
    }
    dirtyRef.current = true
    const timer = window.setTimeout(() => {
      saveCanvas(storageKey, { version: 1, nodes, view, updatedAt: Date.now() })
      dirtyRef.current = false
    }, 300)
    return () => window.clearTimeout(timer)
  }, [storageKey, nodes, view])

  // 组件卸载（返回对话/切视图）时立刻冲洗未落盘的改动
  useEffect(() => {
    return () => {
      if (dirtyRef.current && storageKeyRef.current) {
        saveCanvas(storageKeyRef.current, {
          version: 1,
          nodes: nodesRef.current,
          view: viewRef.current,
          updatedAt: Date.now()
        })
        dirtyRef.current = false
      }
    }
  }, [])

  useEffect(() => {
    if (!notice) return
    const timer = window.setTimeout(() => setNotice(null), 3200)
    return () => window.clearTimeout(timer)
  }, [notice])

  const applyNodes = useCallback((next: CanvasNode[]) => {
    nodesRef.current = next
    setNodes(next)
  }, [])

  const applyView = useCallback((next: CanvasView) => {
    viewRef.current = next
    setView(next)
  }, [])

  const pushHistory = useCallback(() => {
    pastRef.current.push(nodesRef.current.map((n) => ({ ...n })))
    if (pastRef.current.length > 50) pastRef.current.shift()
    futureRef.current = []
  }, [])

  const undo = useCallback(() => {
    const prev = pastRef.current.pop()
    if (!prev) return
    futureRef.current.push(nodesRef.current.map((n) => ({ ...n })))
    applyNodes(prev)
    setSelection(new Set())
  }, [applyNodes])

  const redo = useCallback(() => {
    const next = futureRef.current.pop()
    if (!next) return
    pastRef.current.push(nodesRef.current.map((n) => ({ ...n })))
    applyNodes(next)
    setSelection(new Set())
  }, [applyNodes])

  const selectedNodes = useMemo(
    () => nodes.filter((node) => selection.has(node.id)),
    [nodes, selection]
  )

  const clientToWorld = useCallback((clientX: number, clientY: number): { x: number; y: number } => {
    const rect = viewportRef.current?.getBoundingClientRect()
    const v = viewRef.current
    if (!rect) return { x: 0, y: 0 }
    return { x: (clientX - rect.left - v.x) / v.scale, y: (clientY - rect.top - v.y) / v.scale }
  }, [])

  const isBackgroundTarget = (target: EventTarget | null): boolean => {
    const el = target as HTMLElement | null
    if (!el) return true
    return el === viewportRef.current || el === layerRef.current || el.dataset.canvasBg === '1'
  }

  // 拖动 / 框选 / 缩放的全局指针处理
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
      if (drag.kind === 'move') {
        const scale = viewRef.current.scale
        const dx = (event.clientX - drag.sx) / scale
        const dy = (event.clientY - drag.sy) / scale
        if (Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5) {
          if (!drag.moved) pushHistory()
          drag.moved = true
        }
        const byId = new Map(drag.origins.map((o) => [o.id, o]))
        applyNodes(
          nodesRef.current.map((node) => {
            const origin = byId.get(node.id)
            return origin ? { ...node, x: origin.x + dx, y: origin.y + dy } : node
          })
        )
        return
      }
      const scale = viewRef.current.scale
      const dx = (event.clientX - drag.sx) / scale
      const dy = (event.clientY - drag.sy) / scale
      const { origin, dir } = drag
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
      const sx = origin.w > 0 ? w / origin.w : 1
      const sy = origin.h > 0 ? h / origin.h : 1
      const childById = new Map(drag.children.map((c) => [c.id, c]))
      applyNodes(
        nodesRef.current.map((node) => {
          if (node.id === drag.id) return { ...node, x, y, w, h }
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

    const onUp = (): void => {
      const drag = dragRef.current
      dragRef.current = null
      setMarquee(null)
      if (drag?.kind !== 'marquee') return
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
    }

    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onUp)
    return () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onUp)
    }
  }, [applyNodes, applyView, pushHistory])

  // 右键菜单点击外部关闭
  useEffect(() => {
    if (!menu) return
    const close = (): void => setMenu(null)
    window.addEventListener('pointerdown', close)
    return () => window.removeEventListener('pointerdown', close)
  }, [menu])

  const deleteSelected = useCallback(() => {
    if (selectionRef.current.size === 0) return
    pushHistory()
    const sel = selectionRef.current
    const remaining = nodesRef.current
      .filter((node) => !sel.has(node.id))
      .map((node) => (node.groupId && sel.has(node.groupId) ? { ...node, groupId: undefined } : node))
    applyNodes(remaining)
    setSelection(new Set())
  }, [applyNodes, pushHistory])

  const groupSelected = useCallback(() => {
    const sel = nodesRef.current.filter(
      (node) => selectionRef.current.has(node.id) && node.type !== 'group'
    )
    if (sel.length < 2) {
      setNotice('至少选中两个节点才能分组')
      return
    }
    pushHistory()
    const minX = Math.min(...sel.map((n) => n.x)) - 16
    const minY = Math.min(...sel.map((n) => n.y)) - 40
    const maxX = Math.max(...sel.map((n) => n.x + n.w)) + 16
    const maxY = Math.max(...sel.map((n) => n.y + n.h)) + 16
    const group: CanvasNode = {
      id: newNodeId(),
      type: 'group',
      x: minX,
      y: minY,
      w: maxX - minX,
      h: maxY - minY,
      z: Math.max(0, Math.min(...sel.map((n) => n.z)) - 1),
      title: '分组',
      createdAt: Date.now()
    }
    const selIds = new Set(sel.map((n) => n.id))
    applyNodes([
      ...nodesRef.current.map((node) => (selIds.has(node.id) ? { ...node, groupId: group.id } : node)),
      group
    ])
    setSelection(new Set([group.id]))
  }, [applyNodes, pushHistory])

  const ungroupSelected = useCallback(() => {
    const groups = nodesRef.current.filter(
      (node) => node.type === 'group' && selectionRef.current.has(node.id)
    )
    if (groups.length === 0) return
    pushHistory()
    const ids = new Set(groups.map((g) => g.id))
    applyNodes(
      nodesRef.current
        .filter((node) => !ids.has(node.id))
        .map((node) => (node.groupId && ids.has(node.groupId) ? { ...node, groupId: undefined } : node))
    )
    setSelection(new Set())
  }, [applyNodes, pushHistory])

  // 键盘快捷键（带依赖数组避免渲染时反复解绑；输入框内打字不劫持空格）
  useEffect(() => {
    const isTyping = (target: EventTarget | null): boolean => {
      const el = target as HTMLElement | null
      if (!el) return false
      const tag = el.tagName
      return tag === 'INPUT' || tag === 'TEXTAREA' || el.isContentEditable
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (isTyping(event.target)) return
      if (event.code === 'Space') {
        event.preventDefault()
        spaceRef.current = true
        setSpaceDown(true)
        return
      }
      const mod = event.ctrlKey || event.metaKey
      if (mod && event.key.toLowerCase() === 'z') {
        event.preventDefault()
        if (event.shiftKey) redo()
        else undo()
        return
      }
      if (mod && event.key.toLowerCase() === 'y') {
        event.preventDefault()
        redo()
        return
      }
      if (mod && event.key.toLowerCase() === 'a') {
        event.preventDefault()
        setSelection(new Set(nodesRef.current.map((n) => n.id)))
        return
      }
      if (mod && event.key.toLowerCase() === 'g') {
        event.preventDefault()
        if (event.shiftKey) ungroupSelected()
        else groupSelected()
        return
      }
      if (event.key === 'Delete' || event.key === 'Backspace') {
        event.preventDefault()
        deleteSelected()
        return
      }
      if (event.key === 'Escape') {
        setSelection(new Set())
        setMenu(null)
      }
    }
    const onKeyUp = (event: KeyboardEvent): void => {
      if (event.code === 'Space' && spaceRef.current) {
        spaceRef.current = false
        setSpaceDown(false)
      }
    }
    const onBlur = (): void => {
      if (spaceRef.current) {
        spaceRef.current = false
        setSpaceDown(false)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('keyup', onKeyUp)
    window.addEventListener('blur', onBlur)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('keyup', onKeyUp)
      window.removeEventListener('blur', onBlur)
    }
  }, [deleteSelected, groupSelected, redo, undo, ungroupSelected])

  const bringToFront = useCallback(
    (id?: string) => {
      const targets = id ? [id] : [...selectionRef.current]
      if (targets.length === 0) return
      pushHistory()
      let z = nextZ(nodesRef.current)
      const set = new Set(targets)
      applyNodes(nodesRef.current.map((node) => (set.has(node.id) ? { ...node, z: z++ } : node)))
    },
    [applyNodes, pushHistory]
  )

  const onViewportPointerDown = (event: React.PointerEvent): void => {
    if (menu) setMenu(null)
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
    if (event.button !== 0 || !isBackgroundTarget(event.target)) return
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

    const selected = nodesRef.current.filter((n) => nextSelection.has(n.id))
    const origins = new Map<string, { id: string; x: number; y: number }>()
    for (const item of selected) {
      origins.set(item.id, { id: item.id, x: item.x, y: item.y })
      if (item.type === 'group') {
        for (const child of nodesRef.current) {
          if (child.groupId === item.id) origins.set(child.id, { id: child.id, x: child.x, y: child.y })
        }
      }
    }
    dragRef.current = {
      kind: 'move',
      sx: event.clientX,
      sy: event.clientY,
      origins: [...origins.values()],
      moved: false
    }
  }

  const onResizePointerDown = (event: React.PointerEvent, node: CanvasNode, dir: string): void => {
    event.stopPropagation()
    event.preventDefault()
    pushHistory()
    const children =
      node.type === 'group'
        ? nodesRef.current
            .filter((child) => child.groupId === node.id)
            .map((child) => ({ id: child.id, x: child.x, y: child.y, w: child.w, h: child.h }))
        : []
    dragRef.current = {
      kind: 'resize',
      sx: event.clientX,
      sy: event.clientY,
      id: node.id,
      dir,
      origin: { x: node.x, y: node.y, w: node.w, h: node.h },
      children
    }
  }

  // 滚轮缩放：必须用非 passive 的原生监听，React 的 onWheel 拦不住页面滚动
  useEffect(() => {
    const el = viewportRef.current
    if (!el) return
    const onWheelNative = (event: WheelEvent): void => {
      event.preventDefault()
      const rect = el.getBoundingClientRect()
      const v = viewRef.current
      const sx = event.clientX - rect.left
      const sy = event.clientY - rect.top
      const nextScale = Math.min(8, Math.max(0.05, v.scale * Math.pow(1.0015, -event.deltaY)))
      const wx = (sx - v.x) / v.scale
      const wy = (sy - v.y) / v.scale
      applyView({ scale: nextScale, x: sx - wx * nextScale, y: sy - wy * nextScale })
    }
    el.addEventListener('wheel', onWheelNative, { passive: false })
    return () => el.removeEventListener('wheel', onWheelNative)
  }, [applyView])

  const addFilesAt = useCallback(
    (items: Array<{ path: string; title: string }>, at?: { x: number; y: number }) => {
      if (items.length === 0) return
      pushHistory()
      const baseX = at?.x ?? 80
      const baseY = at?.y ?? 80
      const startZ = nextZ(nodesRef.current)
      const added = items.map((item, index) =>
        createNodeFromPath(
          item.path,
          item.title,
          baseX + (index % 4) * 284,
          baseY + Math.floor(index / 4) * 204,
          startZ + index,
          { taskId: activeTaskId ?? undefined }
        )
      )
      applyNodes([...nodesRef.current, ...added])
      setSelection(new Set(added.map((node) => node.id)))
    },
    [activeTaskId, applyNodes, pushHistory]
  )

  // 粘贴剪贴板图片到画布（输入框/备注里粘贴仍走正常文本粘贴）
  useEffect(() => {
    const onPaste = (event: ClipboardEvent): void => {
      const target = event.target as HTMLElement | null
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) {
        return
      }
      const items = Array.from(event.clipboardData?.items ?? [])
      const imageItem = items.find((item) => item.type.startsWith('image/'))
      if (!imageItem) return
      const blob = imageItem.getAsFile()
      if (!blob) return
      event.preventDefault()
      const reader = new FileReader()
      reader.onload = async () => {
        const dataUrl = String(reader.result ?? '')
        const base64 = dataUrl.replace(/^data:image\/[a-z0-9+.-]+;base64,/i, '')
        if (!base64) return
        const attachment = await window.designAgent.agent.writeTempImage({
          base64,
          name: `clipboard_${Date.now()}.png`,
          rootDir: workspaceRoot
        })
        const rect = viewportRef.current?.getBoundingClientRect()
        const at = rect
          ? clientToWorld(rect.left + rect.width / 2, rect.top + rect.height / 2)
          : { x: 120, y: 120 }
        addFilesAt([{ path: attachment.path, title: attachment.name }], at)
      }
      reader.readAsDataURL(blob)
    }
    window.addEventListener('paste', onPaste)
    return () => window.removeEventListener('paste', onPaste)
  }, [addFilesAt, clientToWorld, workspaceRoot])

  const onDrop = async (event: React.DragEvent): Promise<void> => {
    event.preventDefault()
    const files = Array.from(event.dataTransfer.files)
    if (files.length === 0) return
    const world = clientToWorld(event.clientX, event.clientY)
    const items: Array<{ path: string; title: string }> = []
    for (const file of files) {
      const filePath = (await window.designAgent.app?.getPathForFile(file)) || ''
      if (filePath) items.push({ path: filePath, title: file.name })
    }
    addFilesAt(items, world)
  }

  const addFromTask = useCallback(() => {
    if (!activeTaskId) {
      setNotice('当前没有活动任务，先打开一个任务再添加')
      return
    }
    const existing = new Set(nodesRef.current.map((node) => node.path).filter(Boolean) as string[])
    const items = deliverables
      .filter((item) => !existing.has(item.path))
      .map((item) => ({ path: item.path, title: item.title, turnNumber: item.turnNumber }))
    if (items.length === 0) {
      setNotice('本任务的交付物都已经在画布上了')
      return
    }
    pushHistory()
    const startZ = nextZ(nodesRef.current)
    const added = items.map((item, index) =>
      createNodeFromPath(item.path, item.title, 80 + (index % 4) * 284, 80 + Math.floor(index / 4) * 204, startZ + index, {
        taskId: activeTaskId,
        turnNumber: item.turnNumber
      })
    )
    applyNodes([...nodesRef.current, ...added])
    setSelection(new Set(added.map((node) => node.id)))
    setNotice(`已添加 ${added.length} 个交付物`)
  }, [activeTaskId, applyNodes, deliverables, pushHistory])

  // 按真实宽高流式分行排列：分组框带着组内子节点整体平移，避免宽卡片与分组互相重叠
  const autoLayout = useCallback(() => {
    const list = nodesRef.current
    if (list.length === 0) return
    pushHistory()
    const groupIds = new Set(list.filter((n) => n.type === 'group').map((n) => n.id))
    const topLevel = list
      .filter((n) => n.type === 'group' || !n.groupId || !groupIds.has(n.groupId))
      .sort((a, b) => a.createdAt - b.createdAt)

    const gap = 24
    const startX = 80
    const maxRowWidth = 1160
    let cursorX = startX
    let cursorY = 80
    let rowHeight = 0

    const deltaById = new Map<string, { dx: number; dy: number }>()
    for (const node of topLevel) {
      if (cursorX > startX && cursorX + node.w - startX > maxRowWidth) {
        cursorX = startX
        cursorY += rowHeight + gap
        rowHeight = 0
      }
      deltaById.set(node.id, { dx: cursorX - node.x, dy: cursorY - node.y })
      cursorX += node.w + gap
      rowHeight = Math.max(rowHeight, node.h)
    }

    applyNodes(
      list.map((node) => {
        const ownDelta = deltaById.get(node.id)
        if (ownDelta) return { ...node, x: node.x + ownDelta.dx, y: node.y + ownDelta.dy }
        const parentDelta = node.groupId ? deltaById.get(node.groupId) : undefined
        if (parentDelta) return { ...node, x: node.x + parentDelta.dx, y: node.y + parentDelta.dy }
        return node
      })
    )
  }, [applyNodes, pushHistory])

  const fitView = useCallback(() => {
    const rect = viewportRef.current?.getBoundingClientRect()
    const list = nodesRef.current
    if (!rect || list.length === 0) return
    const minX = Math.min(...list.map((n) => n.x))
    const minY = Math.min(...list.map((n) => n.y))
    const maxX = Math.max(...list.map((n) => n.x + n.w))
    const maxY = Math.max(...list.map((n) => n.y + n.h))
    const pad = 64
    const scale = Math.min(
      (rect.width - pad * 2) / Math.max(1, maxX - minX),
      (rect.height - pad * 2) / Math.max(1, maxY - minY),
      1.5
    )
    applyView({
      scale,
      x: (rect.width - (maxX - minX) * scale) / 2 - minX * scale,
      y: (rect.height - (maxY - minY) * scale) / 2 - minY * scale
    })
  }, [applyView])

  const sendSelected = useCallback(() => {
    const items = selectedNodes
      .map((node) => toAttachment(node))
      .filter((item): item is AgentAttachment => Boolean(item))
    if (items.length === 0) {
      setNotice('先选中带文件的节点')
      return
    }
    onSendToComposer(items)
  }, [onSendToComposer, selectedNodes])

  const makeCompare = useCallback(() => {
    const images = nodesRef.current.filter(
      (node) => selectionRef.current.has(node.id) && node.type === 'image' && node.path && !node.compare
    )
    if (images.length !== 2) {
      setNotice('选中两张图片才能生成前后对比')
      return
    }
    pushHistory()
    const [before, after] = images.sort((a, b) => a.createdAt - b.createdAt)
    const node: CanvasNode = {
      id: newNodeId(),
      type: 'image',
      x: Math.min(before.x, after.x),
      y: Math.max(before.y + before.h, after.y + after.h) + 24,
      w: 560,
      h: 220,
      z: nextZ(nodesRef.current),
      title: '前后对比',
      compare: {
        beforePath: before.path!,
        afterPath: after.path!,
        beforeTitle: before.title,
        afterTitle: after.title
      },
      createdAt: Date.now()
    }
    applyNodes([...nodesRef.current, node])
    setSelection(new Set([node.id]))
  }, [applyNodes, pushHistory])

  const exportPng = useCallback(async () => {
    const rect = viewportRef.current?.getBoundingClientRect()
    if (!rect) return
    setSelection(new Set())
    setMenu(null)
    await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
    const result = await window.designAgent.canvas.exportPng({
      rect: { x: rect.left, y: rect.top, width: rect.width, height: rect.height },
      suggestedName: `${activeTaskTitle || 'AI画布'}.png`
    })
    if (result.ok && result.savedPath) setNotice(`已导出：${result.savedPath}`)
    else if (!result.canceled) setNotice(result.error || '导出失败')
  }, [activeTaskTitle])

  const switchScope = (next: Scope): void => {
    if (next === scope) return
    saveCanvas(storageKey, { version: 1, nodes: nodesRef.current, view: viewRef.current, updatedAt: Date.now() })
    dirtyRef.current = false
    setScope(next)
  }

  const openMenu = (event: React.MouseEvent, nodeId?: string): void => {
    if (rightPanRef.current) {
      rightPanRef.current = false
      event.preventDefault()
      event.stopPropagation()
      return
    }
    event.preventDefault()
    event.stopPropagation()
    if (nodeId && !selectionRef.current.has(nodeId)) setSelection(new Set([nodeId]))
    const rect = viewportRef.current?.getBoundingClientRect()
    const rawX = rect ? event.clientX - rect.left : event.clientX
    const rawY = rect ? event.clientY - rect.top : event.clientY
    const x = rect ? Math.max(8, Math.min(rawX, rect.width - 180)) : rawX
    const y = rect ? Math.max(8, Math.min(rawY, rect.height - 260)) : rawY
    setMenu({ x, y, nodeId })
  }

  const addNote = (): void => {
    const size = defaultNodeSize('note')
    const rect = viewportRef.current?.getBoundingClientRect()
    const center = rect
      ? clientToWorld(rect.left + rect.width / 2, rect.top + rect.height / 2)
      : { x: 120, y: 120 }
    pushHistory()
    const node: CanvasNode = {
      id: newNodeId(),
      type: 'note',
      x: center.x - size.w / 2,
      y: center.y - size.h / 2,
      w: size.w,
      h: size.h,
      z: nextZ(nodesRef.current),
      title: '备注',
      note: '',
      createdAt: Date.now()
    }
    applyNodes([...nodesRef.current, node])
    setSelection(new Set([node.id]))
  }

  const updateNote = (id: string, note: string): void => {
    applyNodes(nodesRef.current.map((node) => (node.id === id ? { ...node, note } : node)))
  }

  const startRename = (node: CanvasNode): void => {
    setRenamingId(node.id)
    setRenameValue(node.title || '分组')
  }

  const commitRename = (): void => {
    const id = renamingId
    if (!id) return
    const next = renameValue.trim() || '分组'
    pushHistory()
    applyNodes(nodesRef.current.map((node) => (node.id === id ? { ...node, title: next } : node)))
    setRenamingId(null)
  }

  const sortedNodes = useMemo(() => {
    return [...nodes].sort((a, b) => {
      const ga = a.type === 'group' ? 0 : 1
      const gb = b.type === 'group' ? 0 : 1
      if (ga !== gb) return ga - gb
      return a.z - b.z
    })
  }, [nodes])

  const menuNode = menu?.nodeId ? nodes.find((n) => n.id === menu.nodeId) : undefined

  return (
    <div className="flex flex-col h-full min-h-0 bg-canvas">
      <header className="h-11 shrink-0 px-3 border-b border-line bg-surface/90 flex items-center gap-2">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-1 px-2 py-1 rounded-control text-muted-ink hover:text-ink hover:bg-surface-hover text-xs cursor-pointer"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          返回
        </button>
        <div className="text-sm font-semibold text-ink">AI 画布</div>
        <div className="flex items-center rounded-control border border-line overflow-hidden">
          <button
            type="button"
            disabled={!activeTaskId}
            onClick={() => switchScope('task')}
            className={clsx(
              'px-2.5 py-1 text-xs cursor-pointer disabled:opacity-40',
              scope === 'task' ? 'bg-brand text-white' : 'text-muted-ink hover:bg-surface-hover'
            )}
            title={activeTaskTitle ? `任务画布：${activeTaskTitle}` : '没有活动任务'}
          >
            任务画布
          </button>
          <button
            type="button"
            onClick={() => switchScope('global')}
            className={clsx(
              'px-2.5 py-1 text-xs cursor-pointer',
              scope === 'global' ? 'bg-brand text-white' : 'text-muted-ink hover:bg-surface-hover'
            )}
          >
            全局画布
          </button>
        </div>
        <div className="flex-1" />
        <ToolbarButton icon={<Plus className="w-3.5 h-3.5" />} label="从任务添加" onClick={addFromTask} />
        <ToolbarButton icon={<StickyNote className="w-3.5 h-3.5" />} label="备注" onClick={addNote} />
        <ToolbarButton icon={<LayoutGrid className="w-3.5 h-3.5" />} label="自动排列" onClick={autoLayout} />
        <ToolbarButton icon={<Maximize className="w-3.5 h-3.5" />} label="适应" onClick={fitView} />
        <ToolbarButton
          icon={<Download className="w-3.5 h-3.5" />}
          label="导出"
          onClick={() => void exportPng()}
        />
        <ToolbarButton icon={<Send className="w-3.5 h-3.5" />} label="送入输入框" onClick={sendSelected} />
      </header>

      <div
        ref={viewportRef}
        className={clsx(
          'relative flex-1 min-h-0 overflow-hidden',
          spaceDown ? 'cursor-grab' : 'cursor-default'
        )}
        style={{
          backgroundColor: 'var(--bg-canvas)',
          backgroundImage:
            'radial-gradient(circle, rgb(113 113 122 / 0.18) 1px, transparent 1px)',
          backgroundSize: '24px 24px'
        }}
        onPointerDown={onViewportPointerDown}
        onContextMenu={(event) => openMenu(event)}
        onDragOver={(event) => event.preventDefault()}
        onDrop={(event) => void onDrop(event)}
        data-canvas-bg="1"
      >
        <div
          ref={layerRef}
          data-canvas-bg="1"
          className="absolute inset-0 origin-top-left"
          style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})` }}
        >
          {sortedNodes.map((node) => (
            <div
              key={node.id}
              data-canvas-node={node.id}
              className={clsx(
                'absolute select-none',
                node.type === 'group' ? 'rounded-2xl border-2 border-dashed border-brand-border bg-brand-soft/20' : ''
              )}
              style={{ left: node.x, top: node.y, width: node.w, height: node.h, zIndex: node.z }}
              onPointerDown={(event) => onNodePointerDown(event, node)}
              onDoubleClick={() => {
                if (node.type === 'group') {
                  startRename(node)
                  return
                }
                if (node.compare) onOpenPreview(node.compare.afterPath, node.compare.afterTitle || '前后对比')
                else if (node.path) onOpenPreview(node.path, node.title || baseName(node.path))
              }}
              onContextMenu={(event) => openMenu(event, node.id)}
            >
              {node.type === 'group' ? (
                <div className="w-full h-full p-2">
                  {renamingId === node.id ? (
                    <input
                      autoFocus
                      value={renameValue}
                      onPointerDown={(event) => event.stopPropagation()}
                      onChange={(event) => setRenameValue(event.target.value)}
                      onBlur={commitRename}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter') commitRename()
                        if (event.key === 'Escape') setRenamingId(null)
                      }}
                      className="w-40 text-xs text-brand-deep bg-surface border border-brand-border rounded-chip px-2 py-0.5 outline-none"
                    />
                  ) : (
                    <div
                      className="inline-flex items-center gap-1 text-xs text-brand-deep bg-surface/80 border border-brand-border rounded-chip px-2 py-0.5"
                      title="双击重命名"
                    >
                      <GroupIcon className="w-3 h-3" />
                      {node.title || '分组'}
                    </div>
                  )}
                </div>
              ) : node.compare ? (
                <div className="w-full h-full rounded-card border border-line bg-surface overflow-hidden flex">
                  <div className="relative w-1/2 border-r border-line">
                    <Thumb path={node.compare.beforePath} className="w-full h-full" alt="前" />
                    <span className="absolute left-1 top-1 text-xs bg-black/60 text-white rounded px-1.5">前</span>
                  </div>
                  <div className="relative w-1/2">
                    <Thumb path={node.compare.afterPath} className="w-full h-full" alt="后" />
                    <span className="absolute left-1 top-1 text-xs bg-black/60 text-white rounded px-1.5">后</span>
                  </div>
                </div>
              ) : node.type === 'note' ? (
                <div className="w-full h-full rounded-card border border-line bg-amber-50/70 flex flex-col overflow-hidden">
                  <div className="h-6 shrink-0 px-2 flex items-center text-xs text-amber-900 border-b border-amber-200/70 dark:border-amber-700/45">
                    <StickyNote className="w-3 h-3 mr-1" />
                    备注
                  </div>
                  <textarea
                    value={node.note ?? ''}
                    onPointerDown={(event) => event.stopPropagation()}
                    onFocus={() => pushHistory()}
                    onChange={(event) => updateNote(node.id, event.target.value)}
                    placeholder="写点说明…"
                    className="flex-1 resize-none bg-transparent outline-none text-xs text-ink p-2"
                  />
                </div>
              ) : node.type === 'image' ? (
                <div className="w-full h-full rounded-card border border-line bg-surface overflow-hidden relative">
                  <Thumb path={node.path} className="w-full h-full" alt={node.title} />
                  <div className="absolute inset-x-0 bottom-0 px-2 py-1 bg-gradient-to-t from-black/55 to-transparent text-xs text-white truncate">
                    {node.title || (node.path ? baseName(node.path) : '')}
                  </div>
                </div>
              ) : (
                <div className="w-full h-full rounded-card border border-line bg-surface px-3 py-2 flex flex-col justify-center gap-1">
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="w-7 h-7 rounded-lg bg-surface-hover flex items-center justify-center text-brand shrink-0">
                      {fileIconFor(node.path ?? '')}
                    </span>
                    <div className="min-w-0">
                      <div className="text-xs font-medium text-ink truncate">
                        {node.title || (node.path ? baseName(node.path) : '')}
                      </div>
                      <div className="text-xs text-subtle-ink truncate">
                        {node.path ? node.path.split('.').pop()?.toUpperCase() : ''}
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {node.taskId && node.turnNumber ? (
                <button
                  type="button"
                  onPointerDown={(event) => event.stopPropagation()}
                  onClick={() => onSelectTask?.(node.taskId!)}
                  className="absolute -top-2.5 left-2 text-xs px-1.5 py-0.5 rounded-chip bg-surface border border-line text-muted-ink hover:text-brand"
                  title="回到对应任务"
                >
                  第 {node.turnNumber} 轮
                </button>
              ) : null}

              {selection.has(node.id) && (
                <>
                  <div className="absolute inset-0 rounded-card ring-2 ring-brand pointer-events-none" />
                  {(['nw', 'ne', 'sw', 'se'] as const).map((dir) => (
                    <div
                      key={dir}
                      onPointerDown={(event) => onResizePointerDown(event, node, dir)}
                      className="absolute w-2.5 h-2.5 bg-surface border border-brand rounded-sm"
                      style={{
                        left: dir.includes('w') ? -5 : undefined,
                        right: dir.includes('e') ? -5 : undefined,
                        top: dir.includes('n') ? -5 : undefined,
                        bottom: dir.includes('s') ? -5 : undefined,
                        cursor: `${dir}-resize`
                      }}
                    />
                  ))}
                </>
              )}
            </div>
          ))}
        </div>

        {marquee && (
          <div
            className="absolute border border-brand bg-brand/10 pointer-events-none"
            style={{ left: marquee.x, top: marquee.y, width: marquee.w, height: marquee.h }}
          />
        )}

        {nodes.length === 0 && (
          <div className="absolute inset-0 grid place-items-center pointer-events-none">
            <div className="text-center space-y-1">
              <div className="text-sm text-muted-ink">把图片、图纸或模型拖进来</div>
              <div className="text-xs text-subtle-ink">也可以点「从任务添加」把本任务交付物铺到画布上</div>
            </div>
          </div>
        )}

        {menu && (
          <div
            className="absolute z-50 min-w-40 rounded-card border border-line bg-surface shadow-modal py-1 text-xs"
            style={{ left: menu.x, top: menu.y }}
            onPointerDown={(event) => event.stopPropagation()}
          >
            {menuNode?.path && (
              <MenuItem
                icon={<ExternalLink className="w-3.5 h-3.5" />}
                label="打开预览"
                onClick={() => {
                  onOpenPreview(menuNode.path!, menuNode.title || baseName(menuNode.path!))
                  setMenu(null)
                }}
              />
            )}
            {menuNode?.path && (
              <MenuItem
                icon={<FolderOpen className="w-3.5 h-3.5" />}
                label="在文件夹中显示"
                onClick={() => {
                  void window.designAgent.shell.showItemInFolder(menuNode.path!)
                  setMenu(null)
                }}
              />
            )}
            {selectedNodes.filter((node) => node.type === 'image' && node.path && !node.compare).length === 2 && (
              <MenuItem
                icon={<ImageIcon className="w-3.5 h-3.5" />}
                label="生成前后对比"
                onClick={() => {
                  makeCompare()
                  setMenu(null)
                }}
              />
            )}
            <MenuItem
              icon={<GroupIcon className="w-3.5 h-3.5" />}
              label="分组"
              onClick={() => {
                groupSelected()
                setMenu(null)
              }}
            />
            {selectedNodes.some((node) => node.type === 'group') && (
              <MenuItem
                icon={<Ungroup className="w-3.5 h-3.5" />}
                label="解组"
                onClick={() => {
                  ungroupSelected()
                  setMenu(null)
                }}
              />
            )}
            <MenuItem
              icon={<LayoutGrid className="w-3.5 h-3.5" />}
              label="置顶"
              onClick={() => {
                bringToFront(menuNode?.id)
                setMenu(null)
              }}
            />
            {selectedNodes.some((node) => node.path) && (
              <MenuItem
                icon={<Send className="w-3.5 h-3.5" />}
                label="送入输入框"
                onClick={() => {
                  sendSelected()
                  setMenu(null)
                }}
              />
            )}
            <MenuItem
              icon={<Trash2 className="w-3.5 h-3.5" />}
              label="删除"
              danger
              onClick={() => {
                deleteSelected()
                setMenu(null)
              }}
            />
          </div>
        )}

        {notice && (
          <div className="absolute bottom-3 left-1/2 -translate-x-1/2 rounded-full bg-black/75 text-white text-xs px-4 py-2 shadow-lg">
            {notice}
          </div>
        )}
      </div>

      <footer className="h-7 shrink-0 px-3 border-t border-line bg-surface/80 flex items-center justify-between text-xs text-subtle-ink">
        <span>
          {nodes.length} 个节点 · 选中 {selection.size} 个 · {Math.round(view.scale * 100)}%
        </span>
        <span>{scope === 'task' ? activeTaskTitle || '任务画布' : '全局画布'}</span>
      </footer>
    </div>
  )
}

const ToolbarButton: React.FC<{ icon: React.ReactNode; label: string; onClick: () => void }> = ({
  icon,
  label,
  onClick
}) => (
  <button
    type="button"
    onClick={onClick}
    title={label}
    className="inline-flex items-center gap-1 px-2 py-1 rounded-control text-muted-ink hover:text-ink hover:bg-surface-hover text-xs cursor-pointer"
  >
    {icon}
    <span className="hidden sm:inline">{label}</span>
  </button>
)

const MenuItem: React.FC<{
  icon: React.ReactNode
  label: string
  onClick: () => void
  danger?: boolean
}> = ({ icon, label, onClick, danger }) => (
  <button
    type="button"
    onClick={onClick}
    className={clsx(
      'w-full flex items-center gap-2 px-3 py-1.5 text-left hover:bg-surface-hover cursor-pointer',
      danger ? 'text-rose-600' : 'text-secondary-ink'
    )}
  >
    {icon}
    {label}
  </button>
)
