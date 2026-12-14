import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { McpConnectorInfo } from '@shared/ipc'
import type { AgentAttachment, Deliverable } from '@shared/protocol'
import {
  CANVAS_DEFAULT_VIEW,
  canvasStorageKey,
  computeVisibleWorldRect,
  decideCanvasLoad,
  emptyCanvas,
  fitImageDimensions,
  loadCanvasViewLocal,
  readCanvasLocalRaw,
  saveNoticeTransition,
  serializeCanvas,
  type CanvasEdge,
  type CanvasNode,
  type CanvasView,
  type DragState,
  type SnapGuide,
} from './canvasModel'
import { useCanvasNodeRun, usePendingAiJob, type CanvasJobFinishedPayload, type CanvasPendingAiJob } from './CanvasActionNodes'
import { sweepStaleGenerating } from './canvasNodeSweep'
import { createStartConnect, useCanvasDrag, type ConnectingState } from './useCanvasDrag'
import { useCanvasPackage } from './useCanvasPackage'
import { useCanvasPersistence } from './useCanvasPersistence'
import { useCanvasViewportFit } from './useCanvasViewportFit'
import { useCanvasCapture } from './useCanvasCapture'
import { useCanvasSelectionOps } from './useCanvasSelectionOps'
import { useCanvasViewOps } from './useCanvasViewOps'
import { useCanvasNoteOps } from './useCanvasNoteOps'
import { useCanvasBoardHistory, type HistorySnapshot } from './useCanvasBoardHistory'
import { useCanvasBoardKeyboard } from './useCanvasBoardKeyboard'
import { useCanvasBoardPointer } from './useCanvasBoardPointer'
import { useCanvasBoardFileDrop } from './useCanvasBoardFileDrop'
import { useCanvasBoardActions } from './useCanvasBoardActions'
import { CanvasBoardView } from './CanvasBoardView'
import type { CanvasScope } from './canvasBoardTypes'

interface CanvasBoardProps {
  activeTaskId: string | null
  activeTaskTitle?: string
  workspaceRoot?: string
  deliverables: Array<Deliverable & { turnNumber: number }>
  mcpConnectors?: McpConnectorInfo[]
  running?: boolean
  hasPendingInteraction?: boolean
  /** 画布当前是否可见；不可见时停用 window 级键盘/粘贴监听，避免劫持其他页面 */
  active?: boolean
  onBack: () => void
  onOpenPreview: (path: string, title: string) => void
  onSendToComposer: (items: AgentAttachment[]) => void
  onRunAiPrompt?: (
    prompt: string,
    attachments: AgentAttachment[],
    opts?: { imageChannelId?: string }
  ) => Promise<{ ok: boolean; error?: string }>
  /** 停止当前画布 AI 任务（运行态 AI 栏「停止」按钮） */
  onStopAiPrompt?: () => void
  onSelectTask?: (taskId: string) => void
}

export const CanvasBoard: React.FC<CanvasBoardProps> = ({
  activeTaskId,
  activeTaskTitle,
  workspaceRoot,
  deliverables,
  mcpConnectors,
  running = false,
  hasPendingInteraction = false,
  active = true,
  onBack,
  onOpenPreview,
  onSendToComposer,
  onRunAiPrompt,
  onStopAiPrompt,
  onSelectTask
}) => {
  const [scope, setScope] = useState<CanvasScope>(activeTaskId ? 'task' : 'global')
  const [nodes, setNodes] = useState<CanvasNode[]>([])
  const [edges, setEdges] = useState<CanvasEdge[]>([])
  const [view, setView] = useState<CanvasView>({ ...CANVAS_DEFAULT_VIEW })
  const [selection, setSelection] = useState<Set<string>>(new Set())
  const [selectedEdgeId, setSelectedEdgeId] = useState<string | null>(null)
  const [marquee, setMarquee] = useState<{ x: number; y: number; w: number; h: number } | null>(null)
  const [snapGuides, setSnapGuides] = useState<SnapGuide[]>([])
  const [connecting, setConnecting] = useState<ConnectingState | null>(null)
  const [menu, setMenu] = useState<{ x: number; y: number; nodeId?: string } | null>(null)
  const [exportMenuOpen, setExportMenuOpen] = useState(false)
  const [exporting, setExporting] = useState(false)
  const [searchOpen, setSearchOpen] = useState(false)
  const [flashNodeId, setFlashNodeId] = useState<string | null>(null)
  const flashTimerRef = useRef(0)
  const aiStartTimerRef = useRef<number | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [spaceDown, setSpaceDown] = useState(false)
  const [renamingId, setRenamingId] = useState<string | null>(null)
  const [renameValue, setRenameValue] = useState('')
  const [viewportSize, setViewportSize] = useState({ w: 0, h: 0 })
  const [minimapLift, setMinimapLift] = useState(0)
  const [historyCounts, setHistoryCounts] = useState({ past: 0, future: 0 })
  const [storageMode, setStorageMode] = useState<'disk' | 'local'>('disk')
  const [boardLoaded, setBoardLoaded] = useState(false)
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
  // 刚落盘载入的 nodes/edges/view 引用：用于跳过载入后立即回写同一份内容的多余落盘
  const loadedStateRef = useRef<{
    nodes: CanvasNode[]
    edges: CanvasEdge[]
    view: CanvasView
  } | null>(null)
  // 视口自适应 hook 回填适配函数，供载入/切任务后手动触发一次
  const fitContentRef = useRef<(w: number, h: number) => void>(() => {})
  const applyGraphRef = useRef<(nextNodes: CanvasNode[], nextEdges?: CanvasEdge[]) => void>(() => {})
  const storageMetaRef = useRef<{ key: string; scope: CanvasScope; rootDir?: string }>({
    key: '',
    scope: 'global',
    rootDir: undefined
  })
  const pendingAiJobRef = useRef<CanvasPendingAiJob | null>(null)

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

  const saveFailingRef = useRef(false)

  /** 保存结果汇报：失败必报（只在状态跃迁时提示，避免防抖保存刷屏），恢复也告知 */
  const reportSaveResult = useCallback((ok: boolean, error?: string) => {
    const transition = saveNoticeTransition(saveFailingRef.current, !ok)
    saveFailingRef.current = !ok
    if (transition === 'failed') {
      setStorageMode('local')
      setNotice(
        `画布保存到磁盘失败${error ? `：${error}` : ''}。当前改动只保留在内存中，请检查工作区目录权限或磁盘空间；保存会在下次改动时自动重试`
      )
    } else if (transition === 'recovered') {
      setStorageMode('disk')
      setNotice('画布已恢复保存到磁盘')
    } else if (ok) {
      setStorageMode('disk')
    }
  }, [])

  const persistence = useCanvasPersistence({
    getTarget: () => storageMetaRef.current,
    getNodes: () => nodesRef.current,
    getEdges: () => edgesRef.current,
    getView: () => viewRef.current,
    onResult: reportSaveResult,
    onSaved: () => {}
  })
  const flushPersist = persistence.flush
  const persistenceGenerationRef = persistence.generationRef

  // 载入当前作用域画布（优先磁盘 .design-agent/canvas.json，无盘文件时自动迁移 localStorage）
  useEffect(() => {
    let cancelled = false
    pendingLoadRef.current = storageKey
    loadedStateRef.current = null
    setBoardLoaded(false)
    const generation = persistence.nextGeneration()
    const currentScope = scope
    const currentRoot = workspaceRoot

    const applyLoaded = (state: ReturnType<typeof emptyCanvas>, fromDisk: boolean): void => {
      if (generation !== persistenceGenerationRef.current) return
      const swept = sweepStaleGenerating(state.nodes, state.edges, setNotice)
      nodesRef.current = swept.nodes
      edgesRef.current = swept.edges
      const localView = loadCanvasViewLocal(storageKey)
      const appliedView = localView ?? state.view
      viewRef.current = appliedView
      setNodes(swept.nodes)
      setEdges(swept.edges)
      setView(appliedView)
      // 载入已落地：解除「禁止落盘」并记下这份状态的引用，供持久化 effect 跳过一次回写
      pendingLoadRef.current = null
      loadedStateRef.current = { nodes: swept.nodes, edges: swept.edges, view: appliedView }
      setBoardLoaded(true)
      setSelection(new Set())
      setSelectedEdgeId(null)
      pastRef.current = []
      futureRef.current = []
      setHistoryCounts({ past: 0, future: 0 })
      setStorageMode(fromDisk ? 'disk' : 'local')
      // 保存的视图可能来自更大的窗口；当前窗口放不下时按内容适配，避免节点飘到视口外
      const rect = viewportRef.current?.getBoundingClientRect()
      if (rect && rect.width > 0 && rect.height > 0) {
        fitContentRef.current(rect.width, rect.height)
      }
    }

    void window.designAgent.canvas
      .load({ scope: currentScope, rootDir: currentRoot })
      .then((res) => {
        if (cancelled) return
        const decision = decideCanvasLoad(
          res.ok ? (res.raw ?? null) : null,
          readCanvasLocalRaw(storageKey)
        )
        if (decision.source === 'disk' && decision.state) {
          applyLoaded(decision.state, true)
          return
        }
        if (decision.source === 'legacy' && decision.state) {
          applyLoaded(decision.state, false)
          // 迁移旧 localStorage 画布到磁盘：写成功才翻为落盘模式；
          // 旧数据不删除，保留只读回退；写失败明确提示（不静默）
          const legacyState = decision.state
          const migrationVersion = persistence.nextVersion()
          void window.designAgent.canvas
            .save({
              scope: currentScope,
              rootDir: currentRoot,
              raw: serializeCanvas(legacyState)
            })
            .then((saveRes) => {
              if (cancelled || generation !== persistence.generationRef.current) return
              if (!persistence.isCurrentVersion(migrationVersion)) return
              persistence.markLoadedVersion(migrationVersion)
              if (saveRes.ok) {
                setStorageMode('disk')
              } else {
                setNotice(
                  `旧画布迁移到磁盘失败：${saveRes.error ?? '未知错误'}。当前仍从本地存储读取，数据未丢失`
                )
              }
            })
            .catch((err) => {
              if (cancelled || generation !== persistence.generationRef.current) return
              if (!persistence.isCurrentVersion(migrationVersion)) return
              setNotice(
                `旧画布迁移到磁盘失败：${err instanceof Error ? err.message : String(err)}。当前仍从本地存储读取，数据未丢失`
              )
            })
          return
        }
        applyLoaded(emptyCanvas(), res.ok)
        if (!res.ok) {
          setNotice(`画布文件读取失败：${res.error ?? '未知错误'}。已打开空画布，原文件未改动`)
        }
      })
      .catch(() => {
        if (cancelled) return
        const decision = decideCanvasLoad(null, readCanvasLocalRaw(storageKey))
        applyLoaded(decision.state ?? emptyCanvas(), false)
      })
    return () => {
      cancelled = true
    }
  }, [storageKey, scope, workspaceRoot])

  // 没有活动任务时回落到全局画布
  useEffect(() => {
    if (!activeTaskId && scope === 'task') setScope('global')
  }, [activeTaskId, scope])

  // 防抖持久化：全量落盘 + localStorage 只留视图小状态
  useEffect(() => {
    // 异步载入尚未落地：此时 nodes/edges 仍是上一个作用域的内容，不能写到新 key
    if (pendingLoadRef.current === storageKey) return
    // 刚落盘载入（或读取失败回退的空画布）无需立刻回写同一份内容
    const loaded = loadedStateRef.current
    if (loaded) {
      loadedStateRef.current = null
      if (loaded.nodes === nodes && loaded.edges === edges && loaded.view === view) return
    }
    persistence.markDirty()
    const timer = window.setTimeout(() => {
      flushPersist()
    }, 350)
    return () => window.clearTimeout(timer)
  }, [storageKey, nodes, edges, view, flushPersist])
  // 卸载时冲洗未落盘改动并清掉两个定时器
  useEffect(() => {
    return () => {
      if (persistence.isDirty()) flushPersist()
      if (aiStartTimerRef.current) window.clearTimeout(aiStartTimerRef.current)
      window.clearTimeout(flashTimerRef.current)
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

  const { applyGraph, applyView, pushHistory, undo, redo } = useCanvasBoardHistory({
    nodesRef, edgesRef, viewRef, pastRef, futureRef, setNodes, setEdges, setView,
    setSelection, setSelectedEdgeId, setHistoryCounts
  })
  applyGraphRef.current = applyGraph

  useCanvasViewportFit({
    viewportRef,
    nodesRef,
    viewRef,
    applyView,
    onSize: setViewportSize,
    fitRef: fitContentRef
  })

  const jobFinishedRef = useRef<((res: CanvasJobFinishedPayload) => void) | null>(null)
  const finishJob = useCallback((res: CanvasJobFinishedPayload) => jobFinishedRef.current?.(res), [])
  // 原地 AI 任务收尾：交付物落位 / 纯文字转便签（逻辑外移守 1700 行冻结线）
  const getMountedTaskId = usePendingAiJob({
    pendingAiJobRef, running, deliverables, activeTaskId, nodesRef, edgesRef,
    applyGraph, pushHistory, setSelection, setNotice, boardLoaded, onFinished: finishJob
  })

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

  // 视口截取（第 6 项，逻辑在 useCanvasCapture）：占位卡落在当前视口中心
  const getCenterWorld = useCallback((): { x: number; y: number } => {
    const rect = viewportRef.current?.getBoundingClientRect()
    if (!rect) return { x: 200, y: 200 }
    return clientToWorld(rect.left + rect.width / 2, rect.top + rect.height / 2)
  }, [clientToWorld])
  const { runCapture } = useCanvasCapture({
    pendingAiJobRef, nodesRef, edgesRef, deliverables, mcpConnectors, running,
    applyGraph, pushHistory, setNotice, setSelection, onRunAiPrompt, getCenterWorld
  })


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

  const {
    deleteSelected,
    duplicateSelected,
    toggleLockSelected,
    groupSelected,
    ungroupSelected,
    bringToFront,
    handleAlign
  } = useCanvasSelectionOps({
    applyGraph,
    pushHistory,
    nodesRef,
    edgesRef,
    selectionRef,
    selectedEdgeRef,
    setSelection,
    setSelectedEdgeId,
    setNotice
  })

  const { fitView, locateNode, zoomBy, resetZoom } = useCanvasViewOps({
    viewportRef,
    viewRef,
    nodesRef,
    viewportSize,
    applyView,
    setSelection,
    setSearchOpen,
    flashTimerRef,
    setFlashNodeId,
    setNotice
  })

  // 键盘快捷键（带完整依赖，输入态完全不劫持）
  useCanvasBoardKeyboard({
    active, undo, redo, resetZoom, fitView, deleteSelected, duplicateSelected,
    groupSelected, ungroupSelected, nodesRef, selectionRef, clipboardNodesRef, spaceRef,
    setSpaceDown, setSelection, setSearchOpen, setSelectedEdgeId, setMenu,
    setExportMenuOpen, setNotice
  })

  const { onViewportPointerDown, onNodePointerDown, onResizePointerDown } = useCanvasBoardPointer({
    menu, exportMenuOpen, setMenu, setExportMenuOpen, rightPanRef, spaceRef, viewRef,
    dragRef, viewportRef, layerRef, setSelectedEdgeId, setSelection, setMarquee,
    nodesRef, selectionRef, pushHistory, applyView
  })
  const startConnect = createStartConnect({ clientToWorld, dragRef, setConnecting })

  const { onDrop } = useCanvasBoardFileDrop({
    activeTaskId, active, applyGraph, pushHistory, nodesRef, setSelection,
    clipboardNodesRef, duplicateSelected, clientToWorld, viewportRef, scope,
    workspaceRoot, setNotice
  })

  const {
    addFromTask, autoLayout, sendSelected, clearAiStartTimer, handleRunInCanvasAi,
    makeCompare, exportHiResPng
  } = useCanvasBoardActions({
    activeTaskId, activeTaskTitle, deliverables, nodesRef, edgesRef, selectionRef,
    applyGraph, pushHistory, setSelection, setNotice, selectedNodes, onSendToComposer,
    onRunAiPrompt, pendingAiJobRef, aiStartTimerRef, clientToWorld, viewportRef,
    setExportMenuOpen, setExporting
  })

  // 可执行节点：任务组装与占位卡在 useCanvasNodeRun，成果落位走 pendingAiJob 交付监听
  const { runActionNode, addActionNode, updateNodeData, reuseRecipe, runSelectedWorkflow, stopGeneratingNode } = useCanvasNodeRun({
    onRunAiPrompt, nodesRef, edgesRef, applyGraph, pushHistory, pendingAiJobRef,
    selectionRef, deliverables, setNotice, setSelection, activeTaskId,
    active, boardLoaded, onJobFinishedRef: jobFinishedRef, onClearBoardStartTimer: clearAiStartTimer,
    getActiveTaskId: getMountedTaskId,
    placeCenter: () => {
      const rect = viewportRef.current?.getBoundingClientRect()
      if (!rect || rect.width <= 0 || rect.height <= 0) return { x: 120, y: 120 }
      return clientToWorld(rect.left + rect.width / 2, rect.top + rect.height / 2)
    }
  })


  // 整板打包导出/导入（第 8 项，逻辑在 useCanvasPackage）
  const { exportPackage, importPackage } = useCanvasPackage({
    scope,
    workspaceRoot,
    activeTaskTitle,
    nodesRef,
    edgesRef,
    viewRef,
    applyGraph,
    pushHistory,
    setNotice,
    setSelection
  })

  // 全画幅 / 仅选区 2× 高清 PNG 离屏导出

  const switchScope = (next: CanvasScope): void => {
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

  const { addNote, updateNote, updateNoteTone, startRename, commitRename } = useCanvasNoteOps({
    viewportRef,
    nodesRef,
    clientToWorld,
    applyGraph,
    pushHistory,
    setSelection,
    renamingId,
    renameValue,
    setRenamingId,
    setRenameValue
  })

  const sortedNodes = useMemo(() => {
    return [...nodes].sort((a, b) => {
      const ga = a.type === 'group' ? 0 : 1
      const gb = b.type === 'group' ? 0 : 1
      if (ga !== gb) return ga - gb
      return a.z - b.z
    })
  }, [nodes])

  // 视口裁剪：可见世界矩形（带边距），视口尺寸未测得前不裁剪
  const visibleRect = useMemo(
    () => computeVisibleWorldRect(view, viewportSize),
    [view, viewportSize]
  )
  const cullingActive = viewportSize.w > 0 && viewportSize.h > 0

  const menuNode = menu?.nodeId ? nodes.find((n) => n.id === menu.nodeId) : undefined
  const canCompare =
    selectedNodes.filter((n) => n.type === 'image' && n.path && !n.compare && n.status !== 'generating')
      .length === 2

  useCanvasDrag({
    applyGraph, applyView, clientToWorld, pushHistory,
    setMarquee, setSnapGuides, setConnecting, setSelection,
    setSelectedEdgeId, setMenu, deleteSelected, toggleLockSelected,
    startRename,
    setNotice,
    refs: { dragRef, nodesRef, edgesRef, viewRef, selectionRef, selectedEdgeRef, rightPanRef, viewportRef }
  })
  return (
    <CanvasBoardView
      activeTaskId={activeTaskId}
      activeTaskTitle={activeTaskTitle}
      scope={scope}
      switchScope={switchScope}
      onBack={onBack}
      historyCounts={historyCounts}
      undo={undo}
      redo={redo}
      exporting={exporting}
      exportMenuOpen={exportMenuOpen}
      setExportMenuOpen={setExportMenuOpen}
      exportMenuRef={exportMenuRef}
      exportHiResPng={exportHiResPng}
      selection={selection}
      sendSelected={sendSelected}
      exportPackage={exportPackage}
      importPackage={importPackage}
      viewportRef={viewportRef}
      spaceDown={spaceDown}
      view={view}
      onViewportPointerDown={onViewportPointerDown}
      openMenu={openMenu}
      onDrop={onDrop}
      handleAlign={handleAlign}
      groupSelected={groupSelected}
      makeCompare={makeCompare}
      canCompare={canCompare}
      layerRef={layerRef}
      nodes={nodes}
      edges={edges}
      selectedEdgeId={selectedEdgeId}
      connecting={connecting}
      setSelection={setSelection}
      setSelectedEdgeId={setSelectedEdgeId}
      snapGuides={snapGuides}
      sortedNodes={sortedNodes}
      cullingActive={cullingActive}
      visibleRect={visibleRect}
      renamingId={renamingId}
      flashNodeId={flashNodeId}
      renameValue={renameValue}
      onNodePointerDown={onNodePointerDown}
      onResizePointerDown={onResizePointerDown}
      startConnect={startConnect}
      startRename={startRename}
      commitRename={commitRename}
      setRenameValue={setRenameValue}
      setRenamingId={setRenamingId}
      updateNote={updateNote}
      updateNoteTone={updateNoteTone}
      updateNodeData={updateNodeData}
      onSendToComposer={onSendToComposer}
      stopGeneratingNode={stopGeneratingNode}
      runActionNode={runActionNode}
      pushHistory={pushHistory}
      handleImageDimensions={handleImageDimensions}
      onOpenPreview={onOpenPreview}
      onSelectTask={onSelectTask}
      deleteSelected={deleteSelected}
      duplicateSelected={duplicateSelected}
      toggleLockSelected={toggleLockSelected}
      ungroupSelected={ungroupSelected}
      bringToFront={bringToFront}
      marquee={marquee}
      searchOpen={searchOpen}
      setSearchOpen={setSearchOpen}
      locateNode={locateNode}
      workspaceRoot={workspaceRoot}
      nodesRef={nodesRef}
      edgesRef={edgesRef}
      applyGraph={applyGraph}
      pendingAiJobRef={pendingAiJobRef}
      deliverables={deliverables}
      setNotice={setNotice}
      onRunAiPrompt={onRunAiPrompt}
      menu={menu}
      menuNode={menuNode}
      selectedNodes={selectedNodes}
      setMenu={setMenu}
      notice={notice}
      running={running}
      hasPendingInteraction={hasPendingInteraction}
      handleRunInCanvasAi={handleRunInCanvasAi}
      onStopAiPrompt={onStopAiPrompt}
      selectionRef={selectionRef}
      addFromTask={addFromTask}
      addNote={addNote}
      addActionNode={addActionNode}
      reuseRecipe={reuseRecipe}
      runCapture={runCapture}
      autoLayout={autoLayout}
      runSelectedWorkflow={runSelectedWorkflow}
      fitView={fitView}
      setMinimapLift={setMinimapLift}
      minimapLift={minimapLift}
      viewportSize={viewportSize}
      applyView={applyView}
      storageMode={storageMode}
      zoomBy={zoomBy}
      resetZoom={resetZoom}
    />
  )
}

