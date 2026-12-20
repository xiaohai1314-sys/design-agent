import clsx from 'clsx'
import { ArrowRight, BookmarkPlus, Layers, Maximize, Sparkles } from 'lucide-react'
import React from 'react'
import type { CalibrationLayerPreviewResult, CalibrationLayerTemplate } from '@shared/ipc'
import { LAYER_ROLES } from '../planReviewModel'
import type { FrameSelectionItem, PreviewViewState } from './calibrationShared'
import { BUILDING_TYPES } from './calibrationShared'
import type { CalibrationStepProps } from './calibrationShared'

/** Step 2 的预览视口状态（主组件持有，视图只渲染） */
export type { PreviewViewState } from './calibrationShared'

/**
 * Step 2: 图层映射 + 悬停高亮 + 模板。
 * SVG 缩放/拖拽的事件处理逻辑（滚轮缩放锚点、拖拽平移）与原文件逐行一致，只搬家。
 */
export const CalibrationStep2: React.FC<
  CalibrationStepProps & {
    selectedPlans: FrameSelectionItem[]
    previewFrameKey: string | null
    layerPreview: CalibrationLayerPreviewResult | null
    previewBackdrop: string | null
    previewOpacity: number
    setPreviewOpacity: (v: number) => void
    previewView: PreviewViewState
    setPreviewView: React.Dispatch<React.SetStateAction<PreviewViewState>>
    previewSvgRef: React.RefObject<SVGSVGElement | null>
    previewDragRef: React.MutableRefObject<{ sx: number; sy: number; vx: number; vy: number } | null>
    layerRoles: Record<string, string>
    setLayerRoles: React.Dispatch<React.SetStateAction<Record<string, string>>>
    hoveredLayer: string | null
    setHoveredLayer: React.Dispatch<React.SetStateAction<string | null>>
    pinnedLayer: string | null
    setPinnedLayer: (v: string | null) => void
    fullLayerVectors: Record<string, { segments: Array<[number, number, number, number]>; total: number }>
    loadingFullLayer: string | null
    previewHighlightMeta: {
      layer: string
      path: string
      shown: number
      total: number
      isSampled: boolean
      isFullLoaded: boolean
    } | null
    newTplName: string
    setNewTplName: (v: string) => void
    defaultHeight: number
    setDefaultHeight: (v: number) => void
    buildingType: string
    setBuildingType: (v: string) => void
    onLoadLayerPreviewFor: (item: FrameSelectionItem) => void
    fetchFullLayerVectors: (layerName: string) => void
    fitPreviewView: () => void
    applyTemplateToRoles: (tpl: CalibrationLayerTemplate) => void
    handleSaveTemplate: (name: string, roles: Record<string, string>) => void
    handleDeleteTemplate: (id: string) => void
    runBuildAndDiagnose: () => void
    setStep: (s: 1) => void
  }
> = ({
  busyText,
  templates,
  selectedPlans,
  previewFrameKey,
  layerPreview,
  previewBackdrop,
  previewOpacity,
  setPreviewOpacity,
  previewView,
  setPreviewView,
  previewSvgRef,
  previewDragRef,
  layerRoles,
  setLayerRoles,
  hoveredLayer,
  setHoveredLayer,
  pinnedLayer,
  setPinnedLayer,
  fullLayerVectors,
  loadingFullLayer,
  previewHighlightMeta,
  newTplName,
  setNewTplName,
  defaultHeight,
  setDefaultHeight,
  buildingType,
  setBuildingType,
  onLoadLayerPreviewFor,
  fetchFullLayerVectors,
  fitPreviewView,
  applyTemplateToRoles,
  handleSaveTemplate,
  handleDeleteTemplate,
  runBuildAndDiagnose,
  setStep
}) => {
  const activePreviewHighlightLayer = hoveredLayer ?? pinnedLayer

  return (
  <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
    <div className="flex-1 min-h-0 flex overflow-hidden">
      {/* 左侧画布：PNG 底图 + 60fps 单层红线悬停高亮 */}
      <div className="flex-1 min-w-0 flex flex-col bg-surface-hover relative overflow-hidden">
        <div className="h-10 shrink-0 px-3 bg-surface border-b border-line flex items-center justify-between gap-2 text-xs">
          <div className="flex items-center gap-2 min-w-0">
            <span className="text-subtle-ink shrink-0">预览图幅</span>
            <select
              value={previewFrameKey ?? ''}
              onChange={(e) => {
                const hit = selectedPlans.find((p) => p.key === e.target.value)
                if (hit) onLoadLayerPreviewFor(hit)
              }}
              className="px-2 py-1 rounded-lg border border-line-strong bg-surface text-xs max-w-60 truncate"
            >
              {selectedPlans.map((p) => (
                <option key={p.key} value={p.key}>
                  {p.level === 'roof' ? '屋顶' : `${p.level}F`} · {p.info.label}
                  {p.info.drawing_no ? `（${p.info.drawing_no}）` : ''}
                </option>
              ))}
            </select>
            {previewHighlightMeta && (
              <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-rose-100 text-rose-700 font-medium text-xs">
                <span className="w-2 h-2 rounded-full bg-rose-600 shrink-0" />
                <span>
                  {previewHighlightMeta.isSampled ? '高亮（示意）' : '高亮'}：{previewHighlightMeta.layer}（
                  {previewHighlightMeta.isSampled
                    ? `${previewHighlightMeta.shown} / 共 ${previewHighlightMeta.total} 段`
                    : `${previewHighlightMeta.shown} 段`}
                )
                </span>
                {previewHighlightMeta.isSampled && !previewHighlightMeta.isFullLoaded && (
                  <button
                    type="button"
                    disabled={loadingFullLayer === previewHighlightMeta.layer}
                    onClick={() => fetchFullLayerVectors(previewHighlightMeta.layer)}
                    className="px-1.5 py-0.5 rounded bg-rose-600 text-white text-xs hover:bg-rose-700 disabled:opacity-50 cursor-pointer"
                  >
                    {loadingFullLayer === previewHighlightMeta.layer ? '拉取中…' : '拉全量'}
                  </button>
                )}
                {pinnedLayer && (
                  <button
                    type="button"
                    onClick={() => setPinnedLayer(null)}
                    className="ml-0.5 underline cursor-pointer"
                  >
                    取消锁定
                  </button>
                )}
              </span>
            )}
          </div>
          <div className="flex items-center gap-3 shrink-0">
            <label className="flex items-center gap-1.5 text-muted-ink">
              <span>底图</span>
              <input
                type="range"
                min={0.1}
                max={1}
                step={0.05}
                value={previewOpacity}
                onChange={(e) => setPreviewOpacity(Number(e.target.value))}
                className="w-20"
              />
            </label>
            <button
              type="button"
              onClick={fitPreviewView}
              title="适配全图"
              className="p-1.5 rounded-lg hover:bg-surface-hover text-muted-ink cursor-pointer"
            >
              <Maximize className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        <div className="flex-1 min-h-0 relative">
          {layerPreview ? (
            <svg
              ref={previewSvgRef}
              className="w-full h-full cursor-grab active:cursor-grabbing"
              viewBox={`${previewView.x} ${previewView.y} ${previewView.w} ${previewView.h}`}
              preserveAspectRatio="xMidYMid meet"
              onWheel={(e) => {
                e.preventDefault()
                const factor = e.deltaY > 0 ? 1.15 : 0.87
                const rect = previewSvgRef.current?.getBoundingClientRect()
                if (!rect) return
                const rx = (e.clientX - rect.left) / rect.width
                const ry = (e.clientY - rect.top) / rect.height
                setPreviewView((v) => {
                  const nw = v.w * factor
                  const nh = v.h * factor
                  return {
                    x: v.x + (v.w - nw) * rx,
                    y: v.y + (v.h - nh) * ry,
                    w: nw,
                    h: nh
                  }
                })
              }}
              onPointerDown={(e) => {
                if (e.button !== 0) return
                previewDragRef.current = {
                  sx: e.clientX,
                  sy: e.clientY,
                  vx: previewView.x,
                  vy: previewView.y
                }
              }}
              onPointerMove={(e) => {
                if (!previewDragRef.current || !previewSvgRef.current) return
                const rect = previewSvgRef.current.getBoundingClientRect()
                const scale = Math.max(previewView.w / rect.width, previewView.h / rect.height)
                const dx = (e.clientX - previewDragRef.current.sx) * scale
                const dy = (e.clientY - previewDragRef.current.sy) * scale
                setPreviewView((v) => ({
                  ...v,
                  x: previewDragRef.current!.vx - dx,
                  y: previewDragRef.current!.vy - dy
                }))
              }}
              onPointerUp={() => {
                previewDragRef.current = null
              }}
              onPointerLeave={() => {
                previewDragRef.current = null
              }}
            >
              <rect
                x={layerPreview.extent[0]}
                y={-layerPreview.extent[3]}
                width={layerPreview.extent[2] - layerPreview.extent[0]}
                height={layerPreview.extent[3] - layerPreview.extent[1]}
                fill="#ffffff"
              />
              {previewBackdrop && (
                <image
                  href={previewBackdrop}
                  x={layerPreview.extent[0]}
                  y={-layerPreview.extent[3]}
                  width={layerPreview.extent[2] - layerPreview.extent[0]}
                  height={layerPreview.extent[3] - layerPreview.extent[1]}
                  preserveAspectRatio="none"
                  opacity={previewOpacity}
                />
              )}
              {previewHighlightMeta?.path && (
                <g style={{ pointerEvents: 'none' }}>
                  <path
                    d={previewHighlightMeta.path}
                    fill="none"
                    stroke="rgba(239,68,68,0.28)"
                    strokeWidth={Math.max(previewView.w / 200, 120)}
                    strokeLinecap="round"
                  />
                  <path
                    d={previewHighlightMeta.path}
                    fill="none"
                    stroke="#ef4444"
                    strokeWidth={Math.max(previewView.w / 480, 45)}
                    strokeLinecap="round"
                  />
                </g>
              )}
            </svg>
          ) : (
            <div className="w-full h-full flex items-center justify-center text-xs text-subtle-ink">
              正在准备图层底图…
            </div>
          )}
        </div>
      </div>

      {/* 右侧：图层模板 + 悬停图层映射清单 */}
      <aside className="w-[360px] shrink-0 bg-surface border-l border-line flex flex-col overflow-hidden">
        <div className="p-3.5 border-b border-line space-y-2.5 bg-surface-muted/70">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-secondary-ink flex items-center gap-1.5">
              <Layers className="w-3.5 h-3.5 text-brand" />
              设计院图层映射模板
            </span>
          </div>
          <div className="flex flex-wrap gap-1.5 max-h-24 overflow-y-auto">
            {templates.map((tpl) => (
              <div
                key={tpl.id}
                className="inline-flex items-center rounded-lg border border-line bg-surface overflow-hidden text-xs"
              >
                <button
                  type="button"
                  onClick={() => applyTemplateToRoles(tpl)}
                  title={tpl.description || tpl.name}
                  className="px-2 py-1 hover:bg-brand-soft hover:text-brand cursor-pointer"
                >
                  {tpl.name}
                </button>
                {!tpl.builtin && (
                  <button
                    type="button"
                    onClick={() => handleDeleteTemplate(tpl.id)}
                    title="删除模板"
                    className="px-1.5 py-1 text-subtle-ink hover:text-rose-600 hover:bg-rose-50 border-l border-line cursor-pointer"
                  >
                    ×
                  </button>
                )}
              </div>
            ))}
          </div>
          <div className="flex items-center gap-1.5">
            <input
              value={newTplName}
              onChange={(e) => setNewTplName(e.target.value)}
              placeholder="将当前图层映射保存为模板（如 XX设计院）"
              className="flex-1 min-w-0 px-2.5 py-1.5 rounded-lg border border-line-strong bg-surface text-xs"
            />
            <button
              type="button"
              disabled={!newTplName.trim()}
              onClick={() => {
                const n = newTplName.trim()
                if (!n) return
                handleSaveTemplate(n, layerRoles)
                setNewTplName('')
              }}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-shade-strong text-white text-xs disabled:opacity-40 cursor-pointer shrink-0"
            >
              <BookmarkPlus className="w-3 h-3" />
              <span>保存</span>
            </button>
          </div>
        </div>

        <div className="px-3.5 py-2 border-b border-line text-xs text-subtle-ink flex items-center justify-between">
          <span>划过即时高亮；点击锁定并自动拉取全量线段</span>
          <span>共 {layerPreview?.layers.length ?? 0} 层</span>
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto p-2.5 space-y-1">
          {(layerPreview?.layers ?? []).map((layer) => {
            const hasVec = layer.vectorCount > 0
            const totalVec = layer.totalVectors ?? layer.vectorCount
            const isSampled = totalVec > layer.vectorCount && !fullLayerVectors[layer.name]
            const isHi = activePreviewHighlightLayer === layer.name
            const role = layerRoles[layer.name] ?? ''
            return (
              <div
                key={layer.name}
                onMouseEnter={() => hasVec && setHoveredLayer(layer.name)}
                onMouseLeave={() => setHoveredLayer((cur: string | null) => (cur === layer.name ? null : cur))}
                className={clsx(
                  'flex items-center gap-2 px-2 py-1.5 rounded-lg transition-colors',
                  isHi ? 'bg-rose-50 ring-1 ring-rose-300' : 'hover:bg-surface-hover'
                )}
              >
                <button
                  type="button"
                  onClick={() => {
                    if (!hasVec) return
                    const nextPin = pinnedLayer === layer.name ? null : layer.name
                    setPinnedLayer(nextPin)
                    if (nextPin && isSampled) fetchFullLayerVectors(nextPin)
                  }}
                  className={clsx(
                    'flex-1 min-w-0 text-left truncate text-xs cursor-pointer',
                    isHi ? 'text-rose-700 font-semibold' : 'text-secondary-ink'
                  )}
                  title={
                    isSampled
                      ? `${layer.name}（预览示意 ${layer.vectorCount}/${totalVec} 段，点击锁定并拉全量）`
                      : `${layer.name}（${layer.count} 个图元）`
                  }
                >
                  {pinnedLayer === layer.name ? '● ' : ''}
                  {layer.name}
                </button>
                {isSampled && (
                  <span className="px-1 py-0.5 rounded bg-amber-100 text-amber-800 text-[9px] shrink-0">示意</span>
                )}
                <span className="text-xs text-subtle-ink w-10 text-right shrink-0">{layer.count}</span>
                <select
                  value={role}
                  onChange={(e) => setLayerRoles((prev) => ({ ...prev, [layer.name]: e.target.value }))}
                  className={clsx(
                    'w-28 px-1.5 py-1 rounded-md border text-xs',
                    role ? 'border-brand-border bg-brand-soft text-brand-deep font-medium' : 'border-line text-subtle-ink'
                  )}
                >
                  {LAYER_ROLES.map((r) => (
                    <option key={r.value} value={r.value}>
                      {r.label}
                    </option>
                  ))}
                </select>
              </div>
            )
          })}
        </div>

        {/* 提取默认参数 */}
        <div className="p-3 border-t border-line bg-surface-muted/70 grid grid-cols-2 gap-2 text-xs">
          <label className="space-y-1">
            <span className="text-xs text-subtle-ink">默认层高 (mm)</span>
            <input
              type="number"
              value={defaultHeight}
              onChange={(e) => setDefaultHeight(Number(e.target.value) || 2800)}
              className="w-full px-2 py-1 rounded-lg border border-line-strong bg-surface text-xs"
            />
          </label>
          <label className="space-y-1">
            <span className="text-xs text-subtle-ink">建筑类型</span>
            <select
              value={buildingType}
              onChange={(e) => setBuildingType(e.target.value)}
              className="w-full px-2 py-1 rounded-lg border border-line-strong bg-surface text-xs"
            >
              {BUILDING_TYPES.map((bt) => (
                <option key={bt.value} value={bt.value}>
                  {bt.label}
                </option>
              ))}
            </select>
          </label>
        </div>
      </aside>
    </div>

    <footer className="h-13 shrink-0 px-5 bg-surface border-t border-line flex items-center justify-between text-xs">
      <button
        type="button"
        onClick={() => setStep(1)}
        className="px-3.5 py-1.5 rounded-lg border border-line text-secondary-ink hover:bg-surface-hover cursor-pointer"
      >
        ← 返回选图幅
      </button>
      <button
        type="button"
        disabled={Boolean(busyText)}
        onClick={runBuildAndDiagnose}
        className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-brand text-white font-medium hover:bg-brand-hover disabled:opacity-40 cursor-pointer"
      >
        <Sparkles className="w-3.5 h-3.5" />
        <span>提取全部楼层并执行平立剖校准 →</span>
      </button>
    </footer>
  </div>
  )
}

// BUILDING_TYPES 从 calibrationShared 导入，此处不能重复定义（类型单一来源纪律）
import { BUILDING_TYPES as BUILDING_TYPES_PLACEHOLDER } from './calibrationShared'
