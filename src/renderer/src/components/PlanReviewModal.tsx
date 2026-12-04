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
import { PlanSidePanel } from './PlanSidePanel'
import {
  LAYER_ROLES,
  ROOF_FORMS,
  type OpeningType,
  type PlanDoc,
  type POpening,
  type PRoof,
  type Pt,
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
  openingEnds,
  polygonArea,
  polygonCentroid,
  projectOnWall,
  roomLabelPoint,
  roundPt,
  setOpeningType,
  setRoofOutline,
  setRoofRidge,
  snapPoint,
  sub,
  tempId,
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

type Tool = 'select' | 'wall' | 'door' | 'window' | 'column' | 'room'
export type SideTab = 'props' | 'roof' | 'site' | 'issues' | 'layers'
interface View {
  x: number
  y: number
  w: number
  h: number
}

/** 正在画的屋顶：轮廓是一串点（点回第一个点闭合），屋脊是两点 */
export interface RoofDraw {
  id: string
  kind: 'outline' | 'ridge'
  points: Pt[]
}

/** 正在画的室外场地构件：台阶/雨篷/壁柱点对角两点成矩形，坡道点折线（回车或点完成结束） */
export interface SiteDraw {
  kind: 'step' | 'ramp' | 'canopy' | 'pilaster'
  points: Pt[]
}

export const OPENING_LABELS: Record<OpeningType, string> = { door: '门', window: '窗', passage: '过道' }

/** 拖动中的操作：开始时记下底稿，拖动时每帧从底稿重算，松手才进历史 */
type Drag =
  | { kind: 'pan'; startClient: Pt; startView: View }
  | { kind: 'wall-end'; id: string; end: 'start' | 'end'; base: PlanDoc }
  | { kind: 'wall-move'; id: string; grab: Pt; base: PlanDoc }
  | { kind: 'opening'; id: string; grabT: number; base: PlanDoc }
  | { kind: 'column'; id: string; grab: Pt; base: PlanDoc }
  | { kind: 'room-seed'; id: string; base: PlanDoc }
  | { kind: 'room-vertex'; id: string; index: number; base: PlanDoc }
  | { kind: 'roof-vertex'; id: string; index: number; base: PlanDoc }
  | { kind: 'roof-ridge'; id: string; end: 0 | 1; base: PlanDoc }

const TOOLS: Array<{ id: Tool; label: string; key: string; icon: React.ComponentType<{ className?: string }> }> = [
  { id: 'select', label: '选择 / 拖动', key: 'V', icon: MousePointer2 },
  { id: 'wall', label: '画墙', key: 'W', icon: PenLine },
  { id: 'door', label: '加门', key: 'D', icon: DoorOpen },
  { id: 'window', label: '加窗', key: 'N', icon: AppWindow },
  { id: 'column', label: '加柱', key: 'C', icon: Box },
  { id: 'room', label: '房间名', key: 'R', icon: Type }
]

const OPENING_COLORS: Record<OpeningType, string> = { door: '#ea580c', window: '#2563eb', passage: '#dc2626' }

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
        setNewWallThickness(mostCommon(plan.walls.map((w) => w.thickness), 200))
        const roles: Record<string, string> = {}
        for (const layer of prepData.layers ?? []) roles[layer.name] = layer.role ?? ''
        setLayerRoles(roles)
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
    try {
      await onConfirm(doc as unknown as Record<string, unknown>)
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
    await onReextract(layers)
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
  const issueOpen = prep.issues.filter((i) => !i.target || exists(doc, i.target))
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
            <button type="button" onClick={() => void handleCancel()} className="p-1.5 rounded-lg text-subtle-ink hover:text-secondary-ink hover:bg-line/60 cursor-pointer">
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
            <svg
              ref={svgRef}
              className={clsx('absolute inset-0 w-full h-full select-none', tool === 'select' && !roofDraw ? 'cursor-grab' : 'cursor-crosshair')}
              viewBox={`${view.x} ${view.y} ${view.w} ${view.h}`}
              preserveAspectRatio="xMidYMid meet"
              onPointerDown={onBackgroundDown}
              onPointerMove={onMove}
              onPointerUp={onUp}
              onPointerLeave={() => setCursor(null)}
              onContextMenu={(e) => e.preventDefault()}
            >
              <rect x={ex0} y={-ey1} width={ex1 - ex0} height={ey1 - ey0} fill="#ffffff" />
              {backdrop && (
                <image href={backdrop} x={ex0} y={-ey1} width={ex1 - ex0} height={ey1 - ey0} preserveAspectRatio="none" opacity={backdropOpacity} style={{ pointerEvents: 'none' }} />
              )}

              {/* 2D 相邻楼层半透明叠图（用于核对层间轴网/外墙是否错位） */}
              {overlayWallPath && (
                <path
                  d={overlayWallPath}
                  fill="none"
                  stroke="#f97316"
                  strokeWidth={2.2 * px}
                  strokeOpacity={0.55}
                  strokeDasharray={`${8 * px} ${5 * px}`}
                  style={{ pointerEvents: 'none' }}
                />
              )}

              {/* 单层轻量矢量悬停高亮（60fps 单 Path 叠加在 PNG 底图上） */}
              {highlightLayerPath && (
                <g style={{ pointerEvents: 'none' }}>
                  <path d={highlightLayerPath} fill="none" stroke="rgba(239,68,68,0.28)" strokeWidth={6 * px} strokeLinecap="round" />
                  <path d={highlightLayerPath} fill="none" stroke="#ef4444" strokeWidth={2.2 * px} strokeLinecap="round" />
                </g>
              )}

              {/* 当前定位的待核异常项醒目瞄准圈 */}
              {activeIssue?.point && (
                <g style={{ pointerEvents: 'none' }}>
                  <circle cx={S(activeIssue.point)[0]} cy={S(activeIssue.point)[1]} r={26 * px} fill="rgba(239,68,68,0.12)" stroke="#dc2626" strokeWidth={2.2 * px} strokeDasharray={`${6 * px} ${4 * px}`} />
                  <circle cx={S(activeIssue.point)[0]} cy={S(activeIssue.point)[1]} r={6 * px} fill="#dc2626" />
                </g>
              )}

              {/* 屋面外轮廓 */}
              {show.roof && doc.roof?.outline && (
                <polygon points={doc.roof.outline.map((p) => S(p).join(',')).join(' ')} fill="none" stroke="#0891b2" strokeDasharray={`${8 * px} ${5 * px}`} strokeWidth={1.5 * px} style={{ pointerEvents: 'none' }} />
              )}

              {/* 轴网 */}
              {show.axes &&
                (doc.axes?.lines ?? []).map((a) => {
                  const far = 1e6
                  const p0 = S([a.point[0] - a.dir[0] * far, a.point[1] - a.dir[1] * far])
                  const p1 = S([a.point[0] + a.dir[0] * far, a.point[1] + a.dir[1] * far])
                  const lp = S(a.point)
                  return (
                    <g key={`axis-${a.label}`} style={{ pointerEvents: 'none' }}>
                      <line x1={p0[0]} y1={p0[1]} x2={p1[0]} y2={p1[1]} stroke="#a855f7" strokeWidth={0.8 * px} strokeDasharray={`${10 * px} ${4 * px} ${2 * px} ${4 * px}`} />
                      <text x={lp[0]} y={lp[1]} fontSize={fontSize} fill="#7e22ce">
                        {a.label}
                      </text>
                    </g>
                  )
                })}

              {/* 房间 */}
              {show.rooms &&
                doc.rooms.map((r) => {
                  const selected = sel?.kind === 'room' && sel.id === r.id
                  const isVoid = r.type === 'void'
                  const fill = isVoid
                    ? 'rgba(148,163,184,0.12)'
                    : r.confidence === 'low'
                      ? 'rgba(239,68,68,0.14)'
                      : r.confidence === 'medium'
                        ? 'rgba(245,158,11,0.14)'
                        : 'rgba(16,185,129,0.10)'
                  if (r.polygon.length < 3) return null
                  const xs = r.polygon.map((p) => p[0])
                  const ys = r.polygon.map((p) => p[1])
                  const [vx0, vy0, vx1, vy1] = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]
                  return (
                    <g key={`room-${r.id}`}>
                      <polygon
                        points={r.polygon.map((p) => S(p).join(',')).join(' ')}
                        fill={fill}
                        stroke={selected ? '#0f766e' : 'rgba(15,118,110,0.35)'}
                        strokeWidth={(selected ? 2.5 : 1) * px}
                        strokeDasharray={r.manual_polygon ? undefined : `${6 * px} ${4 * px}`}
                        onPointerDown={(e) => onPick(e, { kind: 'room', id: r.id }, { kind: 'pan', startClient: [e.clientX, e.clientY], startView: view })}
                      />
                      {isVoid && (
                        <g style={{ pointerEvents: 'none' }} stroke="#64748b" strokeWidth={px} strokeDasharray={`${6 * px} ${4 * px}`}>
                          <line x1={vx0} y1={-vy0} x2={vx1} y2={-vy1} />
                          <line x1={vx0} y1={-vy1} x2={vx1} y2={-vy0} />
                        </g>
                      )}
                    </g>
                  )
                })}

              {/* 室外场地与外附装饰（台阶 / 坡道 / 雨篷 / 装饰壁柱） */}
              {show.site && doc.site && (
                <g>
                  {(doc.site.steps ?? []).map((st) => {
                    const selected = sel?.kind === 'site-step' && sel.id === st.id
                    return (
                      <g key={`sstep-${st.id}`} onPointerDown={(e) => onPick(e, { kind: 'site-step', id: st.id })}>
                        <polygon points={st.box.map((p) => S(p).join(',')).join(' ')} fill="rgba(217,119,6,0.10)" stroke={selected ? '#b45309' : '#d97706'} strokeWidth={(selected ? 2.4 : 1.2) * px} />
                        {(st.treads ?? []).map((t, ti) => (
                          <polygon key={`st-tr-${ti}`} points={t.polygon.map((p) => S(p).join(',')).join(' ')} fill="none" stroke="#f59e0b" strokeWidth={0.8 * px} style={{ pointerEvents: 'none' }} />
                        ))}
                        {(() => {
                          const c = S(polygonCentroid(st.box))
                          return (
                            <text x={c[0]} y={c[1]} fontSize={fontSize * 0.9} textAnchor="middle" fill="#b45309" style={{ pointerEvents: 'none' }}>
                              {`台阶 ${st.id} (${st.count}级)`}
                            </text>
                          )
                        })()}
                      </g>
                    )
                  })}
                  {(doc.site.ramps ?? []).map((rm) => {
                    const selected = sel?.kind === 'site-ramp' && sel.id === rm.id
                    return (
                      <g key={`sramp-${rm.id}`} onPointerDown={(e) => onPick(e, { kind: 'site-ramp', id: rm.id })}>
                        {(rm.segments ?? []).map((seg, si) => (
                          <polygon key={`rm-seg-${si}`} points={seg.polygon.map((p) => S(p).join(',')).join(' ')} fill="rgba(14,165,233,0.12)" stroke={selected ? '#0369a1' : '#0284c7'} strokeWidth={(selected ? 2.4 : 1.2) * px} />
                        ))}
                        {rm.points.length >= 2 && (
                          <polyline points={rm.points.map((p) => S(p).join(',')).join(' ')} fill="none" stroke="#0369a1" strokeWidth={1.5 * px} strokeDasharray={`${5 * px} ${3 * px}`} style={{ pointerEvents: 'none' }} />
                        )}
                      </g>
                    )
                  })}
                  {(doc.site.canopies ?? []).map((cp) => {
                    const selected = sel?.kind === 'site-canopy' && sel.id === cp.id
                    const c = S(polygonCentroid(cp.polygon))
                    return (
                      <g key={`scan-${cp.id}`} onPointerDown={(e) => onPick(e, { kind: 'site-canopy', id: cp.id })}>
                        <polygon points={cp.polygon.map((p) => S(p).join(',')).join(' ')} fill="rgba(139,92,246,0.08)" stroke={selected ? '#6d28d9' : '#8b5cf6'} strokeWidth={(selected ? 2.4 : 1.3) * px} strokeDasharray={`${7 * px} ${4 * px}`} />
                        <text x={c[0]} y={c[1]} fontSize={fontSize * 0.9} textAnchor="middle" fill="#6d28d9" style={{ pointerEvents: 'none' }}>
                          {`雨篷 ${cp.id} (z=${cp.z})`}
                        </text>
                      </g>
                    )
                  })}
                  {(doc.site.trims ?? []).map((tm) => {
                    const selected = sel?.kind === 'site-trim' && sel.id === tm.id
                    return (
                      <polygon
                        key={`strim-${tm.id}`}
                        points={tm.polygon.map((p) => S(p).join(',')).join(' ')}
                        fill={selected ? '#b45309' : '#78716c'}
                        stroke="#292524"
                        strokeWidth={px}
                        onPointerDown={(e) => onPick(e, { kind: 'site-trim', id: tm.id })}
                      />
                    )
                  })}
                </g>
              )}

              {/* 楼梯 */}
              {show.stairs &&
                (doc.stairs ?? []).map((s) => {
                  const selected = sel?.kind === 'stair' && sel.id === s.id
                  return (
                    <g key={`stair-${s.id}`} onPointerDown={(e) => onPick(e, { kind: 'stair', id: s.id })}>
                      <polygon points={s.box.map((p) => S(p).join(',')).join(' ')} fill="rgba(100,116,139,0.10)" stroke={selected ? '#334155' : '#64748b'} strokeWidth={(selected ? 2.5 : 1.2) * px} />
                      {(s.flights ?? []).flatMap((f, fi) =>
                        f.steps.map((st, si) => (
                          <polygon key={`st-${fi}-${si}`} points={st.polygon.map((p) => S(p).join(',')).join(' ')} fill="none" stroke="#94a3b8" strokeWidth={0.7 * px} />
                        ))
                      )}
                      {(() => {
                        const c = roomLabelPoint({ id: s.id, name: '', polygon: s.box })
                        const q = S(c)
                        return (
                          <text x={q[0]} y={q[1]} fontSize={fontSize} textAnchor="middle" fill="#334155" style={{ pointerEvents: 'none' }}>
                            {`${s.id} ${s.type === 'double' ? '双跑' : '直跑'} ${s.direction > 0 ? '↑' : '↓'}${s.manual ? '（确认后重排）' : ''}`}
                          </text>
                        )
                      })()}
                    </g>
                  )
                })}

              {/* 墙 */}
              {doc.walls.map((w) => {
                const a = S(w.start)
                const b = S(w.end)
                const selected = sel?.kind === 'wall' && sel.id === w.id
                const stroke = selected ? '#1d4ed8' : w.manual ? '#7c3aed' : '#1f2937'
                return (
                  <g key={`wall-${w.id}`}>
                    {w.curve ? (
                      <polyline
                        points={wallPolyline(w).map((p) => S(p).join(',')).join(' ')}
                        fill="none"
                        stroke={stroke}
                        strokeOpacity={0.85}
                        strokeWidth={w.thickness}
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        style={{ pointerEvents: 'none' }}
                      />
                    ) : (
                      <line x1={a[0]} y1={a[1]} x2={b[0]} y2={b[1]} stroke={stroke} strokeOpacity={0.85} strokeWidth={w.thickness} strokeLinecap="square" style={{ pointerEvents: 'none' }} />
                    )}
                    {/* 命中带：墙很薄时也保证至少 10 像素宽好点 */}
                    <line x1={a[0]} y1={a[1]} x2={b[0]} y2={b[1]} stroke="transparent" strokeWidth={Math.max(w.thickness, 10 * px)} onPointerDown={(e) => onWallDown(e, w.id)} />
                  </g>
                )
              })}

              {/* 柱 */}
              {show.columns &&
                (doc.columns ?? []).map((c) => {
                  const selected = sel?.kind === 'column' && sel.id === c.id
                  return (
                    <rect
                      key={`col-${c.id}`}
                      x={c.center[0] - c.width / 2}
                      y={-c.center[1] - c.depth / 2}
                      width={c.width}
                      height={c.depth}
                      fill={selected ? '#16a34a' : '#4b5563'}
                      stroke="#111827"
                      strokeWidth={px}
                      onPointerDown={(e) => doc && onPick(e, { kind: 'column', id: c.id }, { kind: 'column', id: c.id, grab: toPlan(e.clientX, e.clientY), base: doc })}
                    />
                  )
                })}

              {/* 门窗 */}
              {show.openings &&
                doc.openings.map((o) => {
                  const w = wallsById.get(o.wall)
                  if (!w) return null
                  const [p0, p1] = openingEnds(o, w).map(S) as [Pt, Pt]
                  const selected = sel?.kind === 'opening' && sel.id === o.id
                  const color = OPENING_COLORS[o.type] ?? '#ea580c'
                  return (
                    <g
                      key={`op-${o.id}`}
                      onPointerDown={(e) => {
                        if (!doc) return
                        const t = projectOnWall(toPlan(e.clientX, e.clientY), w).t - o.offset
                        onPick(e, { kind: 'opening', id: o.id }, { kind: 'opening', id: o.id, grabT: t, base: doc })
                      }}
                    >
                      <line x1={p0[0]} y1={p0[1]} x2={p1[0]} y2={p1[1]} stroke="#ffffff" strokeWidth={w.thickness + 2 * px} />
                      <line x1={p0[0]} y1={p0[1]} x2={p1[0]} y2={p1[1]} stroke={color} strokeWidth={Math.max(w.thickness * 0.45, 3 * px)} strokeOpacity={selected ? 1 : 0.85} />
                      {selected && <line x1={p0[0]} y1={p0[1]} x2={p1[0]} y2={p1[1]} stroke="#111827" strokeWidth={w.thickness + 6 * px} strokeOpacity={0.18} />}
                    </g>
                  )
                })}

              {/* 栏杆 */}
              {show.railings &&
                (doc.railings ?? []).map((rl) => {
                  const selected = sel?.kind === 'railing' && sel.id === rl.id
                  const pts = rl.points.map((p) => S([p[0], p[1]]).join(',')).join(' ')
                  return (
                    <g key={`rail-${rl.id}`} onPointerDown={(e) => onPick(e, { kind: 'railing', id: rl.id })}>
                      <polyline points={pts} fill="none" stroke={selected ? '#0369a1' : '#0ea5e9'} strokeWidth={(selected ? 4 : 2.5) * px} />
                      <polyline points={pts} fill="none" stroke="transparent" strokeWidth={12 * px} />
                    </g>
                  )
                })}

              {/* 坡屋顶：檐口轮廓 + 屋脊是人工画的，坡面 / 斜脊 / 天沟 / 山墙是确认后算出来再画回来的。
                  放在墙和房间之后才看得见（轮廓和墙中心线重合）；只有屋顶页签开着时才接点击，
                  免得平时抢了墙的点击 */}
              {show.roofs &&
                (doc.roofs ?? []).map((block) => {
                  const selected = sel?.kind === 'roof' && sel.id === block.id
                  const label = block.outline.length >= 3 ? polygonCentroid(block.outline) : null
                  const pickable = tab === 'roof' && tool === 'select' && !roofDraw
                  return (
                    <g
                      key={`roof-${block.id}`}
                      onPointerDown={(e) => {
                        if (!pickable || !doc || e.button !== 0) return
                        e.stopPropagation()
                        setSel({ kind: 'roof', id: block.id })
                      }}
                    >
                      {(block.faces ?? []).map((f, i) => (
                        <polygon
                          key={`rf-${i}`}
                          points={f.polygon.map((p) => S([p[0], p[1]]).join(',')).join(' ')}
                          fill="rgba(8,145,178,0.13)"
                          stroke="rgba(8,145,178,0.55)"
                          strokeWidth={0.9 * px}
                          style={{ pointerEvents: 'none' }}
                        />
                      ))}
                      {(block.gables ?? []).map((g, i) => (
                        <polygon key={`rg-${i}`} points={g.map((p) => S([p[0], p[1]]).join(',')).join(' ')} fill="rgba(120,113,108,0.22)" stroke="none" style={{ pointerEvents: 'none' }} />
                      ))}
                      {(block.creases ?? []).map((c, i) => (
                        <line
                          key={`rc-${i}`}
                          x1={S([c.points[0][0], c.points[0][1]])[0]}
                          y1={S([c.points[0][0], c.points[0][1]])[1]}
                          x2={S([c.points[1][0], c.points[1][1]])[0]}
                          y2={S([c.points[1][0], c.points[1][1]])[1]}
                          stroke={c.kind === 'valley' ? '#0369a1' : '#7c3aed'}
                          strokeWidth={1.3 * px}
                          strokeDasharray={`${5 * px} ${4 * px}`}
                          style={{ pointerEvents: 'none' }}
                        />
                      ))}
                      {block.outline.length >= 3 && (
                        <polygon
                          points={block.outline.map((p) => S(p).join(',')).join(' ')}
                          fill={selected ? 'rgba(8,145,178,0.10)' : 'none'}
                          stroke={selected ? '#0e7490' : '#0891b2'}
                          strokeWidth={(selected ? 2.6 : 1.8) * px}
                          strokeLinejoin="round"
                          style={{ pointerEvents: 'none' }}
                        />
                      )}
                      {block.ridge && (
                        <line
                          x1={S(block.ridge[0])[0]}
                          y1={S(block.ridge[0])[1]}
                          x2={S(block.ridge[1])[0]}
                          y2={S(block.ridge[1])[1]}
                          stroke="#b91c1c"
                          strokeWidth={(selected ? 3.2 : 2.4) * px}
                          strokeLinecap="round"
                          style={{ pointerEvents: 'none' }}
                        />
                      )}
                      {block.ridge_line && (
                        <line
                          x1={S([block.ridge_line[0][0], block.ridge_line[0][1]])[0]}
                          y1={S([block.ridge_line[0][0], block.ridge_line[0][1]])[1]}
                          x2={S([block.ridge_line[1][0], block.ridge_line[1][1]])[0]}
                          y2={S([block.ridge_line[1][0], block.ridge_line[1][1]])[1]}
                          stroke="#b91c1c"
                          strokeWidth={1.5 * px}
                          strokeDasharray={`${7 * px} ${4 * px}`}
                          style={{ pointerEvents: 'none' }}
                        />
                      )}
                      {label && (
                        <text
                          x={S(label)[0]}
                          y={S(label)[1]}
                          fontSize={fontSize}
                          textAnchor="middle"
                          fill="#0e7490"
                          fontWeight={700}
                          stroke="#ffffff"
                          strokeWidth={3 * px}
                          paintOrder="stroke"
                          style={{ pointerEvents: 'none' }}
                        >
                          {`${block.name ?? '屋面'} ${ROOF_FORMS.find((f) => f.value === block.form)?.label ?? ''} ${block.pitch}°${block.area_m2 ? ` · ${block.area_m2}㎡` : ''}`}
                        </text>
                      )}
                      {/* 命中带：上面的图形都是 pointerEvents:none，靠轮廓上这条透明描边接点击 */}
                      {pickable && block.outline.length >= 3 && (
                        <polygon points={block.outline.map((p) => S(p).join(',')).join(' ')} fill="none" stroke="transparent" strokeWidth={14 * px} />
                      )}
                    </g>
                  )
                })}

              {/* 房间名（可拖动种子点） */}
              {show.rooms &&
                doc.rooms.map((r) => {
                  const q = S(roomLabelPoint(r))
                  const selected = sel?.kind === 'room' && sel.id === r.id
                  return (
                    <g
                      key={`label-${r.id}`}
                      onPointerDown={(e) => doc && onPick(e, { kind: 'room', id: r.id }, r.manual_polygon ? undefined : { kind: 'room-seed', id: r.id, base: doc })}
                      className="cursor-move"
                    >
                      <circle cx={q[0]} cy={q[1]} r={4 * px} fill={selected ? '#0f766e' : '#14b8a6'} />
                      <text x={q[0] + 6 * px} y={q[1] - 4 * px} fontSize={fontSize} fill="#0f172a" fontWeight={600}>
                        {r.name}
                      </text>
                      <text x={q[0] + 6 * px} y={q[1] + fontSize} fontSize={fontSize * 0.85} fill="#475569">
                        {r.polygon.length >= 3 ? `${r.area_m2 ?? ''}㎡${r.confidence === 'low' ? ' 待核' : ''}` : '确认后按墙生成轮廓'}
                      </text>
                    </g>
                  )
                })}

              {/* 选中墙的端点控制柄 */}
              {selWall && tool === 'select' &&
                (['start', 'end'] as const).map((end) => {
                  const q = S(selWall[end])
                  return (
                    <rect
                      key={`h-${end}`}
                      x={q[0] - handle}
                      y={q[1] - handle}
                      width={handle * 2}
                      height={handle * 2}
                      fill="#ffffff"
                      stroke="#1d4ed8"
                      strokeWidth={1.5 * px}
                      className="cursor-move"
                      onPointerDown={(e) => {
                        if (!doc || e.button !== 0) return
                        e.stopPropagation()
                        beginDrag(e, { kind: 'wall-end', id: selWall.id, end, base: doc })
                      }}
                    />
                  )
                })}

              {/* 选中房间的顶点控制柄 */}
              {selRoom && tool === 'select' &&
                selRoom.polygon.map((p, index) => {
                  const q = S(p)
                  return (
                    <circle
                      key={`v-${index}`}
                      cx={q[0]}
                      cy={q[1]}
                      r={handle}
                      fill="#ffffff"
                      stroke="#0f766e"
                      strokeWidth={1.5 * px}
                      className="cursor-move"
                      onPointerDown={(e) => {
                        if (!doc || e.button !== 0) return
                        e.stopPropagation()
                        beginDrag(e, { kind: 'room-vertex', id: selRoom.id, index, base: doc })
                      }}
                    />
                  )
                })}

              {/* 选中屋顶的轮廓顶点 / 屋脊端点控制柄 */}
              {selRoof && tool === 'select' && (
                <>
                  {selRoof.outline.map((p, index) => {
                    const q = S(p)
                    return (
                      <rect
                        key={`rv-${index}`}
                        x={q[0] - handle}
                        y={q[1] - handle}
                        width={handle * 2}
                        height={handle * 2}
                        fill="#ffffff"
                        stroke="#0e7490"
                        strokeWidth={1.5 * px}
                        className="cursor-move"
                        onPointerDown={(e) => {
                          if (!doc || e.button !== 0) return
                          e.stopPropagation()
                          beginDrag(e, { kind: 'roof-vertex', id: selRoof.id, index, base: doc })
                        }}
                      />
                    )
                  })}
                  {selRoof.ridge &&
                    selRoof.ridge.map((p, i) => {
                      const q = S(p)
                      return (
                        <circle
                          key={`rr-${i}`}
                          cx={q[0]}
                          cy={q[1]}
                          r={handle}
                          fill="#ffffff"
                          stroke="#b91c1c"
                          strokeWidth={1.5 * px}
                          className="cursor-move"
                          onPointerDown={(e) => {
                            if (!doc || e.button !== 0) return
                            e.stopPropagation()
                            beginDrag(e, { kind: 'roof-ridge', id: selRoof.id, end: i === 0 ? 0 : 1, base: doc })
                          }}
                        />
                      )
                    })}
                </>
              )}

              {/* 室外场地绘制预览 */}
              {siteDraw && siteDraw.points.length > 0 && cursor && (
                <g style={{ pointerEvents: 'none' }}>
                  {siteDraw.kind === 'ramp' ? (
                    <polyline
                      points={[...siteDraw.points, cursor].map((p) => S(p).join(',')).join(' ')}
                      fill="none"
                      stroke="#0284c7"
                      strokeWidth={2 * px}
                      strokeDasharray={`${6 * px} ${4 * px}`}
                    />
                  ) : (
                    <rect
                      x={Math.min(siteDraw.points[0][0], cursor[0])}
                      y={-Math.max(siteDraw.points[0][1], cursor[1])}
                      width={Math.abs(cursor[0] - siteDraw.points[0][0])}
                      height={Math.abs(cursor[1] - siteDraw.points[0][1])}
                      fill="rgba(217,119,6,0.12)"
                      stroke="#d97706"
                      strokeWidth={1.8 * px}
                      strokeDasharray={`${6 * px} ${4 * px}`}
                    />
                  )}
                </g>
              )}

              {/* 屋顶绘制预览 */}
              {roofDraw && (
                <g style={{ pointerEvents: 'none' }}>
                  <polyline
                    points={[...roofDraw.points, ...(cursor ? [cursor] : [])].map((p) => S(p).join(',')).join(' ')}
                    fill="none"
                    stroke={roofDraw.kind === 'ridge' ? '#b91c1c' : '#0e7490'}
                    strokeWidth={2 * px}
                    strokeDasharray={`${6 * px} ${4 * px}`}
                  />
                  {roofDraw.points.map((p, i) => {
                    const q = S(p)
                    const first = i === 0 && roofDraw.kind === 'outline' && roofDraw.points.length >= 3
                    return <circle key={`rd-${i}`} cx={q[0]} cy={q[1]} r={(first ? 7 : 3.5) * px} fill="none" stroke={roofDraw.kind === 'ridge' ? '#b91c1c' : '#0e7490'} strokeWidth={1.5 * px} />
                  })}
                  {roofDraw.kind === 'outline' && roofDraw.points.length >= 3 && (
                    <line
                      x1={S(roofDraw.points[roofDraw.points.length - 1])[0]}
                      y1={S(roofDraw.points[roofDraw.points.length - 1])[1]}
                      x2={S(roofDraw.points[0])[0]}
                      y2={S(roofDraw.points[0])[1]}
                      stroke="#0e7490"
                      strokeOpacity={0.35}
                      strokeDasharray={`${4 * px} ${4 * px}`}
                      strokeWidth={px}
                    />
                  )}
                </g>
              )}

              {/* 画墙预览 */}
              {tool === 'wall' && wallStart && cursor && (
                <line
                  x1={wallStart[0]}
                  y1={-wallStart[1]}
                  x2={cursor[0]}
                  y2={-cursor[1]}
                  stroke="#7c3aed"
                  strokeOpacity={0.5}
                  strokeWidth={newWallThickness}
                  style={{ pointerEvents: 'none' }}
                />
              )}
              {tool === 'wall' && cursor && <circle cx={cursor[0]} cy={-cursor[1]} r={4 * px} fill="#7c3aed" style={{ pointerEvents: 'none' }} />}

              {/* 待核标记 */}
              {issueOpen.map((i, k) => {
                  if (!i.point) return null
                  const q = S(i.point)
                  return (
                    <g key={`iss-${i.id}`} style={{ pointerEvents: 'none' }}>
                      <circle cx={q[0]} cy={q[1]} r={11 * px} fill="none" stroke={i.level === 'warn' ? '#dc2626' : '#f59e0b'} strokeWidth={2 * px} />
                      <text x={q[0] + 12 * px} y={q[1] - 10 * px} fontSize={fontSize * 0.9} fill={i.level === 'warn' ? '#dc2626' : '#b45309'} fontWeight={700}>
                        {k + 1}
                      </text>
                    </g>
                  )
                })}
            </svg>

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
