import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowLeft,
  Box, Clapperboard,
  ChevronDown,
  Columns2,
  Copy,
  Download,
  ExternalLink,
  FileText,
  FolderOpen,
  Group as GroupIcon,
  Image as ImageIcon,
  LayoutGrid,
  LoaderCircle,
  Lock,
  Maximize,
  Minus,
  Plus,
  Redo2,
  Send,
  Sparkles,
  StickyNote,
  Trash2,
  Undo2,
  Ungroup,
  Unlock
} from 'lucide-react'
import clsx from 'clsx'
import type { AgentAttachment, Deliverable } from '@shared/protocol'
import {
  CANVAS_DEFAULT_VIEW,
  CANVAS_MIN_SIZE,
  alignSelectedNodes,
  baseName,
  canvasStorageKey,
  computeSnap,
  createNodeFromPath,
  defaultNodeSize,
  emptyCanvas,
  fitImageDimensions,
  getNodesBoundingBox,
  isImagePath,
  loadCanvasLocal,
  newEdgeId,
  newNodeId,
  nextZ,
  parseCanvasJson,
  saveCanvasLocal,
  serializeCanvas,
  toAttachment,
  type AlignMode,
  type CanvasEdge,
  type CanvasNode,
  type CanvasView,
  type DragState,
  type NoteTone,
  type SnapGuide
} from './canvasModel'
import { renderCanvasToHiResPng } from './canvasExport'
import { CanvasNodeView } from './CanvasNodeView'
import { useCanvasNodeRun } from './CanvasActionNodes'
import { RecipeHistoryButton } from '../ImageRecipeHistory'
import { LocalEditHost } from './CanvasLocalEdit'
import { useCanvasDrag } from './useCanvasDrag'
import { CanvasContextMenu, ToolbarButton } from './CanvasContextMenu'
import {
  CanvasAiBar,
  CanvasAlignBar,
  CanvasEdgeLayer,
  CanvasMinimap,
  CanvasSnapGuides,
  CompareSliderCard,
  NOTE_TONE_STYLES,
  ShortcutHelpPopover,
  Thumb
} from './CanvasParts'

type Scope = 'task' | 'global'

/** 画布内 AI 任务迟迟没有进入 running 时，移除占位卡，避免永远停在「生成中」 */
const AI_JOB_START_TIMEOUT_MS = 120_000

interface CanvasBoardProps {
  activeTaskId: string | null
  activeTaskTitle?: string
  workspaceRoot?: string
  deliverables: Array<Deliverable & { turnNumber: number }>
  running?: boolean
  hasPendingInteraction?: boolean
  onBack: () => void
  onOpenPreview: (path: string, title: string) => void
  onSendToComposer: (items: AgentAttachment[]) => void
  onRunAiPrompt?: (
    prompt: string,
    attachments: AgentAttachment[]
  ) => Promise<{ ok: boolean; error?: string }>
  onSelectTask?: (taskId: string) => void
}

interface HistorySnapshot {
  nodes: CanvasNode[]
  edges: CanvasEdge[]
}

interface PendingAiJob {
  placeholderId: string
  sourceIds: string[]
  prompt: string
  baselinePaths: Set<string>
  sawRunning: boolean
  startedAt: number
}

export const CanvasBoard: React.FC<CanvasBoardProps> = ({
  activeTaskId,
  activeTaskTitle,
  workspaceRoot,
  deliverables,
  running = false,
  hasPendingInteraction = false,
  onBack,
  onOpenPreview,
  onSendToComposer,
  onRunAiPrompt,
  onSelectTask
}) => {
  const [scope, setScope] = useState<Scope>(activeTaskId ? 'task' : 'global')
  const [nodes, setNodes] = useState<CanvasNode[]>([])
  const [edges, setEdges] = useState<CanvasEdge[]>([])
  const [view, setView] = useState<CanvasView>({ ...CANVAS_DEFAULT_VIEW })
  const [selection, setSelection] = useState<Set<string>>(new Set())
  const [selectedEdgeId, setSelectedEdgeId] = useState<string | null>(null)
  const [marquee, setMarquee] = useState<{ x: number; y: number; w: number; h: number } | null>(null)
  const [snapGuides, setSnapGuides] = useState<SnapGuide[]>([])
  const [connecting, setConnecting] = useState<{ fromId: string; toWorld: { x: number; y: number } } | null>(null)
  const [menu, setMenu] = useState<{ x: number; y: number; nodeId?: string } | null>(null)
  const [exportMenuOpen, setExportMenuOpen] = useState(false)
  const [exporting, setExporting] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const [spaceDown, setSpaceDown] = useState(false)
  const [renamingId, setRenamingId] = useState<string | null>(null)
  const [renameValue, setRenameValue] = useState('')
  const [viewportSize, setViewportSize] = useState({ w: 0, h: 0 })
  const [historyCounts, setHistoryCounts] = useState({ past: 0, future: 0 })
  const [storageMode, setStorageMode] = useState<'disk' | 'local'>('disk')

  const viewportRef = useRef<HTMLDivElement | null>(null)
  const layerRef = useRef<HTMLDivElement | null>(null)
  const exportMenuRef = useRef<HTMLDivElement | null>(null)
  const nodesRef = useRef<CanvasNode[]>([])
  const edgesRef = useRef<CanvasEdge[]>([])
  const viewRef = useRef<CanvasView>(view)
  const selectionRef = useRef<Set<string>>(selection)
  const selectedEdgeRef = useRef<string | null>(selectedEdgeId)
  const dragRef = useRef<DragState | null>(null)
  const spaceRef = useRef(false)
  const rightPanRef = useRef(false)
  const pastRef = useRef<HistorySnapshot[]>([])
  const futureRef = useRef<HistorySnapshot[]>([])
  const clipboardNodesRef = useRef<CanvasNode[]>([])
  const pendingLoadRef = useRef<string | null>(null)
  const dirtyRef = useRef(false)
  const storageMetaRef = useRef<{ key: string; scope: Scope; rootDir?: string }>({
    key: '',
    scope: 'global',
    rootDir: undefined
  })
  const pendingAiJobRef = useRef<PendingAiJob | null>(null)

  nodesRef.current = nodes
  edgesRef.current = edges
  viewRef.current = view
  selectionRef.current = selection
  selectedEdgeRef.current = selectedEdgeId

  const storageKey = useMemo(
    () => canvasStorageKey(scope === 'task' ? activeTaskId : null),
    [scope, activeTaskId]
  )
  storageMetaRef.current = { key: storageKey, scope, rootDir: workspaceRoot }

  const flushPersist = useCallback(
    (meta?: { key: string; scope: Scope; rootDir?: string }) => {
      const target = meta ?? storageMetaRef.current
      if (!target.key) return
      const payload = {
        version: 2 as const,
        nodes: nodesRef.current,
        edges: edgesRef.current,
        view: viewRef.current,
        updatedAt: Date.now()
      }
      saveCanvasLocal(target.key, payload)
      const raw = serializeCanvas(payload)
      void window.designAgent.canvas
        .save({ scope: target.scope, rootDir: target.rootDir, raw })
        .then((res) => {
          if (res.ok) setStorageMode('disk')
        })
        .catch(() => {
          setStorageMode('local')
        })
      dirtyRef.current = false
    },
    []
  )

  // 监测视口尺寸供小地图使用
  useEffect(() => {
    const el = viewportRef.current
    if (!el) return
    const update = (): void => {
      const r = el.getBoundingClientRect()
      setViewportSize({ w: r.width, h: r.height })
    }
    update()
    const observer = new ResizeObserver(update)
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  // 载入当前作用域画布（优先磁盘 .design-agent/canvas.json，无盘文件时自动迁移 localStorage）
  useEffect(() => {
    let cancelled = false
    pendingLoadRef.current = storageKey
    dirtyRef.current = false
    const currentScope = scope
    const currentRoot = workspaceRoot

    const applyLoaded = (state: ReturnType<typeof emptyCanvas>, fromDisk: boolean): void => {
      nodesRef.current = state.nodes
      edgesRef.current = state.edges
      viewRef.current = state.view
      setNodes(state.nodes)
      setEdges(state.edges)
      setView(state.view)
      setSelection(new Set())
      setSelectedEdgeId(null)
      pastRef.current = []
      futureRef.current = []
      setHistoryCounts({ past: 0, future: 0 })
      setStorageMode(fromDisk ? 'disk' : 'local')
    }

    void window.designAgent.canvas
      .load({ scope: currentScope, rootDir: currentRoot })
      .then((res) => {
        if (cancelled) return
        const diskState = res.ok ? parseCanvasJson(res.raw) : null
        if (diskState) {
          applyLoaded(diskState, true)
          saveCanvasLocal(storageKey, diskState)
          return
        }
        const localState = loadCanvasLocal(storageKey)
        if (localState) {
          applyLoaded(localState, true)
          // 自动迁移旧 localStorage 画布到项目目录磁盘文件
          void window.designAgent.canvas.save({
            scope: currentScope,
            rootDir: currentRoot,
            raw: serializeCanvas(localState)
          })
          return
        }
        applyLoaded(emptyCanvas(), res.ok)
      })
      .catch(() => {
        if (cancelled) return
        const localState = loadCanvasLocal(storageKey) ?? emptyCanvas()
        applyLoaded(localState, false)
      })

    return () => {
      cancelled = true
    }
  }, [storageKey, scope, workspaceRoot])

  // 没有活动任务时回落到全局画布
  useEffect(() => {
    if (!activeTaskId && scope === 'task') setScope('global')
  }, [activeTaskId, scope])

  // 防抖持久化到磁盘 + localStorage
  useEffect(() => {
    if (pendingLoadRef.current === storageKey) {
      pendingLoadRef.current = null
      return
    }
    dirtyRef.current = true
    const timer = window.setTimeout(() => {
      flushPersist()
    }, 350)
    return () => window.clearTimeout(timer)
  }, [storageKey, nodes, edges, view, flushPersist])

  // 组件卸载（返回对话/切视图）时立刻冲洗未落盘的改动
  useEffect(() => {
    return () => {
      if (dirtyRef.current) flushPersist()
    }
  }, [flushPersist])

  useEffect(() => {
    if (!notice) return
    const timer = window.setTimeout(() => setNotice(null), 3200)
    return () => window.clearTimeout(timer)
  }, [notice])

  useEffect(() => {
    if (!exportMenuOpen) return
    const close = (e: MouseEvent): void => {
      if (exportMenuRef.current && !exportMenuRef.current.contains(e.target as Node)) {
        setExportMenuOpen(false)
      }
    }
    document.addEventListener('mousedown', close)
    return () => document.removeEventListener('mousedown', close)
  }, [exportMenuOpen])

  const applyGraph = useCallback((nextNodes: CanvasNode[], nextEdges?: CanvasEdge[]) => {
    nodesRef.current = nextNodes
    setNodes(nextNodes)
    if (nextEdges !== undefined) {
      edgesRef.current = nextEdges
      setEdges(nextEdges)
    }
  }, [])

  const applyView = useCallback((next: CanvasView) => {
    viewRef.current = next
    setView(next)
  }, [])

  const pushHistory = useCallback(() => {
    pastRef.current.push({
      nodes: nodesRef.current.map((n) => ({ ...n })),
      edges: edgesRef.current.map((e) => ({ ...e }))
    })
    if (pastRef.current.length > 50) pastRef.current.shift()
    futureRef.current = []
    setHistoryCounts({ past: pastRef.current.length, future: 0 })
  }, [])

  const undo = useCallback(() => {
    const prev = pastRef.current.pop()
    if (!prev) return
    futureRef.current.push({
      nodes: nodesRef.current.map((n) => ({ ...n })),
      edges: edgesRef.current.map((e) => ({ ...e }))
    })
    applyGraph(prev.nodes, prev.edges)
    setSelection(new Set())
    setSelectedEdgeId(null)
    setHistoryCounts({ past: pastRef.current.length, future: futureRef.current.length })
  }, [applyGraph])

  const redo = useCallback(() => {
    const next = futureRef.current.pop()
    if (!next) return
    pastRef.current.push({
      nodes: nodesRef.current.map((n) => ({ ...n })),
      edges: edgesRef.current.map((e) => ({ ...e }))
    })
    applyGraph(next.nodes, next.edges)
    setSelection(new Set())
    setSelectedEdgeId(null)
    setHistoryCounts({ past: pastRef.current.length, future: futureRef.current.length })
  }, [applyGraph])

  // 监听原地 AI 任务完成：自动把新生成的交付物落回画布并建立血缘连线
  useEffect(() => {
    const job = pendingAiJobRef.current
    if (!job) return
    if (running) {
      job.sawRunning = true
    }

    const freshDeliverables = deliverables.filter((d) => !job.baselinePaths.has(d.path))
    if (freshDeliverables.length > 0 && (!running || freshDeliverables.some((d) => isImagePath(d.path)))) {
      const placeholder = nodesRef.current.find((n) => n.id === job.placeholderId)
      const anchorX = placeholder?.x ?? 420
      const anchorY = placeholder?.y ?? 120
      const withoutPlaceholder = nodesRef.current.filter((n) => n.id !== job.placeholderId)
      const startZ = nextZ(withoutPlaceholder)

      const created: CanvasNode[] = freshDeliverables.map((item, idx) =>
        createNodeFromPath(item.path, item.title || baseName(item.path), anchorX, anchorY + idx * 244, startZ + idx, {
          taskId: activeTaskId ?? undefined,
          turnNumber: item.turnNumber,
          aiPrompt: job.prompt,
          sourceNodeIds: job.sourceIds
        })
      )

      const remainingEdges = edgesRef.current.filter((e) => e.to !== job.placeholderId)
      const label = job.prompt.length > 10 ? `${job.prompt.slice(0, 10)}…` : job.prompt
      const newEdges: CanvasEdge[] = []
      for (const outNode of created) {
        for (const srcId of job.sourceIds) {
          newEdges.push({
            id: newEdgeId(),
            from: srcId,
            to: outNode.id,
            kind: 'ai',
            label
          })
        }
      }

      pushHistory()
      applyGraph([...withoutPlaceholder, ...created], [...remainingEdges, ...newEdges])
      setSelection(new Set(created.map((n) => n.id)))
      setNotice(`AI 已生成 ${created.length} 项成果并落位连线`)
      pendingAiJobRef.current = null
      return
    }

    // 若本轮执行结束但产出为纯文字说明，将占位卡片转为石墨青结论便签
    if (!running && job.sawRunning && Date.now() - job.startedAt > 800) {
      const placeholder = nodesRef.current.find((n) => n.id === job.placeholderId)
      if (placeholder) {
        const noteNode: CanvasNode = {
          id: newNodeId(),
          type: 'note',
          tone: 'teal',
          x: placeholder.x,
          y: placeholder.y,
          w: 280,
          h: 156,
          z: placeholder.z,
          title: 'AI 回复已完成',
          note: `指令：${job.prompt}\n\n本轮输出为文字/方案说明，请点击右上角「返回」在对话中查看完整内容。`,
          aiPrompt: job.prompt,
          sourceNodeIds: job.sourceIds,
          taskId: activeTaskId ?? undefined,
          createdAt: Date.now()
        }
        const remEdges = edgesRef.current.filter((e) => e.to !== job.placeholderId)
        const mappedEdges: CanvasEdge[] = job.sourceIds.map((srcId) => ({
          id: newEdgeId(),
          from: srcId,
          to: noteNode.id,
          kind: 'ai',
          label: 'AI 说明'
        }))
        applyGraph(
          [...nodesRef.current.filter((n) => n.id !== job.placeholderId), noteNode],
          [...remEdges, ...mappedEdges]
        )
        setSelection(new Set([noteNode.id]))
      }
      pendingAiJobRef.current = null
    }
  }, [activeTaskId, applyGraph, deliverables, pushHistory, running])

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

  // 图片真实分辨率加载后自动校准卡片宽高比（绝不裁切竖图）
  const handleImageDimensions = useCallback((nodeId: string, natW: number, natH: number) => {
    if (natW <= 0 || natH <= 0) return
    const target = nodesRef.current.find((n) => n.id === nodeId)
    if (!target) return
    if (target.naturalWidth === natW && target.naturalHeight === natH && !target.autoSized) return
    const nextSize = target.autoSized ? fitImageDimensions(natW, natH) : { w: target.w, h: target.h }
    const nextNodes = nodesRef.current.map((n) =>
      n.id === nodeId
        ? { ...n, naturalWidth: natW, naturalHeight: natH, w: nextSize.w, h: nextSize.h, autoSized: false }
        : n
    )
    nodesRef.current = nextNodes
    setNodes(nextNodes)
  }, [])

  // 拖动 / 框选 / 缩放 / 连线的全局指针处理

  // 右键菜单点击外部关闭
  useEffect(() => {
    if (!menu) return
    const close = (): void => setMenu(null)
    window.addEventListener('pointerdown', close)
    return () => window.removeEventListener('pointerdown', close)
  }, [menu])

  const deleteSelected = useCallback(() => {
    if (selectedEdgeRef.current) {
      pushHistory()
      applyGraph(
        nodesRef.current,
        edgesRef.current.filter((e) => e.id !== selectedEdgeRef.current)
      )
      setSelectedEdgeId(null)
      return
    }
    const sel = selectionRef.current
    if (sel.size === 0) return
    const deletable = new Set(
      nodesRef.current.filter((n) => sel.has(n.id) && !n.locked).map((n) => n.id)
    )
    if (deletable.size === 0) {
      setNotice('选中节点已锁定，请先右键解锁')
      return
    }
    pushHistory()
    const remainingNodes = nodesRef.current
      .filter((node) => !deletable.has(node.id))
      .map((node) => (node.groupId && deletable.has(node.groupId) ? { ...node, groupId: undefined } : node))
    const remainingEdges = edgesRef.current.filter(
      (edge) => !deletable.has(edge.from) && !deletable.has(edge.to)
    )
    applyGraph(remainingNodes, remainingEdges)
    setSelection(new Set([...sel].filter((id) => !deletable.has(id))))
  }, [applyGraph, pushHistory])

  const duplicateSelected = useCallback(
    (sourceList?: CanvasNode[]) => {
      const targets =
        sourceList ?? nodesRef.current.filter((n) => selectionRef.current.has(n.id) && n.status !== 'generating')
      if (targets.length === 0) return
      pushHistory()
      let z = nextZ(nodesRef.current)
      const idMap = new Map<string, string>()
      for (const n of targets) idMap.set(n.id, newNodeId())
      const clones: CanvasNode[] = targets.map((n) => ({
        ...n,
        id: idMap.get(n.id)!,
        x: n.x + 28,
        y: n.y + 28,
        z: z++,
        locked: false,
        groupId: n.groupId ? idMap.get(n.groupId) : undefined,
        createdAt: Date.now()
      }))
      applyGraph([...nodesRef.current, ...clones])
      setSelection(new Set(clones.map((c) => c.id)))
    },
    [applyGraph, pushHistory]
  )

  const toggleLockSelected = useCallback(
    (nodeId?: string) => {
      const ids = nodeId ? new Set([nodeId]) : selectionRef.current
      if (ids.size === 0) return
      const anyUnlocked = nodesRef.current.some((n) => ids.has(n.id) && !n.locked)
      pushHistory()
      applyGraph(
        nodesRef.current.map((n) => (ids.has(n.id) ? { ...n, locked: anyUnlocked } : n))
      )
      setNotice(anyUnlocked ? '已锁定节点（防误拖）' : '已解锁节点')
    },
    [applyGraph, pushHistory]
  )

  const groupSelected = useCallback(() => {
    const sel = nodesRef.current.filter(
      (node) => selectionRef.current.has(node.id) && node.type !== 'group' && node.status !== 'generating'
    )
    if (sel.length < 2) {
      setNotice('至少选中两个节点才能分组')
      return
    }
    pushHistory()
    const minX = Math.min(...sel.map((n) => n.x)) - 20
    const minY = Math.min(...sel.map((n) => n.y)) - 44
    const maxX = Math.max(...sel.map((n) => n.x + n.w)) + 20
    const maxY = Math.max(...sel.map((n) => n.y + n.h)) + 20
    const group: CanvasNode = {
      id: newNodeId(),
      type: 'group',
      x: minX,
      y: minY,
      w: maxX - minX,
      h: maxY - minY,
      z: Math.max(0, Math.min(...sel.map((n) => n.z)) - 1),
      title: '方案分组',
      createdAt: Date.now()
    }
    const selIds = new Set(sel.map((n) => n.id))
    applyGraph([
      ...nodesRef.current.map((node) => (selIds.has(node.id) ? { ...node, groupId: group.id } : node)),
      group
    ])
    setSelection(new Set([group.id]))
  }, [applyGraph, pushHistory])

  const ungroupSelected = useCallback(() => {
    const groups = nodesRef.current.filter(
      (node) => node.type === 'group' && selectionRef.current.has(node.id)
    )
    if (groups.length === 0) return
    pushHistory()
    const ids = new Set(groups.map((g) => g.id))
    applyGraph(
      nodesRef.current
        .filter((node) => !ids.has(node.id))
        .map((node) => (node.groupId && ids.has(node.groupId) ? { ...node, groupId: undefined } : node))
    )
    setSelection(new Set())
  }, [applyGraph, pushHistory])

  const bringToFront = useCallback(
    (id?: string) => {
      const targets = id ? [id] : [...selectionRef.current]
      if (targets.length === 0) return
      pushHistory()
      let z = nextZ(nodesRef.current)
      const set = new Set(targets)
      applyGraph(nodesRef.current.map((node) => (set.has(node.id) ? { ...node, z: z++ } : node)))
    },
    [applyGraph, pushHistory]
  )

  const handleAlign = useCallback(
    (mode: AlignMode) => {
      if (selectionRef.current.size < 2) return
      pushHistory()
      applyGraph(alignSelectedNodes(nodesRef.current, selectionRef.current, mode))
    },
    [applyGraph, pushHistory]
  )

  const fitView = useCallback(() => {
    const rect = viewportRef.current?.getBoundingClientRect()
    const bounds = getNodesBoundingBox(nodesRef.current)
    if (!rect || !bounds) return
    const pad = 72
    const scale = Math.min(
      (rect.width - pad * 2) / Math.max(1, bounds.width),
      (rect.height - pad * 2 - 56) / Math.max(1, bounds.height),
      1.35
    )
    applyView({
      scale: Math.max(0.1, scale),
      x: (rect.width - bounds.width * scale) / 2 - bounds.minX * scale,
      y: (rect.height - 48 - bounds.height * scale) / 2 - bounds.minY * scale
    })
  }, [applyView])

  const zoomBy = useCallback(
    (factor: number) => {
      const rect = viewportRef.current?.getBoundingClientRect()
      const v = viewRef.current
      const cx = rect ? rect.width / 2 : 400
      const cy = rect ? rect.height / 2 : 300
      const nextScale = Math.min(4, Math.max(0.1, v.scale * factor))
      const wx = (cx - v.x) / v.scale
      const wy = (cy - v.y) / v.scale
      applyView({ scale: nextScale, x: cx - wx * nextScale, y: cy - wy * nextScale })
    },
    [applyView]
  )

  const resetZoom = useCallback(() => {
    const rect = viewportRef.current?.getBoundingClientRect()
    const v = viewRef.current
    const cx = rect ? rect.width / 2 : 400
    const cy = rect ? rect.height / 2 : 300
    const wx = (cx - v.x) / v.scale
    const wy = (cy - v.y) / v.scale
    applyView({ scale: 1, x: cx - wx, y: cy - wy })
  }, [applyView])

  // 键盘快捷键（带完整依赖，输入态完全不劫持）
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
      const key = event.key.toLowerCase()
      if (mod && key === 'z') {
        event.preventDefault()
        if (event.shiftKey) redo()
        else undo()
        return
      }
      if (mod && key === 'y') {
        event.preventDefault()
        redo()
        return
      }
      if (mod && key === 'a') {
        event.preventDefault()
        setSelection(new Set(nodesRef.current.map((n) => n.id)))
        return
      }
      if (mod && key === 'd') {
        event.preventDefault()
        duplicateSelected()
        return
      }
      if (mod && key === 'c') {
        const picked = nodesRef.current.filter((n) => selectionRef.current.has(n.id))
        if (picked.length > 0) {
          clipboardNodesRef.current = picked.map((n) => ({ ...n }))
          setNotice(`已复制 ${picked.length} 个画布节点`)
        }
        return
      }
      if (mod && key === 'v' && clipboardNodesRef.current.length > 0) {
        // 剪贴板图片仍由 onPaste 处理；仅有画布节点缓存且用户按下 Ctrl+V 时走节点粘贴
        // 留给 onPaste 判断系统剪贴板是否有图片，避免冲突
        return
      }
      if (mod && key === 'g') {
        event.preventDefault()
        if (event.shiftKey) ungroupSelected()
        else groupSelected()
        return
      }
      if (!mod && key === '0') {
        event.preventDefault()
        resetZoom()
        return
      }
      if (!mod && key === 'f') {
        event.preventDefault()
        fitView()
        return
      }
      if (event.key === 'Delete' || event.key === 'Backspace') {
        event.preventDefault()
        deleteSelected()
        return
      }
      if (event.key === 'Escape') {
        setSelection(new Set())
        setSelectedEdgeId(null)
        setMenu(null)
        setExportMenuOpen(false)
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
  }, [deleteSelected, duplicateSelected, fitView, groupSelected, redo, resetZoom, undo, ungroupSelected])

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
    if (event.button !== 0 || !isBackgroundTarget(event.target)) return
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

  const startConnect = (event: React.PointerEvent, node: CanvasNode): void => {
    event.stopPropagation()
    event.preventDefault()
    const toWorld = clientToWorld(event.clientX, event.clientY)
    dragRef.current = { kind: 'connect', fromId: node.id, toWorld }
    setConnecting({ fromId: node.id, toWorld })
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
          baseX + (index % 4) * 304,
          baseY + Math.floor(index / 4) * 236,
          startZ + index,
          { taskId: activeTaskId ?? undefined }
        )
      )
      applyGraph([...nodesRef.current, ...added])
      setSelection(new Set(added.map((node) => node.id)))
    },
    [activeTaskId, applyGraph, pushHistory]
  )

  // 粘贴：系统剪贴板有图片时存图上板，否则若有复制的画布节点则粘贴节点
  useEffect(() => {
    const onPaste = (event: ClipboardEvent): void => {
      const target = event.target as HTMLElement | null
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) {
        return
      }
      const items = Array.from(event.clipboardData?.items ?? [])
      const imageItem = items.find((item) => item.type.startsWith('image/'))
      if (imageItem) {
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
        return
      }
      if (clipboardNodesRef.current.length > 0) {
        event.preventDefault()
        duplicateSelected(clipboardNodesRef.current)
      }
    }
    window.addEventListener('paste', onPaste)
    return () => window.removeEventListener('paste', onPaste)
  }, [addFilesAt, clientToWorld, duplicateSelected, workspaceRoot])

  // 拖拽文件进画布：自动通过 importAsset 本地化外部文件，彻底解决重启后丢授权变灰
  const onDrop = async (event: React.DragEvent): Promise<void> => {
    event.preventDefault()
    const files = Array.from(event.dataTransfer.files)
    if (files.length === 0) return
    const world = clientToWorld(event.clientX, event.clientY)
    const items: Array<{ path: string; title: string }> = []
    const failed: string[] = []
    let copiedCount = 0
    for (const file of files) {
      const rawPath = (await window.designAgent.app?.getPathForFile(file)) || ''
      if (!rawPath) continue
      const imported = await window.designAgent.canvas.importAsset({
        sourcePath: rawPath,
        scope,
        rootDir: workspaceRoot
      })
      if (imported.ok && imported.path) {
        if (imported.copied) copiedCount += 1
        items.push({ path: imported.path, title: file.name })
      } else {
        failed.push(`${file.name}${imported.error ? `（${imported.error}）` : ''}`)
      }
    }
    addFilesAt(items, world)
    if (failed.length > 0) {
      setNotice(`未添加：${failed.slice(0, 2).join('；')}${failed.length > 2 ? ' 等' : ''}`)
    } else if (copiedCount > 0) {
      setNotice(`已导入 ${items.length} 个文件（${copiedCount} 个外部资产已归档到画布目录）`)
    }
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
    const bounds = getNodesBoundingBox(nodesRef.current)
    const baseX = bounds ? bounds.minX : 80
    const baseY = bounds ? bounds.maxY + 40 : 80
    const startZ = nextZ(nodesRef.current)
    const added = items.map((item, index) =>
      createNodeFromPath(
        item.path,
        item.title,
        baseX + (index % 4) * 304,
        baseY + Math.floor(index / 4) * 236,
        startZ + index,
        { taskId: activeTaskId, turnNumber: item.turnNumber }
      )
    )
    applyGraph([...nodesRef.current, ...added])
    setSelection(new Set(added.map((node) => node.id)))
    setNotice(`已添加 ${added.length} 个任务交付物`)
  }, [activeTaskId, applyGraph, deliverables, pushHistory])

  // 按真实宽高流式分行排列：分组框带着组内子节点整体平移，绝不重叠
  const autoLayout = useCallback(() => {
    const list = nodesRef.current
    if (list.length === 0) return
    pushHistory()
    const groupIds = new Set(list.filter((n) => n.type === 'group').map((n) => n.id))
    const topLevel = list
      .filter((n) => n.type === 'group' || !n.groupId || !groupIds.has(n.groupId))
      .sort((a, b) => a.createdAt - b.createdAt)

    const gap = 28
    const startX = 80
    const maxRowWidth = 1220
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

    applyGraph(
      list.map((node) => {
        const ownDelta = deltaById.get(node.id)
        if (ownDelta) return { ...node, x: node.x + ownDelta.dx, y: node.y + ownDelta.dy }
        const parentDelta = node.groupId ? deltaById.get(node.groupId) : undefined
        if (parentDelta) return { ...node, x: node.x + parentDelta.dx, y: node.y + parentDelta.dy }
        return node
      })
    )
  }, [applyGraph, pushHistory])

  const sendSelected = useCallback(() => {
    const items = selectedNodes
      .map((node) => toAttachment(node))
      .filter((item): item is AgentAttachment => Boolean(item))
    if (items.length === 0) {
      setNotice('先选中带图片或文件的节点')
      return
    }
    onSendToComposer(items)
  }, [onSendToComposer, selectedNodes])

  // 画布内原地 AI 创作：创建生成中骨架卡 + 虚线血缘连线 → 后台触发 Agent → 自动落位新图
  const handleRunInCanvasAi = useCallback(
    async (prompt: string) => {
      if (!onRunAiPrompt) {
        setNotice('当前环境不支持画布内直接生成')
        return
      }
      const sourceNodes = nodesRef.current.filter(
        (n) => selectionRef.current.has(n.id) && (n.path || n.compare?.afterPath) && n.status !== 'generating'
      )
      const attachments = sourceNodes
        .map((n) => toAttachment(n))
        .filter((a): a is AgentAttachment => Boolean(a))

      const bounds = getNodesBoundingBox(sourceNodes)
      const rect = viewportRef.current?.getBoundingClientRect()
      const fallbackCenter = rect
        ? clientToWorld(rect.left + rect.width / 2, rect.top + rect.height / 2)
        : { x: 240, y: 180 }

      const placeX = bounds ? bounds.maxX + 96 : fallbackCenter.x - 140
      const placeY = bounds ? bounds.minY : fallbackCenter.y - 100
      const placeholderId = newNodeId()
      const placeholder: CanvasNode = {
        id: placeholderId,
        type: 'image',
        status: 'generating',
        x: placeX,
        y: placeY,
        w: 280,
        h: 200,
        z: nextZ(nodesRef.current),
        title: 'AI 生成中…',
        aiPrompt: prompt,
        sourceNodeIds: sourceNodes.map((n) => n.id),
        createdAt: Date.now()
      }
      const tempEdges: CanvasEdge[] = sourceNodes.map((src) => ({
        id: newEdgeId(),
        from: src.id,
        to: placeholderId,
        kind: 'ai',
        label: '生成中'
      }))

      pendingAiJobRef.current = {
        placeholderId,
        sourceIds: sourceNodes.map((n) => n.id),
        prompt,
        baselinePaths: new Set(deliverables.map((d) => d.path)),
        sawRunning: false,
        startedAt: Date.now()
      }

      applyGraph([...nodesRef.current, placeholder], [...edgesRef.current, ...tempEdges])
      setSelection(new Set([placeholderId]))

      window.setTimeout(() => {
        const job = pendingAiJobRef.current
        if (!job || job.placeholderId !== placeholderId || job.sawRunning) return
        pendingAiJobRef.current = null
        applyGraph(
          nodesRef.current.filter((n) => n.id !== placeholderId),
          edgesRef.current.filter((e) => e.to !== placeholderId)
        )
        setNotice('AI 任务没有启动，已移除占位卡；请回到对话检查模型或登录状态')
      }, AI_JOB_START_TIMEOUT_MS)

      const res = await onRunAiPrompt(prompt, attachments)
      if (!res.ok) {
        pendingAiJobRef.current = null
        applyGraph(
          nodesRef.current.filter((n) => n.id !== placeholderId),
          edgesRef.current.filter((e) => e.to !== placeholderId)
        )
        setNotice(res.error || 'AI 生成启动失败，请检查模型配置')
      }
    },
    [applyGraph, clientToWorld, deliverables, onRunAiPrompt]
  )

  // 可执行节点（generate 生图 / agent 建模）：任务组装与占位卡在 useCanvasNodeRun，
  // 成果落位仍走上方 pendingAiJob 交付物监听，与 AI 输入栏同一条链路
  const { runActionNode, addActionNode, updateNodeData, reuseRecipe } = useCanvasNodeRun({
    onRunAiPrompt, nodesRef, edgesRef, applyGraph, pushHistory, pendingAiJobRef,
    deliverables, setNotice, setSelection, activeTaskId,
    placeCenter: () => {
      const rect = viewportRef.current?.getBoundingClientRect()
      return rect ? clientToWorld(rect.left + rect.width / 2, rect.top + rect.height / 2) : { x: 120, y: 120 }
    }
  })

  const makeCompare = useCallback(() => {
    const images = nodesRef.current.filter(
      (node) => selectionRef.current.has(node.id) && node.type === 'image' && node.path && !node.compare
    )
    if (images.length !== 2) {
      setNotice('选中两张图片才能生成交互式前后对比')
      return
    }
    pushHistory()
    const [before, after] = images.sort((a, b) => a.createdAt - b.createdAt)
    const ratio =
      after.naturalWidth && after.naturalHeight
        ? after.naturalWidth / after.naturalHeight
        : after.w / Math.max(1, after.h)
    const w = 480
    const h = Math.min(420, Math.max(220, Math.round(w / Math.max(0.6, Math.min(2.2, ratio)))))
    const node: CanvasNode = {
      id: newNodeId(),
      type: 'image',
      x: Math.min(before.x, after.x),
      y: Math.max(before.y + before.h, after.y + after.h) + 28,
      w,
      h,
      z: nextZ(nodesRef.current),
      title: '交互式前后对比',
      compare: {
        beforePath: before.path!,
        afterPath: after.path!,
        beforeTitle: before.title,
        afterTitle: after.title
      },
      createdAt: Date.now()
    }
    applyGraph([...nodesRef.current, node])
    setSelection(new Set([node.id]))
    setNotice('已生成拉幕对比卡，拖动中间圆柄可对比细节')
  }, [applyGraph, pushHistory])

  // 全画幅 / 仅选区 2× 高清 PNG 离屏导出
  const exportHiResPng = useCallback(
    async (mode: 'all' | 'selection') => {
      setExportMenuOpen(false)
      const targetNodes =
        mode === 'selection'
          ? nodesRef.current.filter((n) => selectionRef.current.has(n.id))
          : nodesRef.current
      if (targetNodes.length === 0) {
        setNotice(mode === 'selection' ? '请先选中要导出的节点' : '画布为空，无法导出')
        return
      }
      setExporting(true)
      try {
        const targetIds = new Set(targetNodes.map((n) => n.id))
        const targetEdges = edgesRef.current.filter((e) => targetIds.has(e.from) && targetIds.has(e.to))
        const isDark = document.documentElement.classList.contains('dark')
        const rendered = await renderCanvasToHiResPng({
          nodes: targetNodes,
          edges: targetEdges,
          dark: isDark
        })
        if (!rendered.ok) {
          setNotice(rendered.error)
          return
        }
        const suffix = mode === 'selection' ? '_选区高清' : '_全画幅高清'
        const result = await window.designAgent.canvas.savePngData({
          dataUrl: rendered.dataUrl,
          suggestedName: `${activeTaskTitle || 'AI画布'}${suffix}.png`
        })
        if (result.ok && result.savedPath) {
          setNotice(`已导出高清图（${rendered.width}×${rendered.height}）：${baseName(result.savedPath)}`)
        } else if (!result.canceled) {
          setNotice(result.error || '导出失败')
        }
      } finally {
        setExporting(false)
      }
    },
    [activeTaskTitle]
  )

  const switchScope = (next: Scope): void => {
    if (next === scope) return
    flushPersist()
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
    const x = rect ? Math.max(8, Math.min(rawX, rect.width - 188)) : rawX
    const y = rect ? Math.max(8, Math.min(rawY, rect.height - 290)) : rawY
    setMenu({ x, y, nodeId })
  }

  const addNote = (tone: NoteTone = 'amber'): void => {
    const size = defaultNodeSize('note')
    const rect = viewportRef.current?.getBoundingClientRect()
    const center = rect
      ? clientToWorld(rect.left + rect.width / 2, rect.top + rect.height / 2)
      : { x: 120, y: 120 }
    pushHistory()
    const node: CanvasNode = {
      id: newNodeId(),
      type: 'note',
      tone,
      x: center.x - size.w / 2,
      y: center.y - size.h / 2,
      w: size.w,
      h: size.h,
      z: nextZ(nodesRef.current),
      title: '设计备注',
      note: '',
      createdAt: Date.now()
    }
    applyGraph([...nodesRef.current, node])
    setSelection(new Set([node.id]))
  }

  const updateNote = (id: string, note: string): void => {
    applyGraph(nodesRef.current.map((node) => (node.id === id ? { ...node, note } : node)))
  }

  const updateNoteTone = (id: string, tone: NoteTone): void => {
    pushHistory()
    applyGraph(nodesRef.current.map((node) => (node.id === id ? { ...node, tone } : node)))
  }

  const startRename = (node: CanvasNode): void => {
    setRenamingId(node.id)
    setRenameValue(node.title || '分组')
  }

  const commitRename = (): void => {
  useCanvasDrag({
    applyGraph, applyView, clientToWorld, pushHistory,
    setMarquee, setSnapGuides, setConnecting, setSelection,
    setSelectedEdgeId, setMenu, deleteSelected, toggleLockSelected,
    startRename,
    setNotice,
    refs: { dragRef, nodesRef, edgesRef, viewRef, selectionRef, selectedEdgeRef, rightPanRef, viewportRef }
  })
    const id = renamingId
    if (!id) return
    const next = renameValue.trim() || '分组'
    pushHistory()
    applyGraph(nodesRef.current.map((node) => (node.id === id ? { ...node, title: next } : node)))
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
  const canCompare =
    selectedNodes.filter((n) => n.type === 'image' && n.path && !n.compare && n.status !== 'generating')
      .length === 2

  return (
    <div className="flex flex-col h-full min-h-0 bg-canvas">
      {/* 顶部工具栏 */}
      <header className="h-11 shrink-0 px-3 border-b border-line bg-surface/92 backdrop-blur-xs flex items-center gap-1.5">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-1 px-2 py-1 rounded-control text-muted-ink hover:text-ink hover:bg-surface-hover text-xs cursor-pointer"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          返回
        </button>
        <div className="text-sm font-semibold text-ink">AI 画布</div>
        <div className="flex items-center rounded-control border border-line overflow-hidden ml-1">
          <button
            type="button"
            disabled={!activeTaskId}
            onClick={() => switchScope('task')}
            className={clsx(
              'px-2.5 py-1 text-xs cursor-pointer disabled:opacity-40 transition-colors',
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
              'px-2.5 py-1 text-xs cursor-pointer transition-colors',
              scope === 'global' ? 'bg-brand text-white' : 'text-muted-ink hover:bg-surface-hover'
            )}
          >
            全局画布
          </button>
        </div>

        <span className="w-px h-4 bg-line mx-1" />
        <button
          type="button"
          disabled={historyCounts.past === 0}
          onClick={undo}
          title="撤销 (Ctrl+Z)"
          className="p-1.5 rounded-control text-muted-ink hover:text-ink hover:bg-surface-hover cursor-pointer disabled:opacity-35"
        >
          <Undo2 className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          disabled={historyCounts.future === 0}
          onClick={redo}
          title="重做 (Ctrl+Y)"
          className="p-1.5 rounded-control text-muted-ink hover:text-ink hover:bg-surface-hover cursor-pointer disabled:opacity-35"
        >
          <Redo2 className="w-3.5 h-3.5" />
        </button>

        <div className="flex-1" />

        <ToolbarButton icon={<Plus className="w-3.5 h-3.5" />} label="导入交付物" onClick={addFromTask} />
        <ToolbarButton icon={<StickyNote className="w-3.5 h-3.5" />} label="备注" onClick={() => addNote()} />
        <ToolbarButton icon={<Sparkles className="w-3.5 h-3.5" />} label="生图节点" onClick={() => addActionNode('generate')} />
        <ToolbarButton icon={<Box className="w-3.5 h-3.5" />} label="建模节点" onClick={() => addActionNode('agent')} /><ToolbarButton icon={<Clapperboard className="w-3.5 h-3.5" />} label="视频节点" onClick={() => addActionNode('videoGen')} />
        <RecipeHistoryButton label="生图历史" onReuse={reuseRecipe} />
        <ToolbarButton icon={<LayoutGrid className="w-3.5 h-3.5" />} label="自动排列" onClick={autoLayout} />
        <ToolbarButton icon={<Maximize className="w-3.5 h-3.5" />} label="适应 (F)" onClick={fitView} />

        {/* 高清导出下拉 */}
        <div ref={exportMenuRef} className="relative">
          <button
            type="button"
            disabled={exporting}
            onClick={() => setExportMenuOpen((v) => !v)}
            className="inline-flex items-center gap-1 px-2 py-1 rounded-control text-muted-ink hover:text-ink hover:bg-surface-hover text-xs cursor-pointer disabled:opacity-50"
            title="导出 2× 高清无裁切拼板 PNG"
          >
            {exporting ? (
              <LoaderCircle className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Download className="w-3.5 h-3.5" />
            )}
            <span className="hidden sm:inline">高清导出</span>
            <ChevronDown className="w-3 h-3 opacity-70" />
          </button>
          {exportMenuOpen && (
            <div className="absolute right-0 top-full mt-1 z-50 w-48 rounded-card border border-line bg-surface shadow-modal py-1 text-xs">
              <button
                type="button"
                onClick={() => void exportHiResPng('all')}
                className="w-full px-3 py-1.5 text-left text-secondary-ink hover:bg-surface-hover hover:text-ink cursor-pointer"
              >
                导出全画幅 PNG（2× 高清）
              </button>
              <button
                type="button"
                disabled={selection.size === 0}
                onClick={() => void exportHiResPng('selection')}
                className="w-full px-3 py-1.5 text-left text-secondary-ink hover:bg-surface-hover hover:text-ink cursor-pointer disabled:opacity-40"
              >
                仅导出已选节点（{selection.size} 项）
              </button>
            </div>
          )}
        </div>

        <ToolbarButton icon={<Send className="w-3.5 h-3.5" />} label="送回对话" onClick={sendSelected} />
      </header>

      {/* 无限画布视口 */}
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
          backgroundSize: `${Math.max(12, 24 * view.scale)}px ${Math.max(12, 24 * view.scale)}px`,
          backgroundPosition: `${view.x}px ${view.y}px`
        }}
        onPointerDown={onViewportPointerDown}
        onContextMenu={(event) => openMenu(event)}
        onDragOver={(event) => event.preventDefault()}
        onDrop={(event) => void onDrop(event)}
        data-canvas-bg="1"
      >
        {/* 多选顶部浮动对齐条 */}
        <CanvasAlignBar
          count={selection.size}
          canCompare={canCompare}
          onAlign={handleAlign}
          onGroup={groupSelected}
          onCompare={makeCompare}
        />

        {/* 世界坐标系图层 */}
        <div
          ref={layerRef}
          data-canvas-bg="1"
          className="absolute inset-0 origin-top-left"
          style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})` }}
        >
          <CanvasEdgeLayer
            nodes={nodes}
            edges={edges}
            selectedEdgeId={selectedEdgeId}
            connecting={connecting}
            onSelectEdge={(edgeId) => {
              setSelection(new Set())
              setSelectedEdgeId(edgeId)
            }}
          />

          <CanvasSnapGuides guides={snapGuides} />

          {sortedNodes.map((node) => (
            <CanvasNodeView
              key={node.id}
              node={node}
              isSelected={selection.has(node.id)}
              renamingId={renamingId}
              renameValue={renameValue}
              onNodePointerDown={onNodePointerDown}
              onResizePointerDown={onResizePointerDown}
              startConnect={startConnect}
              openMenu={openMenu}
              startRename={startRename}
              commitRename={commitRename}
              setRenameValue={setRenameValue}
              setRenamingId={setRenamingId}
              updateNote={updateNote}
              updateNoteTone={updateNoteTone}
              allNodes={nodes}
              allEdges={edges}
              updateNodeData={updateNodeData}
              onRunNode={(node) => void runActionNode(node)}
              pushHistory={pushHistory}
              handleImageDimensions={handleImageDimensions}
              onOpenPreview={onOpenPreview}
              onSelectTask={onSelectTask}
              sendSelected={sendSelected}
              deleteSelected={deleteSelected}
              duplicateSelected={duplicateSelected}
              toggleLockSelected={toggleLockSelected}
              groupSelected={groupSelected}
              ungroupSelected={ungroupSelected}
              bringToFront={bringToFront}
              makeCompare={makeCompare}
            />
          ))}
        </div>

        {/* 拉框多选遮罩 */}
        {marquee && (
          <div
            className="absolute border border-brand bg-brand/10 pointer-events-none z-20"
            style={{ left: marquee.x, top: marquee.y, width: marquee.w, height: marquee.h }}
          />
        )}

        {/* 空画布引导 */}
        {nodes.length === 0 && (
          <div className="absolute inset-0 grid place-items-center pointer-events-none pb-16">
            <div className="text-center space-y-2 max-w-md px-6">
              <div className="text-sm font-medium text-ink">拖入图片、图纸或模型，或直接在下方输入 AI 指令</div>
              <div className="text-xs text-muted-ink leading-relaxed">
                支持选中多图原地 AI 改图/生图自动连线、交互式前后拉幕对比、自动吸附对齐、项目目录持久化与 2× 全画幅高清导出
              </div>
            </div>
          </div>
        )}

        {/* 局部修改编辑层宿主（会话由右键菜单打开，crop 策略的贴回合成也在这里监视） */}
        <LocalEditHost workspaceRoot={workspaceRoot} nodes={nodes} nodesRef={nodesRef} edgesRef={edgesRef} applyGraph={applyGraph} pushHistory={pushHistory} pendingAiJobRef={pendingAiJobRef} deliverables={deliverables} setNotice={setNotice} onRunAiPrompt={onRunAiPrompt} />

        {/* 右键菜单 */}
        {menu && (
          <CanvasContextMenu
            menu={menu}
            menuNode={menuNode}
            selectedNodes={selectedNodes}
            closeMenu={() => setMenu(null)}
            onOpenPreview={onOpenPreview}
            sendSelected={sendSelected}
            deleteSelected={() => {
              deleteSelected()
              setMenu(null)
            }}
            duplicateSelected={() => {
              duplicateSelected()
              setMenu(null)
            }}
            toggleLockSelected={() => {
              toggleLockSelected()
              setMenu(null)
            }}
            groupSelected={() => {
              groupSelected()
              setMenu(null)
            }}
            ungroupSelected={() => {
              ungroupSelected()
              setMenu(null)
            }}
            bringToFront={(id) => {
              bringToFront(id)
              setMenu(null)
            }}
            makeCompare={() => {
              makeCompare()
              setMenu(null)
            }}
            canCompare={canCompare}
            selection={selection}
          />
        )}

        {/* 顶部轻提示 */}
        {notice && (
          <div className="pointer-events-none absolute top-14 left-1/2 -translate-x-1/2 z-40 rounded-full bg-shade-strong text-white text-xs px-4 py-1.5 shadow-modal backdrop-blur-xs">
            {notice}
          </div>
        )}

        {/* 底部居中：原地 AI 创作指挥栏 */}
        <CanvasAiBar
          selectedNodes={selectedNodes}
          running={running}
          hasPendingInteraction={hasPendingInteraction}
          onRunPrompt={(p) => void handleRunInCanvasAi(p)}
          onOpenChat={onBack}
          onRemoveNodeFromSelection={(id) => {
            const next = new Set(selectionRef.current)
            next.delete(id)
            setSelection(next)
          }}
        />

        {/* 右下角交互式小地图 */}
        <CanvasMinimap
          nodes={nodes}
          view={view}
          viewportSize={viewportSize}
          onNavigate={applyView}
        />
      </div>

      {/* 底部状态与缩放控制栏 */}
      <footer className="h-8 shrink-0 px-3 border-t border-line bg-surface/90 flex items-center justify-between text-xs text-subtle-ink">
        <div className="flex items-center gap-2 min-w-0">
          <span>
            {nodes.length} 节点 · {edges.length} 连线
            {selection.size > 0 ? ` · 已选 ${selection.size}` : ''}
          </span>
          <span className="text-line">|</span>
          <span className="truncate">
            {scope === 'task'
              ? `${activeTaskTitle || '任务画布'}${storageMode === 'disk' ? ' · 项目落盘' : ''}`
              : '全局画布'}
          </span>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={() => zoomBy(0.85)}
            title="缩小"
            className="p-1 rounded-control text-subtle-ink hover:text-ink hover:bg-surface-hover cursor-pointer"
          >
            <Minus className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={resetZoom}
            title="重置为 100% (按 0)"
            className="px-1.5 py-0.5 rounded-control font-mono text-xs text-muted-ink hover:text-ink hover:bg-surface-hover cursor-pointer tabular-nums"
          >
            {Math.round(view.scale * 100)}%
          </button>
          <button
            type="button"
            onClick={() => zoomBy(1.18)}
            title="放大"
            className="p-1 rounded-control text-subtle-ink hover:text-ink hover:bg-surface-hover cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
          </button>
          <ShortcutHelpPopover />
        </div>
      </footer>
    </div>
  )
}