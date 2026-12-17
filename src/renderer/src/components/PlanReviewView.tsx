import React, { useMemo } from 'react'
import { Box, Check, Home, Layers, ListChecks, Maximize, Redo2, SlidersHorizontal, Trash2, Undo2, X } from 'lucide-react'
import clsx from 'clsx'
import {
  exists,
  reviewIssueKey,
  reviewIssueStatus,
  type PlanDoc,
  type Pt,
  type ReviewIssue,
  type ReviewIssueMark,
  type ReviewIssueState,
  type ReviewPrep,
  type Selection
} from './planReviewModel'
import type { RoofDraw, SideTab, SiteDraw, Tool, View } from './planReviewShared'
import type { CalibrationEvidenceComponent, CalibrationLayerTemplate } from '@shared/ipc'
import { PlanSidePanel } from './PlanSidePanel'
import { PlanCanvas } from './PlanCanvas'
import { TOOLS } from './planReviewTools'
import type { PlanPointerHandlers } from './usePlanPointerHandlers'

interface PlanReviewViewProps {
  hint: string
  embedded: boolean
  submitting: boolean
  error: string | null
  confirmLabel?: string
  cancelLabel?: string
  overlayWallSegments?: Array<[number, number, number, number]>
  overlayLabel?: string
  layerTemplates?: CalibrationLayerTemplate[]
  onSaveLayerTemplate?: (name: string, roles: Record<string, string>) => Promise<void>
  evidence?: CalibrationEvidenceComponent[]
  base: PlanDoc | null
  doc: PlanDoc
  prep: ReviewPrep
  issueMarks: Record<string, ReviewIssueMark>
  setIssueMarks: React.Dispatch<React.SetStateAction<Record<string, ReviewIssueMark>>>
  handleCancel: () => Promise<void>
  handleConfirm: () => Promise<void>
  tool: Tool
  setTool: React.Dispatch<React.SetStateAction<Tool>>
  setWallStart: React.Dispatch<React.SetStateAction<Pt | null>>
  newWallThickness: number
  setNewWallThickness: React.Dispatch<React.SetStateAction<number>>
  historyRef: { current: PlanDoc[] }
  undo: () => void
  futureRef: { current: PlanDoc[] }
  redo: () => void
  sel: Selection | null
  setSel: React.Dispatch<React.SetStateAction<Selection | null>>
  removeSelected: () => void
  fitAll: () => void
  backdrop: string | null
  backdropOpacity: number
  setBackdropOpacity: React.Dispatch<React.SetStateAction<number>>
  show: {
    rooms: boolean
    openings: boolean
    columns: boolean
    stairs: boolean
    railings: boolean
    site: boolean
    axes: boolean
    roof: boolean
    roofs: boolean
  }
  setShow: React.Dispatch<React.SetStateAction<PlanReviewViewProps['show']>>
  showOverlay: boolean
  setShowOverlay: React.Dispatch<React.SetStateAction<boolean>>
  wrapRef: { current: HTMLDivElement | null }
  tab: SideTab
  setTab: React.Dispatch<React.SetStateAction<SideTab>>
  view: View
  px: number
  roofDraw: RoofDraw | null
  siteDraw: SiteDraw | null
  wallStart: Pt | null
  cursor: Pt | null
  snapHint: string | undefined
  toast: string | null
  svgRef: { current: SVGSVGElement | null }
  handlers: PlanPointerHandlers
  toPlan: (clientX: number, clientY: number) => Pt
  setCursor: React.Dispatch<React.SetStateAction<Pt | null>>
  activeIssueIdx: number
  setActiveIssueIdx: React.Dispatch<React.SetStateAction<number>>
  changes: number
  layerRoles: Record<string, string>
  setLayerRoles: React.Dispatch<React.SetStateAction<Record<string, string>>>
  tplNameDraft: string
  setTplNameDraft: React.Dispatch<React.SetStateAction<string>>
  hoveredLayer: string | null
  setHoveredLayer: React.Dispatch<React.SetStateAction<string | null>>
  pinnedLayer: string | null
  setPinnedLayer: React.Dispatch<React.SetStateAction<string | null>>
  updateDoc: (mutate: (draft: PlanDoc) => void) => void
  commit: (next: PlanDoc, prev?: PlanDoc) => void
  focusPoint: (p: Pt) => void
  handleReextract: () => Promise<void>
  handleAddRoof: () => void
  useBuildingOutline: (id: string) => void
  startRoofDraw: (id: string, kind: 'outline' | 'ridge') => void
  setToast: React.Dispatch<React.SetStateAction<string | null>>
  setRoofDraw: React.Dispatch<React.SetStateAction<RoofDraw | null>>
  setSiteDraw: React.Dispatch<React.SetStateAction<SiteDraw | null>>
}

export const PlanReviewView: React.FC<PlanReviewViewProps> = ({
  hint,
  embedded,
  submitting,
  error,
  confirmLabel,
  cancelLabel,
  overlayWallSegments,
  overlayLabel,
  layerTemplates,
  onSaveLayerTemplate,
  evidence,
  base,
  doc,
  prep,
  issueMarks,
  setIssueMarks,
  handleCancel,
  handleConfirm,
  tool,
  setTool,
  setWallStart,
  newWallThickness,
  setNewWallThickness,
  historyRef,
  undo,
  futureRef,
  redo,
  sel,
  setSel,
  removeSelected,
  fitAll,
  backdrop,
  backdropOpacity,
  setBackdropOpacity,
  show,
  setShow,
  showOverlay,
  setShowOverlay,
  wrapRef,
  tab,
  setTab,
  view,
  px,
  roofDraw,
  siteDraw,
  wallStart,
  cursor,
  snapHint,
  toast,
  svgRef,
  handlers,
  toPlan,
  setCursor,
  activeIssueIdx,
  setActiveIssueIdx,
  changes,
  layerRoles,
  setLayerRoles,
  tplNameDraft,
  setTplNameDraft,
  hoveredLayer,
  setHoveredLayer,
  pinnedLayer,
  setPinnedLayer,
  updateDoc,
  commit,
  focusPoint,
  handleReextract,
  handleAddRoof,
  useBuildingOutline,
  startRoofDraw,
  setToast,
  setRoofDraw,
  setSiteDraw,
}) => {
  const { beginDrag, onBackgroundDown, onMove, onUp, onWallDown, onPick } = handlers
  const selWall = doc && sel?.kind === 'wall' ? doc.walls.find((w) => w.id === sel.id) ?? null : null
  const selOpening = doc && sel?.kind === 'opening' ? doc.openings.find((o) => o.id === sel.id) ?? null : null
  const selColumn = doc && sel?.kind === 'column' ? (doc.columns ?? []).find((c) => c.id === sel.id) ?? null : null
  const selRoom = doc && sel?.kind === 'room' ? doc.rooms.find((r) => r.id === sel.id) ?? null : null
  const selStair = doc && sel?.kind === 'stair' ? (doc.stairs ?? []).find((s) => s.id === sel.id) ?? null : null
  const selRailing = doc && sel?.kind === 'railing' ? (doc.railings ?? []).find((r) => r.id === sel.id) ?? null : null
  const selRoof = doc && sel?.kind === 'roof' ? (doc.roofs ?? []).find((r) => r.id === sel.id) ?? null : null
  const selSiteStep = doc && sel?.kind === 'site-step' ? (doc.site?.steps ?? []).find((x) => x.id === sel.id) ?? null : null
  const selSiteRamp = doc && sel?.kind === 'site-ramp' ? (doc.site?.ramps ?? []).find((x) => x.id === sel.id) ?? null : null
  const selSiteCanopy = doc && sel?.kind === 'site-canopy' ? (doc.site?.canopies ?? []).find((x) => x.id === sel.id) ?? null : null
  const selSiteTrim = doc && sel?.kind === 'site-trim' ? (doc.site?.trims ?? []).find((x) => x.id === sel.id) ?? null : null
  const activeHighlightLayer = hoveredLayer ?? pinnedLayer
  const highlightLayerPath = useMemo(() => {
    if (!activeHighlightLayer || !prep?.layer_vectors) return ''
    const segs = prep.layer_vectors[activeHighlightLayer]
    if (!segs || segs.length === 0) return ''
    const parts: string[] = []
    for (let i = 0; i < segs.length; i++) {
      const [x0, y0, x1, y1] = segs[i]
      parts.push(`M${x0} ${-y0}L${x1} ${-y1}`)
    }
    return parts.join('')
  }, [activeHighlightLayer, prep])

  const overlayWallPath = useMemo(() => {
    if (!showOverlay || !overlayWallSegments?.length) return ''
    const parts: string[] = []
    for (let i = 0; i < overlayWallSegments.length; i++) {
      const [x0, y0, x1, y1] = overlayWallSegments[i]
      parts.push(`M${x0} ${-y0}L${x1} ${-y1}`)
    }
    return parts.join('')
  }, [showOverlay, overlayWallSegments])
  const wallsById = new Map(doc.walls.map((w) => [w.id, w]))
  const issueAll = prep.issues.filter((i) => !i.target || exists(doc, i.target))
  const issueMeta: Record<string, { state: ReviewIssueState; reason?: string }> = {}
  for (const i of issueAll) {
    const state = reviewIssueStatus(i, base, doc, issueMarks)
    const mark = issueMarks[reviewIssueKey(i)]
    issueMeta[i.id] = { state, ...(mark?.reason ? { reason: mark.reason } : {}) }
  }
  // 待核只剩真正没处理的：删掉的构件、改过的构件、人工标记的已处理 / 忽略都不再算待核
  const issueOpen = issueAll.filter((i) => issueMeta[i.id].state === 'open')
  const issueHandled = issueAll.filter((i) => issueMeta[i.id].state !== 'open')
  const activeIssue = activeIssueIdx >= 0 && activeIssueIdx < issueOpen.length ? issueOpen[activeIssueIdx] : null
  const handle = 5 * px
  const fontSize = 12 * px
  const [ex0, ey0, ex1, ey1] = prep.extent

  const jumpToIssue = (idx: number): void => {
    if (issueOpen.length === 0) return
    const next = ((idx % issueOpen.length) + issueOpen.length) % issueOpen.length
    setActiveIssueIdx(next)
    const item = issueOpen[next]
    if (item.point) focusPoint(item.point)
    if (item.target) setSel(item.target)
  }

  const markIssue = (issue: ReviewIssue, status: 'fixed' | 'ignored' | null, reason?: string): void => {
    const key = reviewIssueKey(issue)
    setIssueMarks((prev) => {
      const next = { ...prev }
      if (!status) {
        delete next[key]
        return next
      }
      const trimmed = (reason ?? '').trim()
      next[key] = { key, status, ...(trimmed ? { reason: trimmed } : {}) }
      return next
    })
  }
  return (
    <div className={embedded ? 'w-full h-full flex flex-col bg-surface overflow-hidden' : 'fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-3'}>
      <div className={embedded ? 'w-full h-full flex flex-col overflow-hidden bg-surface' : 'rounded-modal bg-surface border border-line shadow-modal overflow-hidden flex flex-col w-[96vw] h-[94vh]'}>
        {/* 标题 */}
        {!embedded && (
          <div className="flex items-center justify-between px-5 py-3 border-b border-line bg-surface-muted">
            <div className="min-w-0">
              <div className="text-xs font-semibold text-brand">平面识别结果人工审核</div>
              <div className="text-sm font-semibold text-ink mt-0.5 truncate">{hint}</div>
            </div>
            <button type="button" disabled={submitting} onClick={() => void handleCancel()} className="p-1.5 rounded-lg text-subtle-ink hover:text-secondary-ink hover:bg-line/60 disabled:opacity-40 cursor-pointer">
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {/* 工具栏 */}
        <div className="flex items-center gap-1.5 px-4 py-2 border-b border-line text-xs flex-wrap">
          {TOOLS.map((t) => {
            const Icon = t.icon
            return (
              <button
                key={t.id}
                type="button"
                title={`${t.label}（${t.key}）`}
                onClick={() => {
                  setTool(t.id)
                  setWallStart(null)
                }}
                className={clsx(
                  'inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg font-medium cursor-pointer',
                  tool === t.id ? 'bg-shade-strong text-white' : 'bg-surface-hover text-secondary-ink hover:bg-line'
                )}
              >
                <Icon className="w-3.5 h-3.5" />
                <span>{t.label}</span>
              </button>
            )
          })}
          {tool === 'wall' && (
            <label className="flex items-center gap-1.5 ml-1 text-muted-ink">
              <span>墙厚</span>
              <input
                type="number"
                min={50}
                max={800}
                step={10}
                value={newWallThickness}
                onChange={(e) => setNewWallThickness(Math.max(50, Number(e.target.value) || 200))}
                className="w-16 px-1.5 py-0.5 rounded border border-line-strong"
              />
            </label>
          )}
          <div className="w-px h-5 bg-line mx-1" />
          <button type="button" title="撤销（Ctrl+Z）" disabled={historyRef.current.length === 0} onClick={undo} className="p-1.5 rounded-lg text-muted-ink hover:bg-surface-hover disabled:opacity-30 cursor-pointer">
            <Undo2 className="w-3.5 h-3.5" />
          </button>
          <button type="button" title="重做（Ctrl+Y）" disabled={futureRef.current.length === 0} onClick={redo} className="p-1.5 rounded-lg text-muted-ink hover:bg-surface-hover disabled:opacity-30 cursor-pointer">
            <Redo2 className="w-3.5 h-3.5" />
          </button>
          <button type="button" title="删除选中（Delete）" disabled={!sel} onClick={removeSelected} className="p-1.5 rounded-lg text-muted-ink hover:bg-surface-hover disabled:opacity-30 cursor-pointer">
            <Trash2 className="w-3.5 h-3.5" />
          </button>
          <button type="button" title="全图" onClick={fitAll} className="p-1.5 rounded-lg text-muted-ink hover:bg-surface-hover cursor-pointer">
            <Maximize className="w-3.5 h-3.5" />
          </button>
          <div className="ml-auto flex items-center gap-3 text-muted-ink">
            {backdrop && (
              <label className="flex items-center gap-1.5">
                <span>底图</span>
                <input type="range" min={0} max={1} step={0.05} value={backdropOpacity} onChange={(e) => setBackdropOpacity(Number(e.target.value))} className="w-20" />
              </label>
            )}
            {(
              [
                ['rooms', '房间'],
                ['openings', '门窗'],
                ['columns', '柱'],
                ['stairs', '楼梯'],
                ['railings', '栏杆'],
                ['site', '场地/外装'],
                ['axes', '轴网'],
                ['roof', '屋面'],
                ['roofs', '坡屋顶']
              ] as const
            ).map(([key, label]) => (
              <label key={key} className="flex items-center gap-1 cursor-pointer select-none">
                <input type="checkbox" checked={show[key]} onChange={(e) => setShow((s) => ({ ...s, [key]: e.target.checked }))} />
                <span>{label}</span>
              </label>
            ))}
            {overlayWallSegments && overlayWallSegments.length > 0 && (
              <label className="flex items-center gap-1 cursor-pointer select-none text-orange-700 font-medium">
                <input type="checkbox" checked={showOverlay} onChange={(e) => setShowOverlay(e.target.checked)} />
                <span>{overlayLabel || '叠看相邻层'}</span>
              </label>
            )}
          </div>
        </div>

        <div className="flex flex-1 min-h-0">
          {/* 画布 */}
          <div ref={wrapRef} className="relative flex-1 min-w-0 bg-surface-hover">
            {activeHighlightLayer && prep.layer_vectors?.[activeHighlightLayer] && (() => {
              const shown = prep.layer_vectors[activeHighlightLayer].length
              const total = prep.layer_vector_totals?.[activeHighlightLayer] ?? shown
              const isSampled = total > shown
              return (
                <div className="pointer-events-none absolute top-2.5 left-2.5 z-10 inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-surface/95 border border-rose-200 text-[11px] text-rose-700 shadow-xs">
                  <span className="w-2 h-2 rounded-full bg-rose-600" />
                  <span className="font-semibold">
                    {isSampled ? '高亮（示意）' : '高亮'}：{activeHighlightLayer}
                  </span>
                  <span className="text-rose-500">
                    {isSampled ? `${shown} / 共 ${total} 段` : `${shown} 段`}
                  </span>
                </div>
              )
            })()}
            <PlanCanvas
              doc={doc}
              prep={prep}
              tab={tab}
              tool={tool}
              sel={sel}
              selWall={selWall}
              selRoom={selRoom}
              selRoof={selRoof}
              show={show}
              view={view}
              px={px}
              fontSize={fontSize}
              handle={handle}
              ex0={ex0}
              ey0={ey0}
              ex1={ex1}
              ey1={ey1}
              backdrop={backdrop}
              backdropOpacity={backdropOpacity}
              overlayWallPath={overlayWallPath}
              highlightLayerPath={highlightLayerPath}
              activeHighlightLayer={activeHighlightLayer}
              layerVectorTotals={prep.layer_vector_totals}
              activeIssue={activeIssue}
              issueOpen={issueOpen}
              roofDraw={roofDraw}
              siteDraw={siteDraw}
              wallStart={wallStart}
              newWallThickness={newWallThickness}
              cursor={cursor}
              snapHint={snapHint}
              toast={toast}
              wallsById={wallsById}
              svgRef={svgRef}
              onBackgroundDown={onBackgroundDown}
              onMove={onMove}
              onUp={onUp}
              onPick={onPick}
              onWallDown={onWallDown}
              beginDrag={beginDrag}
              toPlan={toPlan}
              setCursor={setCursor}
              setSel={setSel}
            />
            {/* 状态条 */}
            <div className="absolute left-3 bottom-3 flex items-center gap-3 rounded-lg bg-surface/90 px-2.5 py-1 text-[11px] text-muted-ink shadow">
              <span>{TOOLS.find((t) => t.id === tool)?.label}</span>
              {cursor && <span>{`x ${Math.round(cursor[0])}  y ${Math.round(cursor[1])}`}</span>}
              {snapHint && <span className="text-violet-600">{snapHint}</span>}
              {tool === 'wall' && <span>{wallStart ? '点下一点继续画，Esc 结束' : '点起点'}</span>}
              {roofDraw && (
                <span className="text-cyan-700">
                  {roofDraw.kind === 'ridge' ? '点屋脊两端' : roofDraw.points.length >= 3 ? '点第一个点闭合轮廓，Esc 取消' : '点檐口轮廓，至少 3 点'}
                </span>
              )}
              {(tool === 'door' || tool === 'window') && <span>点在墙上</span>}
              <span className="text-subtle-ink">滚轮缩放 · 拖空白处平移</span>
            </div>
            {toast && <div className="absolute left-1/2 top-3 -translate-x-1/2 rounded-lg bg-shade-strong/90 px-3 py-1.5 text-xs text-white shadow">{toast}</div>}
          </div>

          {/* 侧栏 */}
          <div className="w-[320px] shrink-0 border-l border-line flex flex-col min-h-0">
            <div className="flex border-b border-line text-xs">
              {(
                [
                  ['props', '属性', SlidersHorizontal],
                  ['roof', '屋顶', Home],
                  ['site', '场地', Box],
                  ['issues', `待核 ${issueOpen.length}`, ListChecks],
                  ['layers', '图层', Layers]
                ] as const
              ).map(([key, label, Icon]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setTab(key)}
                  className={clsx('flex-1 inline-flex items-center justify-center gap-1 py-2 cursor-pointer', tab === key ? 'text-ink font-semibold border-b-2 border-shade-strong' : 'text-subtle-ink')}
                >
                  <Icon className="w-3.5 h-3.5" />
                  {label}
                </button>
              ))}
            </div>
            <div className="flex-1 min-h-0 overflow-auto p-3 text-xs text-secondary-ink space-y-3">
              <PlanSidePanel
                tab={tab}
                setTab={setTab}
                doc={doc}
                prep={prep}
                sel={sel}
                selWall={selWall}
                selOpening={selOpening}
                selColumn={selColumn}
                selRoom={selRoom}
                selStair={selStair}
                selRailing={selRailing}
                selSiteStep={selSiteStep}
                selSiteRamp={selSiteRamp}
                selSiteCanopy={selSiteCanopy}
                selSiteTrim={selSiteTrim}
                issueOpen={issueOpen}
                issueHandled={issueHandled}
                issueMeta={issueMeta}
                markIssue={markIssue}
                activeIssueIdx={activeIssueIdx}
                changes={changes}
                submitting={submitting}
                roofDraw={roofDraw}
                siteDraw={siteDraw}
                layerRoles={layerRoles}
                layerTemplates={layerTemplates}
                evidence={evidence}
                tplNameDraft={tplNameDraft}
                updateDoc={updateDoc}
                commit={commit}
                removeSelected={removeSelected}
                jumpToIssue={jumpToIssue}
                handleReextract={handleReextract}
                handleAddRoof={handleAddRoof}
                useBuildingOutline={useBuildingOutline}
                startRoofDraw={startRoofDraw}
                setSel={setSel}
                setTool={setTool}
                setToast={setToast}
                setRoofDraw={setRoofDraw}
                setSiteDraw={setSiteDraw}
                setWallStart={setWallStart}
                setActiveIssueIdx={setActiveIssueIdx}
                setHoveredLayer={setHoveredLayer}
                setPinnedLayer={setPinnedLayer}
                setLayerRoles={setLayerRoles}
                setTplNameDraft={setTplNameDraft}
                activeHighlightLayer={activeHighlightLayer}
                pinnedLayer={pinnedLayer}
                focusPoint={focusPoint}
                onSaveLayerTemplate={onSaveLayerTemplate}
              />
            </div>
          </div>
        </div>

        {/* 底栏 */}
        <div className="flex items-center justify-between gap-2.5 px-5 py-3 border-t border-line bg-surface-muted text-xs">
          <div className="text-muted-ink">
            墙 {doc.walls.length} · 门 {doc.openings.filter((o) => o.type === 'door').length} · 窗 {doc.openings.filter((o) => o.type === 'window').length} · 柱 {(doc.columns ?? []).length} · 房间 {doc.rooms.length}
            {(doc.roofs ?? []).length > 0 && ` · 屋顶 ${(doc.roofs ?? []).length}`}
            {changes > 0 && <span className="ml-3 font-semibold text-violet-700">已改 {changes} 处</span>}
            {error && <span className="ml-3 text-rose-600">{error}</span>}
          </div>
          <div className="flex items-center gap-2.5">
            {!embedded && (
              <button type="button" disabled={submitting} onClick={() => void handleCancel()} className="px-3.5 py-1.5 rounded-lg border border-line-strong text-secondary-ink hover:bg-surface-hover disabled:opacity-40 cursor-pointer">
                {cancelLabel ?? '取消（不改）'}
              </button>
            )}
            <button type="button" disabled={submitting} onClick={() => void handleConfirm()} className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg bg-brand text-white hover:bg-brand-hover disabled:opacity-40 cursor-pointer">
              <Check className="w-3.5 h-3.5" />
              {confirmLabel ?? (changes > 0 ? `确认 ${changes} 处修改，继续` : '没有问题，继续')}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
