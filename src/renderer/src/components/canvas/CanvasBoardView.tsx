import React from 'react'
import { Minus, Plus } from 'lucide-react'
import clsx from 'clsx'
import type { AgentAttachment, Deliverable } from '@shared/protocol'
import type { GenerateMode } from '@shared/imageTaskPresets'
import {
  createActionNode,
  defaultNodeSize,
  newEdgeId,
  nextZ,
  shouldCullNode,
  type AlignMode,
  type CanvasEdge,
  type CanvasNode,
  type CanvasView,
  type NoteTone,
  type SnapGuide,
  type WorldRect,
} from './canvasModel'
import {
  buildFurniture3DGoal,
  collectFurniture3DSources,
  isFurnitureThreeViewOutput
} from './canvasTaskText'
import type { CanvasPendingAiJob } from './CanvasActionNodes'
import { swapFirstIncomingSources } from './canvasRefOrder'
import { CanvasNodeView } from './CanvasNodeView'
import type { ConnectingState } from './useCanvasDrag'
import { LocalEditHost } from './CanvasLocalEdit'
import { CanvasContextMenu } from './CanvasContextMenu'
import { CanvasToolbar } from './CanvasToolbar'
import { CanvasDock, type CanvasDockProps } from './CanvasDock'
import { CanvasAssetPanel } from './CanvasAssetPanel'
import { CanvasSearchOverlay } from './CanvasSearchOverlay'
import {
  CanvasAiBar,
  CanvasAlignBar,
  CanvasEdgeLayer,
  CanvasMinimap,
  CanvasSnapGuides,
  ShortcutHelpPopover
} from './CanvasParts'
import type { CanvasScope } from './canvasBoardTypes'

interface CanvasBoardViewProps {
  activeTaskId: string | null
  activeTaskTitle?: string
  scope: CanvasScope
  switchScope: (next: CanvasScope) => void
  onBack: () => void
  historyCounts: { past: number; future: number }
  undo: () => void
  redo: () => void
  exporting: boolean
  exportMenuOpen: boolean
  setExportMenuOpen: React.Dispatch<React.SetStateAction<boolean>>
  exportMenuRef: { current: HTMLDivElement | null }
  exportHiResPng: (mode: 'all' | 'selection') => Promise<void>
  selection: Set<string>
  sendSelected: () => void
  exportPackage: () => Promise<void>
  importPackage: () => Promise<void>
  viewportRef: { current: HTMLDivElement | null }
  spaceDown: boolean
  view: CanvasView
  onViewportPointerDown: (event: React.PointerEvent) => void
  openMenu: (event: React.MouseEvent, nodeId?: string) => void
  onDrop: (event: React.DragEvent) => Promise<void>
  handleAlign: (mode: AlignMode) => void
  groupSelected: () => void
  makeCompare: () => void
  canCompare: boolean
  layerRef: { current: HTMLDivElement | null }
  nodes: CanvasNode[]
  edges: CanvasEdge[]
  selectedEdgeId: string | null
  connecting: ConnectingState | null
  setSelection: React.Dispatch<React.SetStateAction<Set<string>>>
  setSelectedEdgeId: React.Dispatch<React.SetStateAction<string | null>>
  snapGuides: SnapGuide[]
  sortedNodes: CanvasNode[]
  cullingActive: boolean
  visibleRect: WorldRect
  renamingId: string | null
  flashNodeId: string | null
  renameValue: string
  onNodePointerDown: (event: React.PointerEvent, node: CanvasNode) => void
  onResizePointerDown: (event: React.PointerEvent, node: CanvasNode, dir: string) => void
  startConnect: (event: React.PointerEvent, node: CanvasNode, fromSide?: 'left' | 'right') => void
  startRename: (node: CanvasNode) => void
  commitRename: () => void
  setRenameValue: React.Dispatch<React.SetStateAction<string>>
  setRenamingId: React.Dispatch<React.SetStateAction<string | null>>
  updateNote: (id: string, note: string) => void
  updateNoteTone: (id: string, tone: NoteTone) => void
  updateNodeData: (id: string, patch: Partial<CanvasNode>) => void
  onSendToComposer: (items: AgentAttachment[]) => void
  stopGeneratingNode: (placeholderId: string) => void
  runActionNode: (node: CanvasNode) => Promise<boolean>
  pushHistory: () => void
  handleImageDimensions: (nodeId: string, natW: number, natH: number) => void
  onOpenPreview: (path: string, title: string) => void
  onSelectTask?: (taskId: string) => void
  deleteSelected: () => void
  duplicateSelected: (sourceList?: CanvasNode[]) => void
  toggleLockSelected: (nodeId?: string) => void
  ungroupSelected: () => void
  bringToFront: (id?: string) => void
  marquee: { x: number; y: number; w: number; h: number } | null
  searchOpen: boolean
  setSearchOpen: React.Dispatch<React.SetStateAction<boolean>>
  locateNode: (node: CanvasNode) => void
  workspaceRoot?: string
  nodesRef: { current: CanvasNode[] }
  edgesRef: { current: CanvasEdge[] }
  applyGraph: (nextNodes: CanvasNode[], nextEdges?: CanvasEdge[]) => void
  pendingAiJobRef: { current: CanvasPendingAiJob | null }
  deliverables: Array<Deliverable & { turnNumber: number }>
  setNotice: React.Dispatch<React.SetStateAction<string | null>>
  onRunAiPrompt?: (
    prompt: string,
    attachments: AgentAttachment[],
    opts?: { imageChannelId?: string }
  ) => Promise<{ ok: boolean; error?: string }>
  menu: { x: number; y: number; nodeId?: string } | null
  menuNode: CanvasNode | undefined
  selectedNodes: CanvasNode[]
  setMenu: React.Dispatch<React.SetStateAction<{ x: number; y: number; nodeId?: string } | null>>
  notice: string | null
  running: boolean
  hasPendingInteraction: boolean
  handleRunInCanvasAi: (prompt: string) => Promise<void>
  onStopAiPrompt?: () => void
  selectionRef: { current: Set<string> }
  addFromTask: () => void
  addNote: (tone?: NoteTone) => void
  addActionNode: CanvasDockProps['onAddActionNode']
  reuseRecipe: CanvasDockProps['onReuseRecipe']
  runCapture: CanvasDockProps['onCaptureHost']
  autoLayout: () => void
  runSelectedWorkflow: () => void
  fitView: () => void
  setMinimapLift: React.Dispatch<React.SetStateAction<number>>
  minimapLift: number
  viewportSize: { w: number; h: number }
  applyView: (next: CanvasView) => void
  storageMode: 'disk' | 'local'
  zoomBy: (factor: number) => void
  resetZoom: () => void
}

export const CanvasBoardView: React.FC<CanvasBoardViewProps> = ({
  activeTaskId,
  activeTaskTitle,
  scope,
  switchScope,
  onBack,
  historyCounts,
  undo,
  redo,
  exporting,
  exportMenuOpen,
  setExportMenuOpen,
  exportMenuRef,
  exportHiResPng,
  selection,
  sendSelected,
  exportPackage,
  importPackage,
  viewportRef,
  spaceDown,
  view,
  onViewportPointerDown,
  openMenu,
  onDrop,
  handleAlign,
  groupSelected,
  makeCompare,
  canCompare,
  layerRef,
  nodes,
  edges,
  selectedEdgeId,
  connecting,
  setSelection,
  setSelectedEdgeId,
  snapGuides,
  sortedNodes,
  cullingActive,
  visibleRect,
  renamingId,
  flashNodeId,
  renameValue,
  onNodePointerDown,
  onResizePointerDown,
  startConnect,
  startRename,
  commitRename,
  setRenameValue,
  setRenamingId,
  updateNote,
  updateNoteTone,
  updateNodeData,
  onSendToComposer,
  stopGeneratingNode,
  runActionNode,
  pushHistory,
  handleImageDimensions,
  onOpenPreview,
  onSelectTask,
  deleteSelected,
  duplicateSelected,
  toggleLockSelected,
  ungroupSelected,
  bringToFront,
  marquee,
  searchOpen,
  setSearchOpen,
  locateNode,
  workspaceRoot,
  nodesRef,
  edgesRef,
  applyGraph,
  pendingAiJobRef,
  deliverables,
  setNotice,
  onRunAiPrompt,
  menu,
  menuNode,
  selectedNodes,
  setMenu,
  notice,
  running,
  hasPendingInteraction,
  handleRunInCanvasAi,
  onStopAiPrompt,
  selectionRef,
  addFromTask,
  addNote,
  addActionNode,
  reuseRecipe,
  runCapture,
  autoLayout,
  runSelectedWorkflow,
  fitView,
  setMinimapLift,
  minimapLift,
  viewportSize,
  applyView,
  storageMode,
  zoomBy,
  resetZoom,
}) => {
  /** 右键图片快捷生成：在图片右侧新建对应模式的生成节点并自动连线 */
  const quickGenerate = (mode: GenerateMode, sources: CanvasNode[]): void => {
    const unique = sources.filter((s, i) => sources.findIndex((x) => x.id === s.id) === i)
    if (unique.length === 0) return
    const source = unique[0]
    const size = defaultNodeSize('generate')
    const node = createActionNode(
      'generate',
      source.x + source.w + 72,
      source.y,
      nextZ(nodesRef.current),
      mode
    )
    const existing = new Set(edgesRef.current.map((e) => `${e.from}->${e.to}`))
    const newEdges: CanvasEdge[] = unique
      .map((s) => ({ id: newEdgeId(), from: s.id, to: node.id, kind: 'manual' as const }))
      .filter((e) => !existing.has(`${e.from}->${e.to}`))
    pushHistory()
    applyGraph([...nodesRef.current, node], [...edgesRef.current, ...newEdges])
    setSelection(new Set([node.id]))
    setMenu(null)
  }
  /** 右键图片/三视图一键发起家具 3D 建模：自动带入同批三视图并预填建模目标 */
  const quickFurniture3D = (target: CanvasNode): void => {
    const { sources, isThreeView } = collectFurniture3DSources(
      target,
      selectedImages,
      nodesRef.current,
      edgesRef.current
    )
    if (sources.length === 0) return
    const rightX = Math.max(...sources.map((s) => s.x + s.w)) + 72
    const topY = Math.min(...sources.map((s) => s.y))
    const node: CanvasNode = {
      ...createActionNode('agent', rightX, topY, nextZ(nodesRef.current)),
      title: '家具 3D 建模',
      goal: buildFurniture3DGoal({ sourceCount: sources.length, isThreeView })
    }
    const existing = new Set(edgesRef.current.map((e) => `${e.from}->${e.to}`))
    const newEdges: CanvasEdge[] = sources
      .map((s) => ({ id: newEdgeId(), from: s.id, to: node.id, kind: 'manual' as const }))
      .filter((e) => !existing.has(`${e.from}->${e.to}`))
    pushHistory()
    applyGraph([...nodesRef.current, node], [...edgesRef.current, ...newEdges])
    setSelection(new Set([node.id]))
    setNotice(
      isThreeView
        ? `已创建「家具 3D 建模」节点并自动连入 ${sources.length} 张三视图，点击「运行」开始建模`
        : `已创建「家具 3D 建模」节点并连入 ${sources.length} 张参考图，点击「运行」开始建模`
    )
    setMenu(null)
  }
  /** 互换多参考图节点前两张连入图的顺序（底图 ↔ 参考 / 通道源） */
  const swapIncomingRefs = (nodeId: string): void => {
    const nextEdges = swapFirstIncomingSources(nodesRef.current, edgesRef.current, nodeId)
    if (nextEdges === edgesRef.current) return
    pushHistory()
    applyGraph(nodesRef.current, nextEdges)
  }
  const selectedImages = selectedNodes.filter(
    (n) => n.type === 'image' && Boolean(n.path) && !n.compare
  )
  const [assetPanelOpen, setAssetPanelOpen] = React.useState(false)
  /** 当前视口中心对应的世界坐标：素材面板新节点落点 */
  const getCenterWorld = (): { x: number; y: number } => {
    const cx = viewportSize.w > 0 ? viewportSize.w / 2 : 400
    const cy = viewportSize.h > 0 ? viewportSize.h / 2 : 300
    return { x: (cx - view.x) / view.scale, y: (cy - view.y) / view.scale }
  }
  return (
    <div className="flex flex-col h-full min-h-0 bg-canvas">
      {/* 顶栏（创建/视图按钮见底部 CanvasDock） */}
      <CanvasToolbar
        activeTaskId={activeTaskId}
        activeTaskTitle={activeTaskTitle}
        scope={scope}
        onSwitchScope={switchScope}
        onBack={onBack}
        canUndo={historyCounts.past > 0}
        canRedo={historyCounts.future > 0}
        onUndo={undo}
        onRedo={redo}
        exporting={exporting}
        exportMenuOpen={exportMenuOpen}
        onToggleExportMenu={() => setExportMenuOpen((v) => !v)}
        exportMenuRef={exportMenuRef}
        onExportHiResPng={(mode) => void exportHiResPng(mode)}
        selectionCount={selection.size}
        onSendSelected={sendSelected}
        exportExtraItems={
          <>
            <div className="my-1 border-t border-line" />
            <button
              type="button"
              onClick={() => {
                setExportMenuOpen(false)
                void exportPackage()
              }}
              className="w-full px-3 py-1.5 text-left text-secondary-ink hover:bg-surface-hover hover:text-ink cursor-pointer"
            >
              导出整板包 (ZIP)
            </button>
            <button
              type="button"
              onClick={() => {
                setExportMenuOpen(false)
                void importPackage()
              }}
              className="w-full px-3 py-1.5 text-left text-secondary-ink hover:bg-surface-hover hover:text-ink cursor-pointer"
            >
              导入整板包…
            </button>
          </>
        }
      />

      {/* 无限画布视口 */}
      <div
        ref={viewportRef}
        data-canvas-viewport="1"
        className={clsx(
          'relative flex-1 min-h-0 overflow-hidden',
          spaceDown ? 'cursor-grab' : 'cursor-default'
        )}
        style={{
          backgroundColor: 'var(--bg-board)',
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
              culled={cullingActive && shouldCullNode(node, visibleRect, selection, renamingId)}
              flash={flashNodeId === node.id}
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
              onSwapIncomingRefs={swapIncomingRefs}
              onSendToComposer={onSendToComposer}
              onStopGeneratingNode={stopGeneratingNode}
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

        {/* 板上搜索浮层（Ctrl+F 或工具栏按钮打开） */}
        {searchOpen && (
          <CanvasSearchOverlay nodes={nodes} onClose={() => setSearchOpen(false)} onLocate={locateNode} />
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
            onQuickGenerate={
              menuNode ? (mode) => quickGenerate(mode, [menuNode]) : undefined
            }
            canStyleClone={
              Boolean(menuNode) &&
              selectedImages.some((n) => n.id === menuNode?.id) &&
              selectedImages.length >= 2
            }
            onStyleClone={
              menuNode
                ? () =>
                    quickGenerate('styleTransfer', [
                      menuNode,
                      ...selectedImages.filter((n) => n.id !== menuNode.id)
                    ].slice(0, 2))
                : undefined
            }
            onFusion={
              menuNode
                ? () =>
                    quickGenerate('fusion', [
                      menuNode,
                      ...selectedImages.filter((n) => n.id !== menuNode.id)
                    ].slice(0, 4))
                : undefined
            }
            onBlend={
              menuNode
                ? () =>
                    quickGenerate('blend', [
                      menuNode,
                      ...selectedImages.filter((n) => n.id !== menuNode.id)
                    ].slice(0, 4))
                : undefined
            }
            onChannelTransfer={
              menuNode
                ? () =>
                    quickGenerate('channelTransfer', [
                      menuNode,
                      ...selectedImages.filter((n) => n.id !== menuNode.id)
                    ].slice(0, 2))
                : undefined
            }
            onGenerateFurniture3D={
              menuNode ? () => quickFurniture3D(menuNode) : undefined
            }
            isThreeViewMenuTarget={
              Boolean(menuNode && isFurnitureThreeViewOutput(menuNode, nodes, edges))
            }
          />
        )}

        {/* 顶部轻提示 */}
        {notice && (
          <div className="pointer-events-none absolute top-14 left-1/2 -translate-x-1/2 z-40 rounded-full bg-shade-strong text-white text-xs px-4 py-1.5 shadow-modal backdrop-blur-xs">
            {notice}
          </div>
        )}

        {/* 底部居中：原地 AI 创作指挥栏（抬升让位给工具坞） */}
        <CanvasAiBar
          lifted
          selectedNodes={selectedNodes}
          running={running}
          hasPendingInteraction={hasPendingInteraction}
          onRunPrompt={(p) => void handleRunInCanvasAi(p)}
          onOpenChat={onBack}
          onStop={onStopAiPrompt}
          onRemoveNodeFromSelection={(id) => {
            const next = new Set(selectionRef.current)
            next.delete(id)
            setSelection(next)
          }}
        />

        {/* 素材面板（本地资料库图片 → 画布 / 对话） */}
        {assetPanelOpen && (
          <CanvasAssetPanel
            onClose={() => setAssetPanelOpen(false)}
            getCenterWorld={getCenterWorld}
            nodesRef={nodesRef}
            applyGraph={applyGraph}
            pushHistory={pushHistory}
            setSelection={setSelection}
            onOpenPreview={onOpenPreview}
            onSendToComposer={onSendToComposer}
            setNotice={setNotice}
          />
        )}

        {/* 底部悬浮工具坞 + 右下角视图组（方案 B） */}
        <CanvasDock
          assetPanelOpen={assetPanelOpen}
          onToggleAssets={() => setAssetPanelOpen((v) => !v)}
          onAddFromTask={addFromTask}
          onAddNote={() => addNote()}
          onAddActionNode={addActionNode}
          onReuseRecipe={reuseRecipe}
          onCaptureHost={(hostId) => void runCapture(hostId)}
          onOpenSearch={() => setSearchOpen(true)}
          onAutoLayout={autoLayout}
          onRunWorkflow={runSelectedWorkflow}
          onFitView={fitView}
          onMinimapLiftChange={setMinimapLift}
        />
        {/* 右下角交互式小地图 */}
        <CanvasMinimap
          nodes={nodes}
          view={view}
          viewportSize={viewportSize}
          onNavigate={applyView}
          lift={minimapLift}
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

