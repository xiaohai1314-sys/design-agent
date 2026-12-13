import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import clsx from 'clsx'
import {
  AppWindow,
  Box,
  Check,
  DoorOpen,
  Home,
  Layers,
  ListChecks,
  Maximize,
  MousePointer2,
  PenLine,
  Plus,
  Redo2,
  RotateCcw,
  SlidersHorizontal,
  Trash2,
  Type,
  Undo2,
  X
} from 'lucide-react'
import { PropBlock, NumRow, TextRow, mutWall, mutOpening, mutColumn, mutRoom, mutStair, mutRailing, mutRoof } from './planReviewWidgets'
import { OPENING_LABELS, type Drag, type RoofDraw, type SideTab, type SiteDraw, type Tool, type View } from './planReviewShared'
import { PlanSidePanel } from './PlanSidePanel'
import { PlanCanvas } from './PlanCanvas'
import {
  LAYER_ROLES,
  ROOF_FORMS,
  type OpeningType,
  type PlanDoc,
  type POpening,
  type PRoof,
  type Pt,
  type ReviewIssue,
  type ReviewIssueMark,
  type ReviewIssueState,
  type ReviewPrep,
  type RoofForm,
  type Selection,
  addColumn,
  addOpening,
  addRoofBlock,
  addRoom,
  addWall,
  clearRoofDerived,
  clone,
  countChanges,
  deleteSelection,
  dist,
  exists,
  isOrtho,
  mostCommon,
  moveRoofRidgeEnd,
  moveRoofVertex,
  moveWallEnd,
  polygonArea,
  polygonCentroid,
  projectOnWall,
  roomLabelPoint,
  reviewIssueKey,
  reviewIssueMarksFromPlan,
  reviewIssueStatus,
  roundPt,
  setOpeningType,
  setRoofOutline,
  setRoofRidge,
  snapPoint,
  sub,
  tempId,
  translateSiteItem,
  translateWall,
  wallLength,
  wallPolyline
} from './planReviewModel'

import type { CalibrationLayerTemplate } from '@shared/ipc'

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
}




const TOOLS: Array<{ id: Tool; label: string; key: string; icon: React.ComponentType<{ className?: string }> }> = [
  { id: 'select', label: '选择 / 拖动', key: 'V', icon: MousePointer2 },
  { id: 'wall', label: '画墙', key: 'W', icon: PenLine },
  { id: 'door', label: '加门', key: 'D', icon: DoorOpen },
  { id: 'window', label: '加窗', key: 'N', icon: AppWindow },
  { id: 'column', label: '加柱', key: 'C', icon: Box },
  { id: 'room', label: '房间名', key: 'R', icon: Type }
]


const S = (p: Pt): Pt => [p[0], -p[1]]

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
  onSaveLayerTemplate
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

  // ---------------------------------------------------------------- 选中对象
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
  const beginDrag = (e: React.PointerEvent, drag: Drag): void => {
    dragRef.current = drag
    dragStartRef.current = { client: [e.clientX, e.clientY], moved: drag.kind === 'pan' }
    svgRef.current?.setPointerCapture(e.pointerId)
  }

  const onBackgroundDown = (e: React.PointerEvent<SVGSVGElement>): void => {
    if (!doc) return
    const p = toPlan(e.clientX, e.clientY)
    const tol = 10 * px
    // 室外场地绘制（对角两点画矩形台阶/雨篷/壁柱，折线画坡道）
    if (siteDraw && e.button === 0) {
      const anchor = siteDraw.points[siteDraw.points.length - 1]
      const snapped = snapPoint(p, doc, { anchor, ortho: siteDraw.kind === 'ramp', tol }).point
      if (siteDraw.kind === 'ramp') {
        if (siteDraw.points.length > 0 && dist(snapped, anchor) < 150) return
        setSiteDraw({ ...siteDraw, points: [...siteDraw.points, snapped] })
        return
      }
      if (siteDraw.points.length === 0) {
        setSiteDraw({ ...siteDraw, points: [snapped] })
        return
      }
      const p0 = siteDraw.points[0]
      if (Math.abs(snapped[0] - p0[0]) < 150 || Math.abs(snapped[1] - p0[1]) < 150) return
      const [x0, x1] = [Math.min(p0[0], snapped[0]), Math.max(p0[0], snapped[0])]
      const [y0, y1] = [Math.min(p0[1], snapped[1]), Math.max(p0[1], snapped[1])]
      const box: Pt[] = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]
      const gz = doc.site?.ground_elevation && doc.site.ground_elevation < -20 ? doc.site.ground_elevation : -450
      if (siteDraw.kind === 'step') {
        const id = tempId('ST')
        const dvec: [number, number] = Math.abs(snapped[1] - p0[1]) >= Math.abs(snapped[0] - p0[0]) ? [0, snapped[1] >= p0[1] ? 1 : -1] : [snapped[0] >= p0[0] ? 1 : -1, 0]
        updateDoc((d) => {
          d.site = d.site ?? {}
          d.site.steps = [...(d.site.steps ?? []), { id, kind: 'straight', box, direction: dvec, count: 3, z_top: -20, z_bottom: gz, manual: true }]
        })
        setSel({ kind: 'site-step', id })
      } else if (siteDraw.kind === 'canopy') {
        const id = tempId('CP')
        updateDoc((d) => {
          d.site = d.site ?? {}
          d.site.canopies = [...(d.site.canopies ?? []), { id, polygon: box, z: 2700, thickness: 150, fascia: 220, manual: true }]
        })
        setSel({ kind: 'site-canopy', id })
      } else {
        const id = tempId('TR')
        updateDoc((d) => {
          d.site = d.site ?? {}
          d.site.trims = [...(d.site.trims ?? []), { id, kind: 'pilaster', polygon: box, z0: gz, z1: doc.storey?.height ?? 2800, manual: true }]
        })
        setSel({ kind: 'site-trim', id })
      }
      setSiteDraw(null)
      setTab('props')
      return
    }
    // 屋顶绘制要排在平移前面：画屋顶时工具是「选择」，左键不然会被当成拖动画布
    if (roofDraw && e.button === 0) {
      // 屋顶绘制不强制横平竖直（坡屋顶常有斜翼），但吸墙端点和墙线，方便照着建筑外轮廓描
      const anchor = roofDraw.points[roofDraw.points.length - 1]
      const snapped = snapPoint(p, doc, { anchor, ortho: false, tol }).point
      if (roofDraw.kind === 'ridge') {
        if (roofDraw.points.length === 0) {
          setRoofDraw({ ...roofDraw, points: [snapped] })
          return
        }
        if (dist(snapped, roofDraw.points[0]) < 100) return
        commit(setRoofRidge(doc, roofDraw.id, [roofDraw.points[0], snapped]))
        setRoofDraw(null)
        setToast('屋脊画好了')
        return
      }
      if (roofDraw.points.length >= 3 && dist(snapped, roofDraw.points[0]) <= Math.max(tol * 2, 200)) {
        commit(setRoofOutline(doc, roofDraw.id, roofDraw.points))
        setRoofDraw(null)
        setToast(`檐口轮廓 ${roofDraw.points.length} 点`)
        return
      }
      if (roofDraw.points.length > 0 && dist(snapped, anchor) < 100) return
      setRoofDraw({ ...roofDraw, points: [...roofDraw.points, snapped] })
      return
    }
    if (e.button === 1 || e.button === 2 || (tool === 'select' && e.button === 0)) {
      if (tool === 'select' && e.button === 0) setSel(null)
      beginDrag(e, { kind: 'pan', startClient: [e.clientX, e.clientY], startView: view })
      return
    }
    if (e.button !== 0) return
    if (tool === 'wall') {
      const snapped = snapPoint(p, doc, { anchor: wallStart ?? undefined, ortho: true, tol }).point
      if (!wallStart) {
        setWallStart(snapped)
        return
      }
      if (dist(snapped, wallStart) < 100) return
      const res = addWall(doc, wallStart, snapped, newWallThickness)
      commit(res.doc)
      setSel({ kind: 'wall', id: res.id })
      setWallStart(snapped) // 连续画：上一段终点是下一段起点，Esc 结束
      return
    }
    if (tool === 'column') {
      const c = (doc.columns ?? [])[0]
      const snapped = snapPoint(p, doc, { tol }).point
      const res = addColumn(doc, snapped, c?.width ?? 600, c?.depth ?? 600)
      commit(res.doc)
      setSel({ kind: 'column', id: res.id })
      setTab('props')
      return
    }
    if (tool === 'room') {
      const res = addRoom(doc, roundPt(p), '新房间')
      commit(res.doc)
      setSel({ kind: 'room', id: res.id })
      setTab('props')
      setTool('select')
      return
    }
    if (tool === 'door' || tool === 'window') {
      setToast('点在墙上加门窗')
    }
  }

  const onMove = (e: React.PointerEvent<SVGSVGElement>): void => {
    if (!doc) return
    const p = toPlan(e.clientX, e.clientY)
    const tol = 10 * px
    const drag = dragRef.current
    if (!drag) {
      if (roofDraw) {
        const anchor = roofDraw.points[roofDraw.points.length - 1]
        const s = snapPoint(p, doc, { anchor, ortho: false, tol })
        setCursor(s.point)
        setSnapHint(s.hint)
      } else if (tool === 'wall') {
        const s = snapPoint(p, doc, { anchor: wallStart ?? undefined, ortho: true, tol })
        setCursor(s.point)
        setSnapHint(s.hint)
      } else {
        setCursor(p)
      }
      return
    }
    const start = dragStartRef.current
    if (start && !start.moved) {
      if (Math.hypot(e.clientX - start.client[0], e.clientY - start.client[1]) < 4) return
      start.moved = true
    }
    switch (drag.kind) {
      case 'pan': {
        const k = px
        setView({
          ...drag.startView,
          x: drag.startView.x - (e.clientX - drag.startClient[0]) * k,
          y: drag.startView.y - (e.clientY - drag.startClient[1]) * k
        })
        break
      }
      case 'wall-end': {
        const w = drag.base.walls.find((x) => x.id === drag.id)
        if (!w) break
        const anchor = drag.end === 'start' ? w.end : w.start
        const s = snapPoint(p, drag.base, { anchor, ortho: isOrtho(w), tol, excludeWall: w.id, excludeEnd: drag.end })
        setSnapHint(s.hint)
        if (dist(s.point, anchor) >= 100) setDoc(moveWallEnd(drag.base, drag.id, drag.end, s.point))
        break
      }
      case 'wall-move': {
        const delta = sub(p, drag.grab)
        setDoc(translateWall(drag.base, drag.id, [Math.round(delta[0] / 10) * 10, Math.round(delta[1] / 10) * 10]))
        break
      }
      case 'opening': {
        const o = drag.base.openings.find((x) => x.id === drag.id)
        const w = o && drag.base.walls.find((x) => x.id === o.wall)
        if (!o || !w) break
        const t = projectOnWall(p, w).t - drag.grabT
        const offset = Math.round(Math.min(Math.max(0, t), wallLength(w) - o.width) / 10) * 10
        const next = clone(drag.base)
        const target = next.openings.find((x) => x.id === drag.id)
        if (target) {
          target.offset = Math.max(0, offset)
          target.manual = true
        }
        setDoc(next)
        break
      }
      case 'column': {
        const next = clone(drag.base)
        const c = (next.columns ?? []).find((x) => x.id === drag.id)
        const orig = (drag.base.columns ?? []).find((x) => x.id === drag.id)
        if (c && orig) {
          const d = sub(p, drag.grab)
          c.center = [Math.round((orig.center[0] + d[0]) / 10) * 10, Math.round((orig.center[1] + d[1]) / 10) * 10]
          c.manual = true
        }
        setDoc(next)
        break
      }
      case 'room-seed': {
        const next = clone(drag.base)
        const r = next.rooms.find((x) => x.id === drag.id)
        if (r) {
          r.seed = roundPt(p)
          r.manual = true
        }
        setDoc(next)
        break
      }
      case 'room-vertex': {
        const next = clone(drag.base)
        const r = next.rooms.find((x) => x.id === drag.id)
        if (r) {
          const poly = r.polygon
          const prev = poly[(drag.index - 1 + poly.length) % poly.length]
          const nxt = poly[(drag.index + 1) % poly.length]
          // 顶点吸到相邻顶点的横 / 纵坐标，保持轮廓横平竖直
          let q: Pt = [Math.round(p[0] / 10) * 10, Math.round(p[1] / 10) * 10]
          for (const n of [prev, nxt]) {
            if (Math.abs(q[0] - n[0]) <= tol) q = [n[0], q[1]]
            if (Math.abs(q[1] - n[1]) <= tol) q = [q[0], n[1]]
          }
          poly[drag.index] = q
          r.manual_polygon = true
          r.manual = true
        }
        setDoc(next)
        break
      }
      case 'roof-vertex': {
        const s = snapPoint(p, drag.base, { tol })
        setSnapHint(s.hint)
        setDoc(moveRoofVertex(drag.base, drag.id, drag.index, s.point))
        break
      }
      case 'roof-ridge': {
        const s = snapPoint(p, drag.base, { tol })
        setSnapHint(s.hint)
        setDoc(moveRoofRidgeEnd(drag.base, drag.id, drag.end, s.point))
        break
      }
      case 'site-step':
      case 'site-ramp':
      case 'site-canopy':
      case 'site-trim': {
        setDoc(translateSiteItem(drag.base, drag.kind, drag.id, sub(p, drag.grab)))
        break
      }
    }
  }

  const onUp = (e: React.PointerEvent<SVGSVGElement>): void => {
    const drag = dragRef.current
    dragRef.current = null
    dragStartRef.current = null
    setSnapHint(undefined)
    try {
      svgRef.current?.releasePointerCapture(e.pointerId)
    } catch {
      // 指针没被捕获
    }
    if (!drag || drag.kind === 'pan' || !doc) return
    if (JSON.stringify(drag.base) !== JSON.stringify(doc)) commit(doc, drag.base)
  }

  const onWallDown = (e: React.PointerEvent, wallId: string): void => {
    if (!doc || e.button !== 0) return
    if (tool === 'wall' || roofDraw) return // 画墙 / 画屋顶时点在墙上也当作画图的点，交给背景处理
    e.stopPropagation()
    const p = toPlan(e.clientX, e.clientY)
    if (tool === 'door' || tool === 'window') {
      const w = doc.walls.find((x) => x.id === wallId)
      if (!w) return
      const res = addOpening(doc, wallId, projectOnWall(p, w).t, tool)
      if (res.error) {
        setToast(res.error)
        return
      }
      commit(res.doc)
      if (res.id) setSel({ kind: 'opening', id: res.id })
      setTab('props')
      return
    }
    if (tool !== 'select') return
    setSel({ kind: 'wall', id: wallId })
    setTab('props')
    beginDrag(e, { kind: 'wall-move', id: wallId, grab: p, base: doc })
  }

  const onPick = (e: React.PointerEvent, next: Selection, drag?: Drag): void => {
    if (!doc || e.button !== 0) return
    if (tool === 'wall' || roofDraw) return
    if (tool !== 'select') {
      if (next.kind === 'opening' && (tool === 'door' || tool === 'window')) setToast('这里已经有洞口了')
      return
    }
    e.stopPropagation()
    setSel(next)
    setTab('props')
    if (drag) beginDrag(e, drag)
  }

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
