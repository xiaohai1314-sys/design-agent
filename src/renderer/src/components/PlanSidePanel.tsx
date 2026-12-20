import React, { useState } from 'react'
import { Plus, Trash2 } from 'lucide-react'
import clsx from 'clsx'
import {
  type PSiteCanopy,
  type PSiteRamp,
  type PSiteStep,
  type PSiteTrim,
  ROOF_FORMS,
  type PlanDoc,
  type ReviewIssue,
  type ReviewIssueState,
  type ReviewPrep,
  type POpening,
  type PRoof,
  type Pt,
  type RoofForm,
  type Selection,
  deleteSelection,
  moveWallEnd,
  pointAtWallOffset,
  setOpeningType,
  setRoofRidge,
  wallLength,
  polygonArea
} from './planReviewModel'
import type { CalibrationEvidenceComponent, CalibrationLayerTemplate } from '@shared/ipc'
import { OPENING_LABELS, type RoofDraw, type SideTab, type SiteDraw, type Tool } from './planReviewShared'
import { FloorEvidenceList, OpeningEvidenceCard } from './OpeningEvidenceCard'
import { PropBlock, NumRow, TextRow, mutWall, mutOpening, mutColumn, mutRoom, mutStair, mutRailing, mutRoof } from './planReviewWidgets'
import { PlanSiteTab } from './plan/PlanSiteTab'
import { PlanLayersTab } from './plan/PlanLayersTab'


export interface PlanSidePanelProps {
  tab: SideTab
  setTab: (t: SideTab) => void
  doc: PlanDoc
  prep: ReviewPrep
  sel: Selection | null
  selWall: PlanDoc['walls'][number] | null
  selOpening: POpening | null
  selColumn: NonNullable<PlanDoc['columns']>[number] | null
  selRoom: PlanDoc['rooms'][number] | null
  selStair: NonNullable<PlanDoc['stairs']>[number] | null
  selRailing: NonNullable<PlanDoc['railings']>[number] | null
  selSiteStep: PSiteStep | null
  selSiteRamp: PSiteRamp | null
  selSiteCanopy: PSiteCanopy | null
  selSiteTrim: PSiteTrim | null
  issueOpen: ReviewPrep['issues']
  issueHandled: ReviewPrep['issues']
  issueMeta: Record<string, { state: ReviewIssueState; reason?: string }>
  markIssue: (issue: ReviewIssue, status: 'fixed' | 'ignored' | null, reason?: string) => void
  activeIssueIdx: number
  changes: number
  submitting: boolean
  roofDraw: RoofDraw | null
  siteDraw: SiteDraw | null
  layerRoles: Record<string, string>
  activeHighlightLayer: string | null
  pinnedLayer: string | null
  layerTemplates?: CalibrationLayerTemplate[]
  /** 本层构件证据：选中门窗时显示来源卡，也可从列表点选定位 */
  evidence?: CalibrationEvidenceComponent[]
  tplNameDraft: string
  updateDoc: (mutate: (draft: PlanDoc) => void) => void
  commit: (doc: PlanDoc) => void
  focusPoint: (p: Pt, minSpan?: number) => void
  removeSelected: () => void
  jumpToIssue: (idx: number) => void
  handleReextract: () => Promise<void>
  handleAddRoof: () => void
  useBuildingOutline: (id: string) => void
  startRoofDraw: (id: string, kind: 'outline' | 'ridge') => void
  setSel: (s: Selection | null) => void
  setTool: (t: Tool) => void
  setToast: (t: string | null) => void
  setRoofDraw: (d: RoofDraw | null) => void
  setSiteDraw: (d: SiteDraw | null) => void
  setWallStart: (p: Pt | null) => void
  setActiveIssueIdx: (i: number) => void
  setHoveredLayer: (s: string | null | ((cur: string | null) => string | null)) => void
  setPinnedLayer: (s: string | null | ((cur: string | null) => string | null)) => void
  setLayerRoles: (r: Record<string, string> | ((prev: Record<string, string>) => Record<string, string>)) => void
  setTplNameDraft: (s: string | ((prev: string) => string)) => void
  onSaveLayerTemplate?: (name: string, roles: Record<string, string>) => Promise<void>
}



/** 平面审核侧栏内容：属性 / 屋顶 / 场地 / 待核 / 图层 五个页签（自 PlanReviewModal.tsx 原样外移，P1-2） */
export const PlanSidePanel: React.FC<PlanSidePanelProps> = (props) => {
  const [layerFilter, setLayerFilter] = useState('')
  const [ignoringId, setIgnoringId] = useState<string | null>(null)
  const [ignoreReason, setIgnoreReason] = useState('')
  const {
    tab, setTab, doc, prep, sel,
    selWall, selOpening, selColumn, selRoom, selStair, selRailing,
    selSiteStep, selSiteRamp, selSiteCanopy, selSiteTrim,
    issueOpen, issueHandled, issueMeta, markIssue, activeIssueIdx, changes, submitting,
    roofDraw, siteDraw, layerRoles, activeHighlightLayer, pinnedLayer, layerTemplates, evidence, tplNameDraft,
    updateDoc, commit, removeSelected, jumpToIssue, handleReextract, focusPoint,
    handleAddRoof, useBuildingOutline, startRoofDraw,
    setSel, setTool, setToast, setRoofDraw, setSiteDraw, setWallStart,
    setActiveIssueIdx, setHoveredLayer, setPinnedLayer, setLayerRoles, setTplNameDraft,
    onSaveLayerTemplate
  } = props
  const selEvidence = selOpening
    ? evidence?.find((item) => item.opening_id === selOpening.id || item.component_id.endsWith(`/${selOpening.id}`))
    : undefined
  const jumpToOpening = (openingId: string | null): void => {
    if (!openingId) return
    const opening = doc.openings.find((o) => o.id === openingId)
    if (!opening) return
    setSel({ kind: 'opening', id: opening.id })
    setTab('props')
    const wall = doc.walls.find((w) => w.id === opening.wall)
    if (wall) focusPoint(pointAtWallOffset(wall, opening.offset + opening.width / 2))
  }
  return (
          <div className="flex-1 min-h-0 overflow-auto p-3 text-xs text-secondary-ink space-y-3">
            {tab === 'props' && (
              <>
                {!sel && (
                  <div className="space-y-3">
                    <div className="rounded-lg border border-line p-2.5 space-y-2 bg-surface-muted/60">
                      <div className="font-semibold text-ink">本层竖向与场地基准</div>
                      <NumRow
                        label="本层层高"
                        value={doc.storey?.height ?? 2800}
                        onChange={(v) =>
                          updateDoc((d) => {
                            d.storey = { ...(d.storey ?? {}), height: Math.max(1800, v) }
                          })
                        }
                      />
                      {doc.site && (
                        <NumRow
                          label="室外地坪标高"
                          value={doc.site.ground_elevation ?? 0}
                          onChange={(v) =>
                            updateDoc((d) => {
                              d.site = { ...(d.site ?? {}), ground_elevation: Math.min(0, v) }
                            })
                          }
                        />
                      )}
                    </div>
                    {evidence && evidence.length > 0 && <FloorEvidenceList components={evidence} onSelect={jumpToOpening} />}
                    <div className="text-subtle-ink leading-relaxed space-y-1.5">
                      <div>点选墙、门窗、柱、房间、楼梯、栏杆或室外构件修改精细属性。</div>
                      <div>· 拖墙身平移，拖端点改长度；画墙会自动横平竖直、吸到端点和墙线</div>
                      <div>· 窗户支持切换「常规分格 / 飘窗 / 百叶 / 幕墙」；栏杆支持「立杆 / 实心栏板 / 玻璃 / 百叶」</div>
                      <div>· 复式或中庭上空把房间类型设为「挑空 / 上空」，自动挖空楼板并补护栏</div>
                      <div>· 删除：Delete；撤销：Ctrl+Z</div>
                    </div>
                  </div>
                )}
                {selWall && (
                  <PropBlock title={`墙 ${selWall.id}`} onDelete={removeSelected}>
                    <NumRow label="墙厚" value={selWall.thickness} onChange={(v) => updateDoc((d) => mutWall(d, selWall.id, (w) => { w.thickness = Math.max(30, v) }))} />
                    <NumRow label="起点 x" value={selWall.start[0]} onChange={(v) => doc && commit(moveWallEnd(doc, selWall.id, 'start', [v, selWall.start[1]]))} />
                    <NumRow label="起点 y" value={selWall.start[1]} onChange={(v) => doc && commit(moveWallEnd(doc, selWall.id, 'start', [selWall.start[0], v]))} />
                    <NumRow label="终点 x" value={selWall.end[0]} onChange={(v) => doc && commit(moveWallEnd(doc, selWall.id, 'end', [v, selWall.end[1]]))} />
                    <NumRow label="终点 y" value={selWall.end[1]} onChange={(v) => doc && commit(moveWallEnd(doc, selWall.id, 'end', [selWall.end[0], v]))} />
                    <div className="text-subtle-ink">长 {Math.round(wallLength(selWall))} mm，门窗 {doc.openings.filter((o) => o.wall === selWall.id).length} 个</div>
                    {selWall.curve && (
                      <div className="text-[10px] text-violet-600 leading-relaxed">
                        弧形墙：半径 {Math.round(selWall.curve.radius)} mm，圆心 ({Math.round(selWall.curve.center[0])},{' '}
                        {Math.round(selWall.curve.center[1])})。拖动端点会转为直线墙。
                      </div>
                    )}
                  </PropBlock>
                )}
                {selOpening && (
                  <PropBlock title={`${OPENING_LABELS[selOpening.type]} ${selOpening.id}${selOpening.code ? `（${selOpening.code}）` : ''}`} onDelete={removeSelected}>
                    <div className="flex gap-1">
                      {(['door', 'window', 'passage'] as const).map((t) => (
                        <button
                          key={t}
                          type="button"
                          onClick={() =>
                            updateDoc((d) => {
                              d.openings = d.openings.map((o) => (o.id === selOpening.id ? setOpeningType(o, t) : o))
                            })
                          }
                          className={clsx('flex-1 py-1 rounded cursor-pointer', selOpening.type === t ? 'bg-shade-strong text-white' : 'bg-surface-hover text-secondary-ink')}
                        >
                          {OPENING_LABELS[t]}
                        </button>
                      ))}
                    </div>
                    <NumRow label="宽" value={selOpening.width} onChange={(v) => updateDoc((d) => mutOpening(d, selOpening.id, (o) => { o.width = Math.max(100, v) }))} />
                    <NumRow label="高" value={selOpening.height} onChange={(v) => updateDoc((d) => mutOpening(d, selOpening.id, (o) => { o.height = Math.max(100, v) }))} />
                    {selOpening.type === 'window' && (
                      <>
                        <NumRow label="窗台" value={selOpening.sill} onChange={(v) => updateDoc((d) => mutOpening(d, selOpening.id, (o) => { o.sill = Math.max(0, v) }))} />
                        <label className="flex items-center justify-between">
                          <span>窗式</span>
                          <select
                            value={selOpening.window_style ?? 'casement'}
                            onChange={(e) =>
                              updateDoc((d) =>
                                mutOpening(d, selOpening.id, (o) => {
                                  const val = e.target.value
                                  o.window_style = val === 'casement' ? undefined : val
                                  if (val === 'bay' && !o.bay_depth) o.bay_depth = 600
                                  if (val === 'curtain') o.sill = 0
                                })
                              )
                            }
                            className="px-1.5 py-0.5 rounded border border-line-strong"
                          >
                            <option value="casement">常规分格窗</option>
                            <option value="bay">飘窗 / 凸窗</option>
                            <option value="louver">百叶窗</option>
                            <option value="curtain">玻璃幕墙</option>
                          </select>
                        </label>
                        {selOpening.window_style === 'bay' && (
                          <NumRow
                            label="外挑深度"
                            value={selOpening.bay_depth ?? 600}
                            onChange={(v) => updateDoc((d) => mutOpening(d, selOpening.id, (o) => { o.bay_depth = Math.max(200, v) }))}
                          />
                        )}
                      </>
                    )}
                    <NumRow label="距墙起点" value={selOpening.offset} onChange={(v) => updateDoc((d) => mutOpening(d, selOpening.id, (o) => { o.offset = Math.max(0, v) }))} />
                    {selOpening.type === 'door' && (
                      <label className="flex items-center justify-between">
                        <span>开启方式</span>
                        <select value={selOpening.style ?? 'swing'} onChange={(e) => updateDoc((d) => mutOpening(d, selOpening.id, (o) => { o.style = e.target.value }))} className="px-1.5 py-0.5 rounded border border-line-strong">
                          <option value="swing">平开门（带门套）</option>
                          <option value="sliding">双轨推拉玻璃门</option>
                          <option value="roller">卷帘门</option>
                        </select>
                      </label>
                    )}
                    <div className="text-subtle-ink">在墙 {selOpening.wall} 上</div>
                    {selEvidence && <OpeningEvidenceCard component={selEvidence} />}
                  </PropBlock>
                )}
                {selColumn && (
                  <PropBlock title={`柱 ${selColumn.id}`} onDelete={removeSelected}>
                    <NumRow label="中心 x" value={selColumn.center[0]} onChange={(v) => updateDoc((d) => mutColumn(d, selColumn.id, (c) => { c.center = [v, c.center[1]] }))} />
                    <NumRow label="中心 y" value={selColumn.center[1]} onChange={(v) => updateDoc((d) => mutColumn(d, selColumn.id, (c) => { c.center = [c.center[0], v] }))} />
                    <NumRow label="截面宽" value={selColumn.width} onChange={(v) => updateDoc((d) => mutColumn(d, selColumn.id, (c) => { c.width = Math.max(100, v) }))} />
                    <NumRow label="截面深" value={selColumn.depth} onChange={(v) => updateDoc((d) => mutColumn(d, selColumn.id, (c) => { c.depth = Math.max(100, v) }))} />
                  </PropBlock>
                )}
                {selRoom && (
                  <PropBlock title={`房间 ${selRoom.id}`} onDelete={removeSelected}>
                    <TextRow label="名称" value={selRoom.name} onChange={(v) => updateDoc((d) => mutRoom(d, selRoom.id, (r) => { r.name = v }))} />
                    <label className="flex items-center justify-between">
                      <span>类型</span>
                      <select value={selRoom.type ?? 'room'} onChange={(e) => updateDoc((d) => mutRoom(d, selRoom.id, (r) => { r.type = e.target.value }))} className="px-1.5 py-0.5 rounded border border-line-strong">
                        <option value="room">普通房间</option>
                        <option value="stair">楼梯间 / 电梯井（通高洞口）</option>
                        <option value="void">挑空 / 上空（挖空楼板+护栏）</option>
                      </select>
                    </label>
                    <div className="text-subtle-ink">
                      {selRoom.polygon.length >= 3 ? `面积 ${selRoom.area_m2 ?? '—'}㎡，置信度 ${selRoom.confidence ?? '—'}` : '新房间：确认后从房间名所在位置按墙生成轮廓'}
                    </div>
                    {selRoom.manual_polygon ? (
                      <button type="button" onClick={() => updateDoc((d) => mutRoom(d, selRoom.id, (r) => { r.manual_polygon = false }))} className="w-full py-1 rounded bg-surface-hover hover:bg-line cursor-pointer">
                        轮廓改回「按墙自动计算」
                      </button>
                    ) : (
                      <div className="text-subtle-ink">拖轮廓顶点可改成手画轮廓（之后不再按墙重算）</div>
                    )}
                  </PropBlock>
                )}
                {selStair && (
                  <PropBlock title={`楼梯 ${selStair.id}`} onDelete={removeSelected}>
                    <div className="flex gap-1">
                      {(['double', 'straight'] as const).map((t) => (
                        <button
                          key={t}
                          type="button"
                          onClick={() => updateDoc((d) => mutStair(d, selStair.id, (s) => { s.type = t }))}
                          className={clsx('flex-1 py-1 rounded cursor-pointer', selStair.type === t ? 'bg-shade-strong text-white' : 'bg-surface-hover text-secondary-ink')}
                        >
                          {t === 'double' ? '双跑' : '直跑'}
                        </button>
                      ))}
                    </div>
                    <button type="button" onClick={() => updateDoc((d) => mutStair(d, selStair.id, (s) => { s.direction = s.direction > 0 ? -1 : 1 }))} className="w-full py-1 rounded bg-surface-hover hover:bg-line cursor-pointer">
                      上楼方向反过来（中间平台换到另一头）
                    </button>
                    <div className="text-subtle-ink">{selStair.risers ? `${selStair.risers} 级，` : ''}踏步在确认后按层高重排</div>
                  </PropBlock>
                )}
                {selRailing && (
                  <PropBlock title={`栏杆 ${selRailing.id}`} onDelete={removeSelected}>
                    <label className="flex items-center justify-between">
                      <span>构造样式</span>
                      <select
                        value={selRailing.style ?? 'picket'}
                        onChange={(e) => updateDoc((d) => mutRailing(d, selRailing.id, (rl) => { rl.style = e.target.value; rl.manual = true }))}
                        className="px-1.5 py-0.5 rounded border border-line-strong"
                      >
                        <option value="picket">立杆栏杆（净距≤110）</option>
                        <option value="solid">实心栏板 + 压顶</option>
                        <option value="glass">夹胶玻璃护栏</option>
                        <option value="louver">空调百叶护栏</option>
                      </select>
                    </label>
                    <NumRow label="高" value={selRailing.height} onChange={(v) => updateDoc((d) => mutRailing(d, selRailing.id, (rl) => { rl.height = Math.max(300, v); rl.manual = true }))} />
                    {selRailing.style === 'solid' && (
                      <NumRow
                        label="栏板厚"
                        value={selRailing.thickness ?? 120}
                        onChange={(v) => updateDoc((d) => mutRailing(d, selRailing.id, (rl) => { rl.thickness = Math.max(60, v); rl.manual = true }))}
                      />
                    )}
                  </PropBlock>
                )}
                {selSiteStep && (
                  <PropBlock title={`室外台阶 ${selSiteStep.id}`} onDelete={removeSelected}>
                    <label className="flex items-center justify-between">
                      <span>形式</span>
                      <select
                        value={selSiteStep.kind ?? 'straight'}
                        onChange={(e) => updateDoc((d) => {
                          const st = d.site?.steps?.find((x) => x.id === selSiteStep.id)
                          if (st) { st.kind = e.target.value as 'straight' | 'wrap3'; st.manual = true }
                        })}
                        className="px-1.5 py-0.5 rounded border border-line-strong"
                      >
                        <option value="straight">单向直跑台阶</option>
                        <option value="wrap3">三面回字形台阶</option>
                      </select>
                    </label>
                    <NumRow
                      label="踏步级数"
                      value={selSiteStep.count}
                      onChange={(v) => updateDoc((d) => {
                        const st = d.site?.steps?.find((x) => x.id === selSiteStep.id)
                        if (st) { st.count = Math.max(1, v); st.manual = true }
                      })}
                    />
                    <NumRow
                      label="室外底标高"
                      value={selSiteStep.z_bottom}
                      onChange={(v) => updateDoc((d) => {
                        const st = d.site?.steps?.find((x) => x.id === selSiteStep.id)
                        if (st) { st.z_bottom = Math.min(-50, v); st.manual = true }
                      })}
                    />
                  </PropBlock>
                )}
                {selSiteRamp && (
                  <PropBlock title={`无障碍坡道 ${selSiteRamp.id}`} onDelete={removeSelected}>
                    <NumRow
                      label="坡道净宽"
                      value={selSiteRamp.width}
                      onChange={(v) => updateDoc((d) => {
                        const rm = d.site?.ramps?.find((x) => x.id === selSiteRamp.id)
                        if (rm) { rm.width = Math.max(900, v); rm.manual = true }
                      })}
                    />
                    <NumRow
                      label="坡底标高"
                      value={selSiteRamp.z_start}
                      onChange={(v) => updateDoc((d) => {
                        const rm = d.site?.ramps?.find((x) => x.id === selSiteRamp.id)
                        if (rm) { rm.z_start = Math.min(-50, v); rm.manual = true }
                      })}
                    />
                    <button
                      type="button"
                      onClick={() => updateDoc((d) => {
                        const rm = d.site?.ramps?.find((x) => x.id === selSiteRamp.id)
                        if (rm) { rm.points = [...rm.points].reverse(); rm.manual = true }
                      })}
                      className="w-full py-1 rounded bg-surface-hover hover:bg-line cursor-pointer"
                    >
                      反转上下坡方向
                    </button>
                  </PropBlock>
                )}
                {selSiteCanopy && (
                  <PropBlock title={`入口雨篷 ${selSiteCanopy.id}`} onDelete={removeSelected}>
                    <NumRow
                      label="底面标高"
                      value={selSiteCanopy.z}
                      onChange={(v) => updateDoc((d) => {
                        const cp = d.site?.canopies?.find((x) => x.id === selSiteCanopy.id)
                        if (cp) { cp.z = Math.max(2000, v); cp.manual = true }
                      })}
                    />
                    <NumRow
                      label="挑板厚度"
                      value={selSiteCanopy.thickness}
                      onChange={(v) => updateDoc((d) => {
                        const cp = d.site?.canopies?.find((x) => x.id === selSiteCanopy.id)
                        if (cp) { cp.thickness = Math.max(80, v); cp.manual = true }
                      })}
                    />
                  </PropBlock>
                )}
                {selSiteTrim && (
                  <PropBlock title={`${selSiteTrim.kind === 'fin' ? '遮阳翼墙' : '装饰壁柱'} ${selSiteTrim.id}`} onDelete={removeSelected}>
                    <label className="flex items-center justify-between">
                      <span>构件类型</span>
                      <select
                        value={selSiteTrim.kind}
                        onChange={(e) => updateDoc((d) => {
                          const tm = d.site?.trims?.find((x) => x.id === selSiteTrim.id)
                          if (tm) { tm.kind = e.target.value as 'pilaster' | 'fin'; tm.manual = true }
                        })}
                        className="px-1.5 py-0.5 rounded border border-line-strong"
                      >
                        <option value="pilaster">附墙装饰柱</option>
                        <option value="fin">竖向遮阳翼墙</option>
                      </select>
                    </label>
                    <NumRow
                      label="底标高"
                      value={selSiteTrim.z0}
                      onChange={(v) => updateDoc((d) => {
                        const tm = d.site?.trims?.find((x) => x.id === selSiteTrim.id)
                        if (tm) { tm.z0 = v; tm.manual = true }
                      })}
                    />
                    <NumRow
                      label="顶标高"
                      value={selSiteTrim.z1}
                      onChange={(v) => updateDoc((d) => {
                        const tm = d.site?.trims?.find((x) => x.id === selSiteTrim.id)
                        if (tm) { tm.z1 = Math.max(tm.z0 + 200, v); tm.manual = true }
                      })}
                    />
                  </PropBlock>
                )}
              </>
            )}

            {tab === 'site' && (
              <PlanSiteTab
                doc={doc}
                updateDoc={updateDoc}
                siteDraw={siteDraw}
                setSiteDraw={setSiteDraw}
                setTool={setTool}
                setRoofDraw={setRoofDraw}
                setWallStart={setWallStart}
                setToast={setToast}
                setSel={setSel}
                setTab={setTab}
              />
            )}

            {tab === 'roof' && (
              <div className="space-y-3">
                <div className="text-subtle-ink leading-relaxed">
                  檐口轮廓照着建筑外轮廓描（挑檐在这里再往外扩），屋脊画在屋面最高处。坡面、斜脊、天沟、山墙确认后按几何算出来。
                </div>
                <button
                  type="button"
                  onClick={handleAddRoof}
                  className="w-full inline-flex items-center justify-center gap-1.5 py-1.5 rounded-lg bg-shade-strong text-white cursor-pointer hover:bg-shade-raised"
                >
                  <Plus className="w-3.5 h-3.5" />
                  加屋顶
                </button>
                {(doc.roofs ?? []).length === 0 && (
                  <div className="text-subtle-ink">还没有屋顶。先把墙改对，再点「加屋顶」—— 会按建筑外轮廓起头，接着画屋脊就行。</div>
                )}
                {(doc.roofs ?? []).map((block) => {
                  const selected = sel?.kind === 'roof' && sel.id === block.id
                  const drawing = roofDraw?.id === block.id ? roofDraw.kind : null
                  return (
                    <div key={block.id} className={clsx('rounded-lg border p-2 space-y-1.5', selected ? 'border-cyan-400 bg-cyan-50/40' : 'border-line')}>
                      <div className="flex items-center justify-between gap-1">
                        <button
                          type="button"
                          onClick={() => {
                            setSel({ kind: 'roof', id: block.id })
                            setTab('roof')
                          }}
                          className="font-semibold text-ink truncate cursor-pointer"
                        >
                          {block.name ?? '屋面'}
                        </button>
                        <button
                          type="button"
                          title="删除这块屋顶"
                          onClick={() => {
                            commit(deleteSelection(doc, { kind: 'roof', id: block.id }))
                            if (sel?.kind === 'roof' && sel.id === block.id) setSel(null)
                            if (roofDraw?.id === block.id) setRoofDraw(null)
                          }}
                          className="p-0.5 rounded text-rose-600 hover:bg-rose-50 cursor-pointer"
                        >
                          <Trash2 className="w-3 h-3" />
                        </button>
                      </div>
                      <label className="flex items-center justify-between gap-2">
                        <span>形式</span>
                        <select
                          value={block.form}
                          onChange={(e) =>
                            updateDoc((d) =>
                              mutRoof(d, block.id, (b) => {
                                b.form = e.target.value as RoofForm
                              })
                            )
                          }
                          className="px-1.5 py-0.5 rounded border border-line-strong"
                        >
                          {ROOF_FORMS.map((f) => (
                            <option key={f.value} value={f.value}>
                              {f.label}
                            </option>
                          ))}
                        </select>
                      </label>
                      <NumRow
                        label="坡度 °"
                        value={block.pitch}
                        onChange={(v) =>
                          updateDoc((d) =>
                            mutRoof(d, block.id, (b) => {
                              b.pitch = Math.min(80, Math.max(3, v))
                            })
                          )
                        }
                      />
                      <NumRow
                        label="挑檐"
                        value={block.overhang}
                        onChange={(v) =>
                          updateDoc((d) =>
                            mutRoof(d, block.id, (b) => {
                              b.overhang = Math.max(0, v)
                            })
                          )
                        }
                      />
                      <div className="flex gap-1">
                        <button
                          type="button"
                          onClick={() => startRoofDraw(block.id, 'outline')}
                          className={clsx('flex-1 py-1 rounded cursor-pointer', drawing === 'outline' ? 'bg-cyan-600 text-white' : 'bg-surface-hover hover:bg-line')}
                        >
                          {block.outline.length >= 3 ? '重画轮廓' : '画轮廓'}
                        </button>
                        <button
                          type="button"
                          disabled={block.outline.length < 3}
                          onClick={() => startRoofDraw(block.id, 'ridge')}
                          className={clsx('flex-1 py-1 rounded disabled:opacity-40 cursor-pointer', drawing === 'ridge' ? 'bg-rose-600 text-white' : 'bg-surface-hover hover:bg-line')}
                        >
                          {block.ridge ? '重画屋脊' : '画屋脊'}
                        </button>
                      </div>
                      <div className="flex gap-1">
                        <button
                          type="button"
                          disabled={!doc.roof?.outline || doc.roof.outline.length < 3}
                          onClick={() => useBuildingOutline(block.id)}
                          className="flex-1 py-1 rounded bg-surface-hover hover:bg-line disabled:opacity-40 cursor-pointer"
                        >
                          用建筑外轮廓
                        </button>
                        {block.ridge && (
                          <button
                            type="button"
                            onClick={() => commit(setRoofRidge(doc, block.id, null))}
                            className="flex-1 py-1 rounded bg-surface-hover hover:bg-line cursor-pointer"
                          >
                            清除屋脊
                          </button>
                        )}
                      </div>
                      <div className="text-subtle-ink">
                        轮廓 {block.outline.length} 点
                        {block.outline.length >= 3 ? ` · 投影 ${(polygonArea(block.outline) / 1e6).toFixed(1)}㎡` : ''} · 屋脊 {block.ridge ? '已画' : '未画'}
                        {block.area_m2 ? ` · 坡面 ${block.area_m2}㎡` : ''}
                      </div>
                      {drawing && (
                        <div className="text-cyan-700">{drawing === 'ridge' ? '正在画屋脊：点两端' : '正在画檐口：点回第一个点闭合，Esc 取消'}</div>
                      )}
                      {block.form === 'gable' && !block.ridge && <div className="text-amber-600">双坡要画屋脊；没屋脊时按四坡算。</div>}
                      {block.form === 'shed' && !block.ridge && <div className="text-amber-600">单坡按最长那条边起坡；画屋脊可以指定哪边低。</div>}
                    </div>
                  )
                })}
              </div>
            )}

            {tab === 'issues' && (
              <div className="space-y-2">
                {prep.note && <div className="text-subtle-ink">{prep.note}</div>}
                <div className="flex items-center justify-between gap-1.5 pb-1 border-b border-line">
                  <span className="text-[11px] text-muted-ink font-medium">
                    待核 {issueOpen.length} 项
                    {issueHandled.length > 0 && <span className="text-subtle-ink"> · 已处理 {issueHandled.length}</span>}
                    {issueOpen.length > 0 && activeIssueIdx >= 0 && ` · 第 ${activeIssueIdx + 1}/${issueOpen.length} 条`}
                  </span>
                  {issueOpen.length > 0 && (
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => jumpToIssue(activeIssueIdx <= 0 ? issueOpen.length - 1 : activeIssueIdx - 1)}
                        className="px-2 py-0.5 rounded border border-line text-[11px] hover:bg-surface-hover cursor-pointer"
                      >
                        上一条
                      </button>
                      <button
                        type="button"
                        onClick={() => jumpToIssue(activeIssueIdx + 1)}
                        className="px-2 py-0.5 rounded bg-shade-strong text-white text-[11px] hover:bg-shade-raised cursor-pointer"
                      >
                        下一条
                      </button>
                    </div>
                  )}
                </div>
                {issueOpen.length === 0 && (
                  <div className="text-subtle-ink">
                    {issueHandled.length > 0 ? `没有待核项，${issueHandled.length} 项已处理 / 已忽略。` : '没有待核项，本层几何非常干净。'}
                  </div>
                )}
                {issueOpen.map((i, k) => (
                  <div key={i.id} className="space-y-1">
                    <button
                      type="button"
                      onClick={() => {
                        setActiveIssueIdx(k)
                        if (i.point) focusPoint(i.point)
                        if (i.target) {
                          setSel(i.target)
                        }
                      }}
                      onDoubleClick={() => {
                        if (i.target) {
                          setSel(i.target)
                          setTab('props')
                        }
                      }}
                      className={clsx(
                        'w-full text-left rounded-lg border px-2.5 py-2 leading-relaxed cursor-pointer transition-colors',
                        activeIssueIdx === k
                          ? 'border-brand bg-brand-soft'
                          : i.level === 'warn'
                            ? 'border-rose-200 hover:bg-rose-50/40'
                            : 'border-amber-200 hover:bg-amber-50/40'
                      )}
                    >
                      <span className={clsx('font-semibold mr-1', i.level === 'warn' ? 'text-rose-600' : 'text-amber-600')}>{k + 1}.</span>
                      {i.text}
                      {i.target && (
                        <span
                          onClick={(e) => {
                            e.stopPropagation()
                            setSel(i.target!)
                            setTab('props')
                          }}
                          className="ml-1.5 text-[10px] text-brand underline"
                        >
                          去属性修改
                        </span>
                      )}
                    </button>
                    <div className="flex items-center justify-end gap-1.5">
                      <button
                        type="button"
                        onClick={() => {
                          setIgnoringId(null)
                          markIssue(i, 'fixed')
                        }}
                        className="px-2 py-0.5 rounded border border-line text-[11px] text-emerald-700 hover:bg-emerald-50 cursor-pointer"
                      >
                        标记已处理
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setIgnoreReason('')
                          setIgnoringId((cur) => (cur === i.id ? null : i.id))
                        }}
                        className="px-2 py-0.5 rounded border border-line text-[11px] text-amber-700 hover:bg-amber-50 cursor-pointer"
                      >
                        忽略…
                      </button>
                    </div>
                    {ignoringId === i.id && (
                      <div className="flex items-center gap-1">
                        <input
                          value={ignoreReason}
                          onChange={(e) => setIgnoreReason(e.target.value)}
                          placeholder="忽略原因（可留空）"
                          className="flex-1 min-w-0 rounded border border-line bg-surface px-1.5 py-0.5 text-[11px]"
                        />
                        <button
                          type="button"
                          onClick={() => {
                            markIssue(i, 'ignored', ignoreReason)
                            setIgnoringId(null)
                            setIgnoreReason('')
                          }}
                          className="px-2 py-0.5 rounded bg-shade-strong text-white text-[11px] cursor-pointer"
                        >
                          确定
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setIgnoringId(null)
                            setIgnoreReason('')
                          }}
                          className="px-2 py-0.5 rounded border border-line text-[11px] cursor-pointer"
                        >
                          取消
                        </button>
                      </div>
                    )}
                  </div>
                ))}
                {issueHandled.length > 0 && (
                  <div className="space-y-1 pt-2 border-t border-line">
                    <div className="text-[11px] font-medium text-muted-ink">已处理 / 已忽略 {issueHandled.length} 项</div>
                    {issueHandled.map((i) => {
                      const meta = issueMeta[i.id]
                      const state = meta?.state ?? 'fixed'
                      return (
                        <div key={i.id} className="rounded-lg border border-line bg-surface-muted/60 px-2.5 py-1.5 space-y-1">
                          <div className="flex items-start gap-1.5">
                            <span
                              className={clsx(
                                'shrink-0 rounded px-1 py-0.5 text-[10px] font-semibold',
                                state === 'ignored' ? 'bg-amber-100 text-amber-700' : 'bg-emerald-100 text-emerald-700'
                              )}
                            >
                              {state === 'ignored' ? '已忽略' : state === 'modified' ? '已修改' : '已处理'}
                            </span>
                            <span className="flex-1 text-muted-ink leading-relaxed">{i.text}</span>
                          </div>
                          {meta?.reason && <div className="text-subtle-ink">原因：{meta.reason}</div>}
                          {state !== 'modified' && (
                            <button
                              type="button"
                              onClick={() => markIssue(i, null)}
                              className="text-[10px] text-brand underline cursor-pointer"
                            >
                              恢复待核
                            </button>
                          )}
                        </div>
                      )
                    })}
                  </div>
                )}
              </div>
            )}

            {tab === 'layers' && (
              <PlanLayersTab
                prep={prep}
                layerTemplates={layerTemplates}
                layerRoles={layerRoles}
                setLayerRoles={setLayerRoles}
                tplNameDraft={tplNameDraft}
                setTplNameDraft={setTplNameDraft}
                onSaveLayerTemplate={onSaveLayerTemplate}
                setToast={setToast}
                layerFilter={layerFilter}
                setLayerFilter={setLayerFilter}
                activeHighlightLayer={activeHighlightLayer}
                pinnedLayer={pinnedLayer}
                setHoveredLayer={setHoveredLayer}
                setPinnedLayer={setPinnedLayer}
                submitting={submitting}
                handleReextract={handleReextract}
              />
            )}
          </div>
  )
}
