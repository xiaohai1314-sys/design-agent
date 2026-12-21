import React, { useState } from 'react'
import clsx from 'clsx'
import {
  Columns2,
  FileText,
  Image as ImageIcon,
  Copy,
  ExternalLink,
  FolderOpen,
  Group as GroupIcon,
  LayoutGrid,
  LoaderCircle,
  Lock,
  Send,
  Sparkles,
  Square,
  StickyNote,
  Trash2,
  Ungroup,
  Unlock,
  Wand2
} from 'lucide-react'
import type { AgentAttachment } from '@shared/protocol'
import {
  baseName,
  isImagePath,
  referenceAttachments,
  type CanvasEdge,
  type CanvasNode,
  type NoteTone
} from './canvasModel'
import { CompareSliderCard, NOTE_TONE_STYLES, Thumb } from './CanvasParts'
import { CanvasActionNodeCard } from './CanvasActionNodes'
import { openLocalEditSession } from './CanvasLocalEdit'
import { PanoramaViewer, loadPanoramaDataUrl } from '../PanoramaViewer'
import { looksLikePanorama } from '../../panorama'
import { useWorkspaceStore } from '../../store/useWorkspaceStore'
import { previewUrlFor } from '@shared/previewOrigin'

/**
 * 本地文件 → agent-preview:// URL（第 5 项）：与工作台预览同一自定义协议，
 * dev（http 源）与打包版都能加载，且主进程处理器支持 Range 流式响应，
 * 视频可拖动进度；file:// 在 dev 源下会被浏览器拦截，故不再使用。
 * 兜底仍保留节点右键/按钮的「打开预览」。
 */
function mediaPreviewUrl(path: string): string {
  return previewUrlFor(path)
}

export interface CanvasNodeViewProps {
  node: CanvasNode
  /** 视口裁剪：true 时只渲染同尺寸占位（不挂载图片/视频/表单实体），根节点命中与右键菜单保留 */
  culled?: boolean
  /** 搜索定位后的短暂闪烁高亮 */
  flash?: boolean
  isSelected: boolean
  renamingId: string | null
  renameValue: string
  onNodePointerDown: (event: React.PointerEvent, node: CanvasNode) => void
  onResizePointerDown: (event: React.PointerEvent, node: CanvasNode, dir: string) => void
  startConnect: (event: React.PointerEvent, node: CanvasNode, fromSide?: 'left' | 'right') => void
  openMenu: (event: React.MouseEvent, nodeId: string) => void
  startRename: (node: CanvasNode) => void
  commitRename: () => void
  setRenameValue: (v: string) => void
  setRenamingId: (id: string | null) => void
  updateNote: (id: string, note: string) => void
  updateNoteTone: (id: string, tone: NoteTone) => void
  /** 可执行节点（generate/agent）用：全图节点/连线算参考图数、字段回写与运行 */
  allNodes: CanvasNode[]
  allEdges: CanvasEdge[]
  updateNodeData: (id: string, patch: Partial<CanvasNode>) => void
  onRunNode: (node: CanvasNode) => void
  /** 互换节点前两张连入参考图的顺序（多参考图模式卡片底部「互换」按钮） */
  onSwapIncomingRefs?: (nodeId: string) => void
  pushHistory: () => void
  handleImageDimensions: (nodeId: string, natW: number, natH: number) => void
  onOpenPreview: (path: string, title: string) => void
  /** 把图片/文件加入左侧对话附件（悬停快捷栏用） */
  onSendToComposer?: (items: AgentAttachment[]) => void
  /** 停止当前生成中占位卡（停任务 + 清定时器 + 标配方失败 + 移除占位卡） */
  onStopGeneratingNode?: (nodeId: string) => void
  onSelectTask?: (taskId: string) => void
  sendSelected: () => void
  deleteSelected: () => void
  duplicateSelected: () => void
  toggleLockSelected: () => void
  groupSelected: () => void
  ungroupSelected: () => void
  bringToFront: (id?: string) => void
  makeCompare: () => void
}

/** 文件节点图标：图片类用图片图标，其余用文档图标（与 canvasModel.isImagePath 的判定保持一致） */
function fileIconFor(path: string): React.ReactNode {
  if (isImagePath(path)) return <ImageIcon className="w-4 h-4" />
  return <FileText className="w-4 h-4" />
}

/** 画布节点渲染：generating / group / note / image / file 五分支 + 来源标签 + 连接端口 + 选中手柄（自 CanvasBoard 原样外移） */
export const CanvasNodeView: React.FC<CanvasNodeViewProps> = (props) => {
  const { node } = props
  const activeTaskId = useWorkspaceStore((s) => s.activeTaskId)
  const stopTask = useWorkspaceStore((s) => s.stopTask)
  const {
    renamingId, renameValue,
    onNodePointerDown, onResizePointerDown, startConnect, openMenu,
    startRename, commitRename, setRenameValue, setRenamingId,
    updateNote, updateNoteTone, pushHistory, handleImageDimensions,
    onOpenPreview, onSelectTask, allNodes, allEdges, updateNodeData, onRunNode,
    onSendToComposer, onStopGeneratingNode
  } = props
  const isSelected = props.isSelected
  const toneStyle = NOTE_TONE_STYLES[node.tone ?? 'amber']
  const [panoDataUrl, setPanoDataUrl] = useState<string | null>(null)
  if (props.culled) {
    // 视口外占位：保持几何与根级命中（点选/拖拽/右键），不挂载重内容实体
    return (
      <div
        key={node.id}
        data-canvas-node={node.id}
        className="group/node absolute select-none rounded-card border border-line bg-surface-hover/50"
        style={{ left: node.x, top: node.y, width: node.w, height: node.h, zIndex: node.z + 2 }}
        onPointerDown={(event) => onNodePointerDown(event, node)}
        onContextMenu={(event) => openMenu(event, node.id)}
      >
        <div className="w-full h-full flex items-end p-2 overflow-hidden">
          <span className="text-xs text-subtle-ink truncate">
            {node.title || (node.path ? baseName(node.path) : '')}
          </span>
        </div>
      </div>
    )
  }
  return (
              <div
                key={node.id}
                data-canvas-node={node.id}
                className={clsx(
                  'group/node absolute select-none',
                  node.type === 'group'
                    ? 'rounded-2xl border-2 border-dashed border-brand-border bg-brand-soft/20'
                    : ''
                )}
                style={{ left: node.x, top: node.y, width: node.w, height: node.h, zIndex: node.z + 2 }}
                onPointerDown={(event) => onNodePointerDown(event, node)}
                onDoubleClick={() => {
                  if (node.status === 'generating') return
                  if (node.type === 'group') {
                    startRename(node)
                    return
                  }
                  if (node.compare) onOpenPreview(node.compare.afterPath, node.compare.afterTitle || '前后对比')
                  else if (node.path) onOpenPreview(node.path, node.title || baseName(node.path))
                }}
                onContextMenu={(event) => openMenu(event, node.id)}
              >
                {node.status === 'generating' ? (
                  <div className="w-full h-full rounded-card border-2 border-dashed border-brand bg-surface/95 px-4 py-3 flex flex-col items-center justify-center gap-2 text-center shadow-card">
                    <span className="w-9 h-9 rounded-full bg-brand-soft text-brand flex items-center justify-center">
                      <LoaderCircle className="w-5 h-5 animate-spin" />
                    </span>
                    <div className="text-xs font-semibold text-ink flex items-center gap-1">
                      <Sparkles className="w-3.5 h-3.5 text-brand" />
                      <span>AI 正在生成成果…</span>
                    </div>
                    {node.progress ? (
                      <div className="w-full max-w-[220px] flex flex-col items-center gap-1">
                        <div className="h-1 w-full rounded-full bg-brand-soft overflow-hidden">
                          <div
                            className="h-full bg-brand transition-all duration-300"
                            style={{
                              width: `${Math.min(
                                100,
                                Math.round(
                                  (node.progress.completed / Math.max(1, node.progress.total)) * 100
                                )
                              )}%`
                            }}
                          />
                        </div>
                        <div className="text-[11px] text-muted-ink max-w-full truncate">
                          {node.progress.active.length > 0
                            ? `正在生成：${node.progress.active.join('、')}`
                            : '正在处理结果…'}
                        </div>
                        <div className="text-[11px] text-subtle-ink">
                          已完成 {node.progress.completed}/{node.progress.total}
                          {node.progress.failed?.length
                            ? `（${node.progress.failed.length} 项失败）`
                            : ''}
                        </div>
                      </div>
                    ) : (
                      node.aiPrompt && (
                        <div className="text-xs text-muted-ink line-clamp-2 max-w-full">
                          {node.aiPrompt}
                        </div>
                      )
                    )}
                    <button
                      type="button"
                      onPointerDown={(event) => event.stopPropagation()}
                      onClick={(event) => {
                        event.stopPropagation()
                        if (onStopGeneratingNode) onStopGeneratingNode(node.id)
                        else if (activeTaskId) void stopTask(activeTaskId)
                      }}
                      className="mt-0.5 inline-flex items-center gap-1 px-2 py-0.5 rounded-md border border-line bg-surface text-xs text-secondary-ink hover:text-rose-600 hover:border-rose-200 cursor-pointer"
                    >
                      <Square className="w-3 h-3" />
                      <span>停止</span>
                    </button>
                  </div>
                ) : node.type === 'group' ? (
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
                        className="w-44 text-xs text-brand-deep bg-surface border border-brand-border rounded-chip px-2 py-0.5 outline-none"
                      />
                    ) : (
                      <div
                        className="inline-flex items-center gap-1 text-xs font-medium text-brand-deep bg-surface/85 border border-brand-border rounded-chip px-2 py-0.5"
                        title="双击重命名分组"
                      >
                        <GroupIcon className="w-3 h-3" />
                        {node.title || '方案分组'}
                      </div>
                    )}
                  </div>
                ) : node.compare ? (
                  <CompareSliderCard
                    beforePath={node.compare.beforePath}
                    afterPath={node.compare.afterPath}
                    beforeTitle={node.compare.beforeTitle}
                    afterTitle={node.compare.afterTitle}
                  />
                ) : node.type === 'note' ? (
                  <div
                    className={clsx(
                      'w-full h-full rounded-card border flex flex-col overflow-hidden shadow-2xs',
                      toneStyle.wrap
                    )}
                  >
                    <div
                      className={clsx(
                        'h-7 shrink-0 px-2.5 flex items-center justify-between gap-2 text-xs font-medium border-b',
                        toneStyle.header
                      )}
                    >
                      <span className="inline-flex items-center gap-1 truncate">
                        <StickyNote className="w-3 h-3 shrink-0" />
                        <span className="truncate">{node.title || '设计备注'}</span>
                      </span>
                      <span
                        className="flex items-center gap-1 opacity-0 group-hover/node:opacity-100 transition-opacity"
                        onPointerDown={(e) => e.stopPropagation()}
                      >
                        {(['amber', 'paper', 'teal', 'sage'] as NoteTone[]).map((tone) => (
                          <button
                            key={tone}
                            type="button"
                            onClick={() => updateNoteTone(node.id, tone)}
                            title={NOTE_TONE_STYLES[tone].label}
                            className={clsx(
                              'w-2.5 h-2.5 rounded-full cursor-pointer transition-transform hover:scale-125',
                              NOTE_TONE_STYLES[tone].swatch,
                              (node.tone ?? 'amber') === tone && 'ring-1 ring-offset-1 ring-ink'
                            )}
                          />
                        ))}
                      </span>
                    </div>
                    <textarea
                      value={node.note ?? ''}
                      readOnly={Boolean(node.locked)}
                      onPointerDown={(event) => event.stopPropagation()}
                      onFocus={() => pushHistory()}
                      onChange={(event) => updateNote(node.id, event.target.value)}
                      placeholder="记录设计思路、材质说明或业主意见…"
                      className="flex-1 resize-none bg-transparent outline-none text-xs text-ink p-2.5 leading-relaxed"
                    />
                  </div>
                ) : node.type === 'generate' || node.type === 'agent' || node.type === 'videoGen' ? (
                  <CanvasActionNodeCard
                    node={node}
                    refCount={referenceAttachments(allNodes, allEdges, node.id).length}
                    refImages={referenceAttachments(allNodes, allEdges, node.id)}
                    updateNodeData={updateNodeData}
                    onRunNode={onRunNode}
                    pushHistory={pushHistory}
                    onSwapIncomingRefs={props.onSwapIncomingRefs}
                  />
                ) : node.type === 'image' ? (
                  <div className="w-full h-full rounded-card border border-line bg-surface overflow-hidden relative shadow-2xs">
                    <Thumb
                      path={node.path}
                      className="w-full h-full"
                      alt={node.title}
                      onDimensions={(w, h) => handleImageDimensions(node.id, w, h)}
                    />
                    {/* 悬停快捷栏：局部修改 / 发送到对话 / 工作台预览 */}
                    {node.path && (
                      <div
                        onPointerDown={(event) => event.stopPropagation()}
                        onDoubleClick={(event) => event.stopPropagation()}
                        className="absolute top-1.5 right-1.5 z-10 flex items-center gap-1 opacity-0 group-hover/node:opacity-100 transition-opacity"
                      >
                        <button
                          type="button"
                          onPointerDown={(event) => event.stopPropagation()}
                          onClick={(event) => {
                            event.stopPropagation()
                            openLocalEditSession(node)
                          }}
                          title="局部修改（框选/涂抹重绘）"
                          className="p-1 rounded-md bg-black/55 text-white hover:bg-black/75 cursor-pointer"
                        >
                          <Wand2 className="w-3.5 h-3.5" />
                        </button>
                        {onSendToComposer && (
                          <button
                            type="button"
                            onPointerDown={(event) => event.stopPropagation()}
                            onClick={(event) => {
                              event.stopPropagation()
                              onSendToComposer([
                                {
                                  path: node.path!,
                                  name: node.title || baseName(node.path!),
                                  kind: 'image'
                                }
                              ])
                            }}
                            title="把这张图加入左侧对话附件"
                            className="p-1 rounded-md bg-black/55 text-white hover:bg-black/75 cursor-pointer"
                          >
                            <Send className="w-3.5 h-3.5" />
                          </button>
                        )}
                        <button
                          type="button"
                          onPointerDown={(event) => event.stopPropagation()}
                          onClick={(event) => {
                            event.stopPropagation()
                            onOpenPreview(node.path!, node.title || baseName(node.path!))
                          }}
                          title="在工作台预览"
                          className="p-1 rounded-md bg-black/55 text-white hover:bg-black/75 cursor-pointer"
                        >
                          <ExternalLink className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    )}
                    <div className="absolute inset-x-0 bottom-0 px-2.5 py-1.5 bg-gradient-to-t from-black/65 via-black/30 to-transparent flex items-center justify-between gap-2">
                      <span className="text-xs text-white truncate">
                        {node.title || (node.path ? baseName(node.path) : '')}
                      </span>
                      <span className="flex items-center gap-2 shrink-0">
                        {node.path && looksLikePanorama(node) && (
                          <button
                            type="button"
                            onPointerDown={(event) => event.stopPropagation()}
                            onClick={() => {
                              void loadPanoramaDataUrl(node.path!)
                                .then(setPanoDataUrl)
                                .catch(() => undefined)
                            }}
                            className="text-xs text-white bg-white/20 hover:bg-white/35 rounded-chip px-1.5 py-0.5 cursor-pointer"
                            title="打开全景预览（拖动环视）"
                          >
                            全景预览
                          </button>
                        )}
                        {node.naturalWidth && node.naturalHeight && (
                          <span className="text-xs text-white/75 font-mono opacity-0 group-hover/node:opacity-100 transition-opacity">
                            {node.naturalWidth}×{node.naturalHeight}
                          </span>
                        )}
                      </span>
                    </div>
                    {panoDataUrl && (
                      <PanoramaViewer
                        dataUrl={panoDataUrl}
                        title={node.title || (node.path ? baseName(node.path) : '')}
                        onClose={() => setPanoDataUrl(null)}
                      />
                    )}
                  </div>
                ) : node.type === 'video' ? (
                  <div className="w-full h-full rounded-card border border-line bg-black overflow-hidden relative shadow-2xs">
                    {node.path ? (
                      <video
                        src={mediaPreviewUrl(node.path)}
                        controls
                        preload="metadata"
                        className="w-full h-full object-contain"
                        onPointerDown={(event) => event.stopPropagation()}
                      />
                    ) : (
                      <div className="w-full h-full flex items-center justify-center text-xs text-white/70">
                        视频文件缺失
                      </div>
                    )}
                    <div className="absolute inset-x-0 top-0 px-2.5 py-1.5 bg-gradient-to-b from-black/60 to-transparent pointer-events-none">
                      <span className="text-xs text-white truncate block">
                        {node.title || (node.path ? baseName(node.path) : '视频')}
                      </span>
                    </div>
                  </div>
                ) : (
                  <div className="w-full h-full rounded-card border border-line bg-surface px-3 py-2 flex flex-col justify-center gap-1 shadow-2xs">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <span className="w-8 h-8 rounded-lg bg-surface-hover flex items-center justify-center text-brand shrink-0">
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

                {/* 左上角来源标签 + 锁定标记 */}
                <div className="absolute -top-3 left-2 flex items-center gap-1">
                  {node.taskId && node.turnNumber ? (
                    <button
                      type="button"
                      onPointerDown={(event) => event.stopPropagation()}
                      onClick={() => onSelectTask?.(node.taskId!)}
                      className="text-xs px-1.5 py-0.5 rounded-chip bg-surface border border-line text-muted-ink hover:text-brand shadow-2xs cursor-pointer"
                      title={node.aiPrompt ? `指令：${node.aiPrompt}\n点击回到对话` : '回到对应任务'}
                    >
                      {node.aiPrompt ? '✦ ' : ''}第 {node.turnNumber} 轮
                    </button>
                  ) : null}
                  {node.locked && (
                    <span
                      className="inline-flex items-center justify-center w-5 h-5 rounded-full bg-surface border border-line text-amber-600 shadow-2xs"
                      title="已锁定（右键解锁）"
                    >
                      <Lock className="w-3 h-3" />
                    </span>
                  )}
                </div>

                {/* 悬停左右连接端口：拖拽拉出节点连线 */}
                {node.type !== 'group' && node.status !== 'generating' && (
                  <>
                    <button
                      type="button"
                      title="拖动拉出关联连线"
                      onPointerDown={(e) => startConnect(e, node, 'right')}
                      className="opacity-0 group-hover/node:opacity-100 absolute -right-2 top-1/2 -translate-y-1/2 w-4 h-4 rounded-full bg-surface border-2 border-brand shadow-xs hover:scale-125 transition-all cursor-crosshair z-20"
                    />
                    <button
                      type="button"
                      title="拖动拉出关联连线"
                      onPointerDown={(e) => startConnect(e, node, 'left')}
                      className="opacity-0 group-hover/node:opacity-100 absolute -left-2 top-1/2 -translate-y-1/2 w-4 h-4 rounded-full bg-surface border-2 border-brand shadow-xs hover:scale-125 transition-all cursor-crosshair z-20"
                    />
                  </>
                )}

                {/* 搜索定位闪烁高亮 */}
                {props.flash && (
                  <div className="absolute inset-0 rounded-card ring-4 ring-brand/80 animate-pulse pointer-events-none z-30" />
                )}

                {/* 选中框与四角缩放手柄 */}
                {isSelected && (
                  <>
                    <div
                      className={clsx(
                        'absolute inset-0 rounded-card ring-2 pointer-events-none',
                        node.locked ? 'ring-amber-500/80' : 'ring-brand'
                      )}
                    />
                    {!node.locked &&
                      (['nw', 'ne', 'sw', 'se'] as const).map((dir) => (
                        <div
                          key={dir}
                          onPointerDown={(event) => onResizePointerDown(event, node, dir)}
                          title={node.type === 'image' ? '等比缩放（按住 Shift 自由拉伸）' : '调整大小'}
                          className="absolute w-2.5 h-2.5 bg-surface border-2 border-brand rounded-sm z-20"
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
  )
}
