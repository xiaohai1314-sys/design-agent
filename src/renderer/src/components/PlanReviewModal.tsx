import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { Drag, RoofDraw, SideTab, SiteDraw, Tool, View } from './planReviewShared'
import { TOOLS } from './planReviewTools'
import {
  addRoofBlock,
  clone,
  countChanges,
  deleteSelection,
  exists,
  mostCommon,
  reviewIssueMarksFromPlan,
  roundPt,
  setRoofOutline,
  tempId,
  type PlanDoc,
  type Pt,
  type ReviewIssueMark,
  type ReviewPrep,
  type Selection
} from './planReviewModel'
import type { CalibrationEvidenceComponent, CalibrationLayerTemplate } from '@shared/ipc'
import { PlanReviewView } from './PlanReviewView'
import { usePlanPointerHandlers } from './usePlanPointerHandlers'

interface PlanReviewModalProps {
  hint: string
  planPath: string
  prepPath: string
  onConfirm: (plan: Record<string, unknown>) => Promise<void>
  onReextract: (layers: Record<string, string[]>) => Promise<void>
  onCancel: () => Promise<void>
  /** 独立全屏工作台内嵌模式：不盖全屏蒙层，充满父容器 */
  embedded?: boolean
  initialTab?: SideTab
  confirmLabel?: string
  cancelLabel?: string
  /** 相邻楼层半透明 2D 叠图墙线（[x0,y0,x1,y1]） */
  overlayWallSegments?: Array<[number, number, number, number]>
  overlayLabel?: string
  layerTemplates?: CalibrationLayerTemplate[]
  onSaveLayerTemplate?: (name: string, roles: Record<string, string>) => Promise<void>
  /** 本层构件证据：选中门窗时在侧栏回查定位、取值与来源 */
  evidence?: CalibrationEvidenceComponent[]
}

export const PlanReviewModal: React.FC<PlanReviewModalProps> = ({
  hint,
  planPath,
  prepPath,
  onConfirm,
  onReextract,
  onCancel,
  embedded = false,
  initialTab,
  confirmLabel,
  cancelLabel,
  overlayWallSegments,
  overlayLabel,
  layerTemplates,
  onSaveLayerTemplate,
  evidence
}) => {
  const [base, setBase] = useState<PlanDoc | null>(null)
  const [doc, setDoc] = useState<PlanDoc | null>(null)
  const [prep, setPrep] = useState<ReviewPrep | null>(null)
  const [backdrop, setBackdrop] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [toast, setToast] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)

  const [tool, setTool] = useState<Tool>('select')
  const [tab, setTab] = useState<SideTab>(initialTab ?? 'props')
  const [sel, setSel] = useState<Selection | null>(null)
  const [view, setView] = useState<View>({ x: 0, y: -10000, w: 10000, h: 10000 })
  const [cursor, setCursor] = useState<Pt | null>(null)
  const [snapHint, setSnapHint] = useState<string | undefined>()
  const [wallStart, setWallStart] = useState<Pt | null>(null)
  const [newWallThickness, setNewWallThickness] = useState(200)
  const [roofDraw, setRoofDraw] = useState<RoofDraw | null>(null)
  const [siteDraw, setSiteDraw] = useState<SiteDraw | null>(null)
  const [backdropOpacity, setBackdropOpacity] = useState(0.55)
  const [show, setShow] = useState({ rooms: true, openings: true, columns: true, stairs: true, railings: true, site: true, axes: false, roof: false, roofs: true })
  const [showOverlay, setShowOverlay] = useState(true)
  const [layerRoles, setLayerRoles] = useState<Record<string, string>>({})
  const [hoveredLayer, setHoveredLayer] = useState<string | null>(null)
  const [pinnedLayer, setPinnedLayer] = useState<string | null>(null)
  const [activeIssueIdx, setActiveIssueIdx] = useState<number>(-1)
  /** 逐条处理状态（已处理 / 忽略 + 原因），按待核项 key 存，确认时写回 plan.json 的 review.issues */
  const [issueMarks, setIssueMarks] = useState<Record<string, ReviewIssueMark>>({})
  const [tplNameDraft, setTplNameDraft] = useState('')

  const historyRef = useRef<PlanDoc[]>([])
  const futureRef = useRef<PlanDoc[]>([])
  const [, setHistoryTick] = useState(0)
  const dragRef = useRef<Drag | null>(null)
  /** 按下时的屏幕位置：移动不到 4 像素不算拖动，免得点一下就把墙挪了几十毫米 */
  const dragStartRef = useRef<{ client: Pt; moved: boolean } | null>(null)
  const svgRef = useRef<SVGSVGElement | null>(null)
  const wrapRef = useRef<HTMLDivElement | null>(null)
  const [size, setSize] = useState({ w: 800, h: 600 })

  // ---------------------------------------------------------------- 读入
  useEffect(() => {
    let cancelled = false
    const load = async (): Promise<void> => {
      // 重提失败后运行时会带着失败原因重新弹审核框：解除上一轮的提交锁，
      // 否则按钮会一直停在「提交中」
      setSubmitting(false)
      setError(null)
      try {
        const [planRes, prepRes] = await Promise.all([
          window.designAgent.files.readPreview(planPath),
          window.designAgent.files.readPreview(prepPath)
        ])
        if (planRes.kind !== 'text' || !planRes.content) throw new Error('读不到 plan.json（文件太大或不是文本）')
        if (prepRes.kind !== 'text' || !prepRes.content) throw new Error('读不到审核准备文件')
        const plan = JSON.parse(planRes.content) as PlanDoc
        const prepData = JSON.parse(prepRes.content) as ReviewPrep
        if (!Array.isArray(plan.walls) || !Array.isArray(plan.openings) || !Array.isArray(plan.rooms)) {
          throw new Error('plan.json 缺少 walls / openings / rooms')
        }
        // 坡屋顶的块要有个稳定 id 才能在画布上选中、撤销；老文件里没有的补一个
        for (const block of plan.roofs ?? []) if (!block.id) block.id = tempId('RF')
        if (cancelled) return
        setBase(clone(plan))
        setDoc(plan)
        setPrep(prepData)
        setIssueMarks(reviewIssueMarksFromPlan(plan))
        setNewWallThickness(mostCommon(plan.walls.map((w) => w.thickness), 200))
        const roles: Record<string, string> = {}
        for (const layer of prepData.layers ?? []) roles[layer.name] = layer.role ?? ''
        // 重新识别失败会带着同一份图纸重新弹框：保留用户已改好的图层映射，
        // 只对新增图层使用自动识别结果（此前整份映射被重置，用户得从头再配一遍）
        setLayerRoles((prev) => {
          const next: Record<string, string> = {}
          for (const name of Object.keys(roles)) next[name] = prev[name] ?? roles[name]
          return next
        })
        const [x0, y0, x1, y1] = prepData.extent
        setView({ x: x0, y: -y1, w: x1 - x0, h: y1 - y0 })
        if (prepData.image) {
          const img = await window.designAgent.files.readPreview(prepData.image)
          if (!cancelled && img.kind === 'image' && img.content) setBackdrop(img.content)
        }
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err))
      }
    }
    void load()
    return () => {
      cancelled = true
    }
  }, [planPath, prepPath])

  useEffect(() => {
    const el = wrapRef.current
    if (!el) return
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }))
    ro.observe(el)
    setSize({ w: el.clientWidth, h: el.clientHeight })
    return () => ro.disconnect()
  }, [doc !== null])

  useEffect(() => {
    if (!toast) return
    const t = setTimeout(() => setToast(null), 2600)
    return () => clearTimeout(t)
  }, [toast])

  // 视口按容器比例「meet」后，一个屏幕像素对应多少毫米：控制柄、命中范围、字号都按它换算成固定的屏幕大小
  const px = useMemo(() => Math.max(view.w / Math.max(size.w, 1), view.h / Math.max(size.h, 1)), [view, size])

  // ---------------------------------------------------------------- 历史
  const commit = useCallback(
    (next: PlanDoc, prev?: PlanDoc) => {
      const before = prev ?? doc
      if (!before) return
      historyRef.current.push(before)
      if (historyRef.current.length > 200) historyRef.current.shift()
      futureRef.current = []
      setDoc(next)
      setHistoryTick((t) => t + 1)
    },
    [doc]
  )

  const undo = useCallback(() => {
    const prev = historyRef.current.pop()
    if (!prev || !doc) return
    futureRef.current.push(doc)
    setDoc(prev)
    setHistoryTick((t) => t + 1)
  }, [doc])

  const redo = useCallback(() => {
    const next = futureRef.current.pop()
    if (!next || !doc) return
    historyRef.current.push(doc)
    setDoc(next)
    setHistoryTick((t) => t + 1)
  }, [doc])

  useEffect(() => {
    if (doc && sel && !exists(doc, sel)) setSel(null)
  }, [doc, sel])

  // ---------------------------------------------------------------- 坐标
  const toPlan = useCallback((clientX: number, clientY: number): Pt => {
    const svg = svgRef.current
    if (!svg) return [0, 0]
    const ctm = svg.getScreenCTM()
    if (!ctm) return [0, 0]
    const pt = svg.createSVGPoint()
    pt.x = clientX
    pt.y = clientY
    const q = pt.matrixTransform(ctm.inverse())
    return [q.x, -q.y]
  }, [])

  const fitAll = useCallback(() => {
    if (!prep) return
    const [x0, y0, x1, y1] = prep.extent
    setView({ x: x0, y: -y1, w: x1 - x0, h: y1 - y0 })
  }, [prep])

  const focusPoint = useCallback(
    (p: Pt) => {
      const w = Math.min(view.w, 9000)
      const h = (w * view.h) / view.w
      setView({ x: p[0] - w / 2, y: -p[1] - h / 2, w, h })
    },
    [view]
  )

  useEffect(() => {
    const svg = svgRef.current
    if (!svg) return
    const onWheel = (e: WheelEvent): void => {
      e.preventDefault()
      const factor = e.deltaY > 0 ? 1.15 : 1 / 1.15
      const ctm = svg.getScreenCTM()
      if (!ctm) return
      const pt = svg.createSVGPoint()
      pt.x = e.clientX
      pt.y = e.clientY
      const q = pt.matrixTransform(ctm.inverse())
      setView((v) => ({ x: q.x - (q.x - v.x) * factor, y: q.y - (q.y - v.y) * factor, w: v.w * factor, h: v.h * factor }))
    }
    svg.addEventListener('wheel', onWheel, { passive: false })
    return () => svg.removeEventListener('wheel', onWheel)
  }, [doc !== null])


  const updateDoc = (mutate: (draft: PlanDoc) => void): void => {
    if (!doc) return
    const next = clone(doc)
    mutate(next)
    commit(next)
  }

  const removeSelected = useCallback(() => {
    if (!doc || !sel) return
    commit(deleteSelection(doc, sel))
    setSel(null)
  }, [doc, sel, commit])

  // ---------------------------------------------------------------- 键盘
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      const target = e.target as HTMLElement | null
      if (target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)) return
      const ctrl = e.ctrlKey || e.metaKey
      if (ctrl && e.key.toLowerCase() === 'z') {
        e.preventDefault()
        if (e.shiftKey) redo()
        else undo()
        return
      }
      if (ctrl && e.key.toLowerCase() === 'y') {
        e.preventDefault()
        redo()
        return
      }
      if (e.key === 'Escape') {
        if (roofDraw) setRoofDraw(null)
        else if (siteDraw) setSiteDraw(null)
        else if (wallStart) setWallStart(null)
        else if (tool !== 'select') setTool('select')
        else setSel(null)
        return
      }
      if (e.key === 'Enter' && siteDraw?.kind === 'ramp' && siteDraw.points.length >= 2 && doc) {
        e.preventDefault()
        const id = tempId('RP')
        const gz = doc.site?.ground_elevation && doc.site.ground_elevation < -20 ? doc.site.ground_elevation : -450
        updateDoc((d) => {
          d.site = d.site ?? {}
          d.site.ramps = [...(d.site.ramps ?? []), { id, points: siteDraw.points.map(roundPt), width: 1500, z_start: gz, z_end: -20, curb_height: 100, handrail: true, manual: true }]
        })
        setSiteDraw(null)
        setSel({ kind: 'site-ramp', id })
        setTab('props')
        setToast('坡道已添加，确认后自动生成斜坡与扶手')
        return
      }
      if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault()
        removeSelected()
        return
      }
      if (ctrl || e.altKey) return
      const hit = TOOLS.find((t) => t.key.toLowerCase() === e.key.toLowerCase())
      if (hit) {
        setTool(hit.id)
        setWallStart(null)
        setRoofDraw(null)
        setSiteDraw(null)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [undo, redo, removeSelected, wallStart, tool, roofDraw, siteDraw, doc])

  // ---------------------------------------------------------------- 指针
  const handlers = usePlanPointerHandlers({
    doc,
    setDoc,
    px,
    toPlan,
    siteDraw,
    setSiteDraw,
    roofDraw,
    setRoofDraw,
    tool,
    wallStart,
    setWallStart,
    newWallThickness,
    commit,
    updateDoc,
    setToast,
    setSel,
    setTab,
    setTool,
    view,
    setView,
    dragRef,
    dragStartRef,
    svgRef,
    setCursor,
    setSnapHint
  })

  // ---------------------------------------------------------------- 提交
  const changes = base && doc ? countChanges(base, doc) : 0

  const handleConfirm = async (): Promise<void> => {
    if (!doc) return
    setSubmitting(true)
    setError(null)
    try {
      // 逐条处理状态随 plan.json 交回合入：重新审核或下次打开时还能看出哪些已处理 / 已忽略
      const marks = Object.values(issueMarks).map((m) => ({
        key: m.key,
        status: m.status,
        ...(m.reason ? { reason: m.reason } : {})
      }))
      const prevReview = doc.review && typeof doc.review === 'object' ? (doc.review as Record<string, unknown>) : {}
      await onConfirm({ ...doc, review: { ...prevReview, issues: marks } } as Record<string, unknown>)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
      setSubmitting(false)
    }
  }

  const handleCancel = async (): Promise<void> => {
    if (changes > 0 && !window.confirm(`已经改了 ${changes} 处，取消会全部丢掉，确定吗？`)) return
    setSubmitting(true)
    await onCancel()
  }

  const handleReextract = async (): Promise<void> => {
    const layers: Record<string, string[]> = {}
    for (const [name, role] of Object.entries(layerRoles)) {
      if (!role) continue
      ;(layers[role] ??= []).push(name)
    }
    if (!layers.wall?.length) {
      setToast('至少要有一个墙图层')
      return
    }
    if (changes > 0 && !window.confirm(`重新识别会丢掉已经改的 ${changes} 处，确定吗？`)) return
    setSubmitting(true)
    setError(null)
    try {
      await onReextract(layers)
    } catch (err) {
      // 重提失败时复位按钮并保留当前图层映射，用户改完映射可以再试
      setError(err instanceof Error ? err.message : String(err))
      setSubmitting(false)
    }
  }

  // ---------------------------------------------------------------- 屋顶
  const handleAddRoof = (): void => {
    if (!doc) return
    const outline = (doc.roof?.outline ?? []).length >= 3 ? (doc.roof!.outline as Pt[]) : []
    const res = addRoofBlock(doc, outline)
    commit(res.doc)
    setSel({ kind: 'roof', id: res.id })
    setTab('roof')
    setTool('select')
    if (outline.length >= 3) {
      setToast('已按建筑外轮廓起头，接着画屋脊；不合适就重画轮廓')
    } else {
      setRoofDraw({ id: res.id, kind: 'outline', points: [] })
      setToast('点檐口轮廓，点回第一个点闭合')
    }
  }

  const useBuildingOutline = (id: string): void => {
    if (!doc) return
    const outline = doc.roof?.outline ?? []
    if (outline.length < 3) {
      setToast('还没有建筑外轮廓，直接画吧')
      return
    }
    commit(setRoofOutline(doc, id, outline))
    setToast('轮廓已换成建筑外轮廓')
  }

  const startRoofDraw = (id: string, kind: 'outline' | 'ridge'): void => {
    setTool('select')
    setWallStart(null)
    setSel({ kind: 'roof', id })
    setRoofDraw({ id, kind, points: [] })
  }


  // ---------------------------------------------------------------- 渲染
  if (error && !doc) {
    if (embedded) {
      return (
        <div className="w-full h-full flex items-center justify-center bg-surface-muted p-6">
          <div className="rounded-xl bg-surface border border-line p-5 max-w-md w-full shadow-xs">
            <div className="text-sm font-semibold text-ink">平面审核视图加载失败</div>
            <div className="mt-2 text-xs text-rose-600 break-all">{error}</div>
          </div>
        </div>
      )
    }
    return (
      <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
        <div className="rounded-modal bg-surface p-6 max-w-md w-full shadow-modal">
          <div className="text-sm font-semibold text-ink">平面审核框打不开</div>
          <div className="mt-2 text-xs text-rose-600 break-all">{error}</div>
          <div className="mt-4 flex justify-end">
            <button type="button" onClick={() => void onCancel()} className="px-3 py-1.5 rounded-lg bg-shade-strong text-white text-xs cursor-pointer">
              跳过审核
            </button>
          </div>
        </div>
      </div>
    )
  }
  if (!doc || !prep) {
    if (embedded) {
      return <div className="w-full h-full flex items-center justify-center bg-surface-muted text-xs text-subtle-ink">正在载入平面与底图…</div>
    }
    return (
      <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60">
        <div className="rounded-xl bg-surface px-5 py-3 text-xs text-muted-ink shadow-xl">正在载入识别结果…</div>
      </div>
    )
  }

  return (
    <PlanReviewView
      hint={hint}
      embedded={embedded}
      submitting={submitting}
      error={error}
      confirmLabel={confirmLabel}
      cancelLabel={cancelLabel}
      overlayWallSegments={overlayWallSegments}
      overlayLabel={overlayLabel}
      layerTemplates={layerTemplates}
      onSaveLayerTemplate={onSaveLayerTemplate}
      evidence={evidence}
      base={base}
      doc={doc}
      prep={prep}
      issueMarks={issueMarks}
      setIssueMarks={setIssueMarks}
      handleCancel={handleCancel}
      handleConfirm={handleConfirm}
      tool={tool}
      setTool={setTool}
      setWallStart={setWallStart}
      newWallThickness={newWallThickness}
      setNewWallThickness={setNewWallThickness}
      historyRef={historyRef}
      undo={undo}
      futureRef={futureRef}
      redo={redo}
      sel={sel}
      setSel={setSel}
      removeSelected={removeSelected}
      fitAll={fitAll}
      backdrop={backdrop}
      backdropOpacity={backdropOpacity}
      setBackdropOpacity={setBackdropOpacity}
      show={show}
      setShow={setShow}
      showOverlay={showOverlay}
      setShowOverlay={setShowOverlay}
      wrapRef={wrapRef}
      tab={tab}
      setTab={setTab}
      view={view}
      px={px}
      roofDraw={roofDraw}
      siteDraw={siteDraw}
      wallStart={wallStart}
      cursor={cursor}
      snapHint={snapHint}
      toast={toast}
      svgRef={svgRef}
      handlers={handlers}
      toPlan={toPlan}
      setCursor={setCursor}
      activeIssueIdx={activeIssueIdx}
      setActiveIssueIdx={setActiveIssueIdx}
      changes={changes}
      layerRoles={layerRoles}
      setLayerRoles={setLayerRoles}
      tplNameDraft={tplNameDraft}
      setTplNameDraft={setTplNameDraft}
      hoveredLayer={hoveredLayer}
      setHoveredLayer={setHoveredLayer}
      pinnedLayer={pinnedLayer}
      setPinnedLayer={setPinnedLayer}
      updateDoc={updateDoc}
      commit={commit}
      focusPoint={focusPoint}
      handleReextract={handleReextract}
      handleAddRoof={handleAddRoof}
      useBuildingOutline={useBuildingOutline}
      startRoofDraw={startRoofDraw}
      setToast={setToast}
      setRoofDraw={setRoofDraw}
      setSiteDraw={setSiteDraw}
    />
  )
}
