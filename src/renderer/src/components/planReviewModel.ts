// 平面审核框的数据模型与几何：只改 plan.json 里的数据，不在前端算房间 / 柱区段 / 屋面，
// 确认后由 plan_revise.py 统一重算。坐标都是 plan 坐标（毫米，y 向上）。

export type Pt = [number, number]

export interface PWallCurve {
  center: Pt
  radius: number
  /** 起止角（度），与 plan.json 一致；direction 为 -1 表示顺时针 */
  start_angle: number
  end_angle: number
  direction?: number
}

export interface PWall {
  id: string
  start: Pt
  end: Pt
  thickness: number
  height?: number
  length?: number
  column_spans?: Array<[number, number]>
  /** 弧形墙中心线；直线墙没有该字段 */
  curve?: PWallCurve
  manual?: boolean
  [key: string]: unknown
}

/** 弧形墙按弧线采样成折线（直线墙返回两端点）；渲染、测量与命中都走这里 */
export function wallPolyline(w: PWall, stepDeg = 6): Pt[] {
  const c = w.curve
  if (!c) return [w.start, w.end]
  const a0 = (c.start_angle * Math.PI) / 180
  const a1 = (c.end_angle * Math.PI) / 180
  const dir = (c.direction ?? 1) < 0 ? -1 : 1
  const sweep = Math.abs(a1 - a0) || Math.PI * 2
  const steps = Math.max(2, Math.ceil((sweep * 180) / Math.PI / stepDeg))
  const points: Pt[] = []
  for (let i = 0; i <= steps; i++) {
    const angle = a0 + dir * sweep * (i / steps)
    points.push([c.center[0] + c.radius * Math.cos(angle), c.center[1] + c.radius * Math.sin(angle)])
  }
  return points
}

export type OpeningType = 'door' | 'window' | 'passage'

export interface POpening {
  id: string
  type: OpeningType
  wall: string
  offset: number
  width: number
  height: number
  sill: number
  style?: string
  window_style?: string
  bay_depth?: number
  leaves?: number
  code?: string
  inferred?: boolean
  manual?: boolean
  [key: string]: unknown
}

export interface PColumn {
  id: string
  center: Pt
  width: number
  depth: number
  height?: number
  manual?: boolean
  [key: string]: unknown
}

export interface PRoom {
  id: string
  name: string
  type?: string
  polygon: Pt[]
  area_m2?: number
  confidence?: string
  seed?: Pt
  manual_polygon?: boolean
  manual?: boolean
  [key: string]: unknown
}

export interface PStair {
  id: string
  type: 'double' | 'straight'
  run_axis: 'x' | 'y'
  direction: number
  box: Pt[]
  hole?: Pt[]
  risers?: number
  flights?: Array<{ steps: Array<{ polygon: Pt[] }> }>
  landings?: Array<{ polygon: Pt[] }>
  manual?: boolean
  [key: string]: unknown
}

export interface PRailing {
  id: string
  points: Array<[number, number, number]>
  height: number
  style?: string
  thickness?: number
  room?: string | null
  manual?: boolean
  [key: string]: unknown
}

export interface PSiteStep {
  id: string
  kind?: 'straight' | 'wrap3'
  box: Pt[]
  direction?: [number, number]
  count: number
  z_top: number
  z_bottom: number
  landing_depth?: number
  treads?: Array<{ polygon: Pt[]; z0: number; z1: number }>
  landing?: { polygon: Pt[]; z0: number; z1: number }
  cheeks?: Array<{ polygon: Pt[]; z0: number; z1: number }>
  manual?: boolean
  [key: string]: unknown
}

export interface PSiteRamp {
  id: string
  points: Pt[]
  width: number
  z_start: number
  z_end: number
  slope?: number
  curb_height?: number
  handrail?: boolean
  segments?: Array<{ polygon: Pt[]; start: Pt; end: Pt; z0: number; z1: number }>
  landings?: Array<{ polygon: Pt[] }>
  manual?: boolean
  [key: string]: unknown
}

export interface PSiteCanopy {
  id: string
  polygon: Pt[]
  z: number
  thickness: number
  fascia?: number
  manual?: boolean
  [key: string]: unknown
}

export interface PSiteTrim {
  id: string
  kind: 'pilaster' | 'fin'
  polygon: Pt[]
  z0: number
  z1: number
  manual?: boolean
  [key: string]: unknown
}

export interface PSite {
  ground_elevation?: number
  steps?: PSiteStep[]
  ramps?: PSiteRamp[]
  canopies?: PSiteCanopy[]
  trims?: PSiteTrim[]
  apron?: { width: number; z: number }
  [key: string]: unknown
}

export interface PAxisLine {
  label: string
  point: Pt
  dir: Pt
}

export type RoofForm = 'hip' | 'gable' | 'shed'

/** 三维点：[x, y, z]，z 相对檐口（檐口为 0） */
export type P3 = [number, number, number]

/**
 * 一块坡屋顶。人只给 outline（檐口轮廓）、ridge（屋脊两点）、form、pitch、overhang；
 * faces / creases / gables / ridge_line / area_m2 由 plan_revise 按这几项算出来，编辑时清空重算。
 */
export interface PRoof {
  id: string
  name?: string
  outline: Pt[]
  ridge: Pt[] | null
  form: RoofForm
  pitch: number
  overhang: number
  faces?: Array<{ polygon: P3[]; eave_edge?: Pt[] }>
  creases?: Array<{ kind: 'hip' | 'ridge' | 'valley'; points: P3[] }>
  gables?: P3[][]
  ridge_line?: P3[]
  area_m2?: number
  manual?: boolean
  [key: string]: unknown
}

export interface PlanDoc {
  schema: string
  walls: PWall[]
  openings: POpening[]
  columns?: PColumn[]
  rooms: PRoom[]
  stairs?: PStair[]
  railings?: PRailing[]
  /** 平屋面：按墙算出来的建筑外轮廓 */
  roof?: { outline: Pt[] }
  /** 坡屋顶：每块一组轮廓 + 屋脊，可以有多块（别墅的多个坡屋顶） */
  roofs?: PRoof[]
  /** 首层室外场地与平面装饰构件（台阶、坡道、雨篷、装饰壁柱） */
  site?: PSite
  axes?: { lines: PAxisLine[] }
  storey?: { height: number }
  summary?: Record<string, unknown>
  [key: string]: unknown
}

export interface ReviewIssue {
  id: string
  /** 跨审核稳定的标识：重新生成待核清单时按它找回人工标记的处理状态 */
  key?: string
  level: 'warn' | 'info'
  text: string
  target: { kind: SelKind; id: string } | null
  point: Pt | null
}

export interface ReviewPrep {
  schema: string
  plan: string
  image: string | null
  extent: [number, number, number, number]
  issues: ReviewIssue[]
  layers: Array<{ name: string; count: number; role: string | null }>
  layer_vectors?: Record<string, Array<[number, number, number, number]>>
  layer_vector_totals?: Record<string, number>
  roles: Record<string, string[]>
  note?: string | null
}

/** 人工审核时逐条标记的处理状态，按待核项的 key 存进 plan.json 的 review.issues */
export interface ReviewIssueMark {
  key: string
  status: 'fixed' | 'ignored'
  reason?: string
}

export type ReviewIssueState = 'open' | 'modified' | 'fixed' | 'ignored'

export function reviewIssueKey(issue: ReviewIssue): string {
  if (issue.key) return issue.key
  return issue.target ? `${issue.target.kind}:${issue.target.id}` : `text:${issue.text}`
}

/** 取待核项关联的构件对象；找不到（已删除）返回 undefined */
export function reviewIssueTarget(doc: PlanDoc, target: { kind: SelKind; id: string }): unknown {
  switch (target.kind) {
    case 'wall':
      return doc.walls.find((x) => x.id === target.id)
    case 'opening':
      return doc.openings.find((x) => x.id === target.id)
    case 'column':
      return (doc.columns ?? []).find((x) => x.id === target.id)
    case 'room':
      return doc.rooms.find((x) => x.id === target.id)
    case 'stair':
      return (doc.stairs ?? []).find((x) => x.id === target.id)
    case 'railing':
      return (doc.railings ?? []).find((x) => x.id === target.id)
    case 'roof':
      return (doc.roofs ?? []).find((x) => x.id === target.id)
    default:
      return undefined
  }
}

function stableJson(value: unknown): string {
  return JSON.stringify(value, (_key, val) => {
    if (val && typeof val === 'object' && !Array.isArray(val)) {
      return Object.fromEntries(
        Object.entries(val as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      )
    }
    return val
  })
}

/**
 * 待核项的当前状态：人工标记优先；没标记时，关联构件相对载入时改过就算「已修改」，
 * 不再一直挂在待核里（改完还显示原来的问题，用户没法判断哪些真的处理过）。
 */
export function reviewIssueStatus(
  issue: ReviewIssue,
  base: PlanDoc | null,
  doc: PlanDoc,
  marks: Record<string, ReviewIssueMark>
): ReviewIssueState {
  const mark = marks[reviewIssueKey(issue)]
  if (mark) return mark.status
  if (!issue.target || !base) return 'open'
  const before = reviewIssueTarget(base, issue.target)
  const after = reviewIssueTarget(doc, issue.target)
  if (before === undefined || after === undefined) return 'open'
  return stableJson(before) === stableJson(after) ? 'open' : 'modified'
}

/** 从 plan.json 的 review.issues 读回逐条处理状态（非法项忽略） */
export function reviewIssueMarksFromPlan(plan: unknown): Record<string, ReviewIssueMark> {
  const marks: Record<string, ReviewIssueMark> = {}
  if (!plan || typeof plan !== 'object') return marks
  const review = (plan as { review?: unknown }).review
  if (!review || typeof review !== 'object') return marks
  const list = (review as { issues?: unknown }).issues
  if (!Array.isArray(list)) return marks
  for (const item of list) {
    if (!item || typeof item !== 'object') continue
    const rec = item as { key?: unknown; status?: unknown; reason?: unknown }
    if (typeof rec.key !== 'string' || !rec.key) continue
    if (rec.status !== 'fixed' && rec.status !== 'ignored') continue
    marks[rec.key] = {
      key: rec.key,
      status: rec.status,
      ...(typeof rec.reason === 'string' && rec.reason.trim() ? { reason: rec.reason.trim() } : {})
    }
  }
  return marks
}

export type SelKind = 'wall' | 'opening' | 'column' | 'room' | 'stair' | 'railing' | 'roof' | 'site-step' | 'site-ramp' | 'site-canopy' | 'site-trim'
export interface Selection {
  kind: SelKind
  id: string
}

export const LAYER_ROLES: Array<{ value: string; label: string }> = [
  { value: '', label: '不用' },
  { value: 'wall', label: '墙' },
  { value: 'door', label: '门' },
  { value: 'window', label: '窗' },
  { value: 'column', label: '柱' },
  { value: 'room', label: '房间轮廓' },
  { value: 'axis', label: '轴线' },
  { value: 'stair', label: '楼梯' },
  { value: 'railing', label: '栏杆' },
  { value: 'ground', label: '室外场地/台阶/坡道' },
  { value: 'canopy', label: '雨篷/挑板看线' },
  { value: 'trim', label: '立面墙线/装饰壁柱' }
]

// ---------------------------------------------------------------------------
// 向量
// ---------------------------------------------------------------------------

export const sub = (a: Pt, b: Pt): Pt => [a[0] - b[0], a[1] - b[1]]
export const add = (a: Pt, b: Pt): Pt => [a[0] + b[0], a[1] + b[1]]
export const mul = (a: Pt, k: number): Pt => [a[0] * k, a[1] * k]
export const dot = (a: Pt, b: Pt): number => a[0] * b[0] + a[1] * b[1]
export const dist = (a: Pt, b: Pt): number => Math.hypot(a[0] - b[0], a[1] - b[1])
export const round10 = (v: number): number => Math.round(v / 10) * 10
export const roundPt = (p: Pt): Pt => [Math.round(p[0]), Math.round(p[1])]

export function wallLength(w: PWall): number {
  if (w.curve) {
    const sweep = Math.abs(((w.curve.end_angle - w.curve.start_angle) * Math.PI) / 180) || Math.PI * 2
    return w.curve.radius * sweep
  }
  return dist(w.start, w.end)
}

export function wallDir(w: PWall): Pt {
  const len = wallLength(w) || 1
  return [(w.end[0] - w.start[0]) / len, (w.end[1] - w.start[1]) / len]
}

export function isOrtho(w: PWall): boolean {
  const d = wallDir(w)
  return Math.abs(d[0]) < 1e-3 || Math.abs(d[1]) < 1e-3
}

/** 洞口在墙上的两个端点（plan 坐标） */
/**
 * 沿墙中心线取点：s 是**弧长**（从 start 起算），与 wallLength / plan.json 的 offset 口径一致。
 * 弧形墙按角度换算，直线墙沿方向向量走——两者必须同口径，否则门窗会飘到墙外。
 */
export function pointAtWallOffset(w: PWall, s: number): Pt {
  const c = w.curve
  if (!c) {
    const d = wallDir(w)
    return add(w.start, mul(d, s))
  }
  const dir = (c.direction ?? 1) < 0 ? -1 : 1
  const a0 = (c.start_angle * Math.PI) / 180
  const angle = a0 + (dir * s) / c.radius
  return [c.center[0] + c.radius * Math.cos(angle), c.center[1] + c.radius * Math.sin(angle)]
}

export function openingEnds(o: POpening, w: PWall): [Pt, Pt] {
  return [pointAtWallOffset(w, o.offset), pointAtWallOffset(w, o.offset + o.width)]
}

/**
 * 门窗沿墙的折线（弧形墙上必须按弧采样再画，否则门洞是一条横穿弧线的弦）。
 * 直线墙返回两个端点。
 */
export function openingPolyline(o: POpening, w: PWall, stepDeg = 6): Pt[] {
  const c = w.curve
  if (!c) return openingEnds(o, w)
  const width = Math.abs(o.width)
  const steps = Math.max(
    2,
    Math.ceil(((width / Math.max(c.radius, 1)) * 180) / Math.PI / Math.max(stepDeg, 1))
  )
  const pts: Pt[] = []
  for (let i = 0; i <= steps; i++) {
    pts.push(pointAtWallOffset(w, o.offset + (width * i) / steps))
  }
  return pts
}

/** 点到墙中心线的投影：沿墙弧长 t（从 start 起）与到中心线的垂距 */
export function projectOnWall(p: Pt, w: PWall): { t: number; off: number } {
  const c = w.curve
  if (!c) {
    const d = wallDir(w)
    const rel = sub(p, w.start)
    return { t: dot(rel, d), off: Math.abs(rel[0] * d[1] - rel[1] * d[0]) }
  }
  const dx = p[0] - c.center[0]
  const dy = p[1] - c.center[1]
  const r = Math.hypot(dx, dy)
  const dir = (c.direction ?? 1) < 0 ? -1 : 1
  const a0 = (c.start_angle * Math.PI) / 180
  const twoPi = Math.PI * 2
  // 相对起始角的弧长参数，归一到 [0, 2π)
  let rel = dir * (Math.atan2(dy, dx) - a0)
  rel = ((rel % twoPi) + twoPi) % twoPi
  return { t: rel * c.radius, off: Math.abs(r - c.radius) }
}

export function polygonCentroid(poly: Pt[]): Pt {
  if (poly.length === 0) return [0, 0]
  const sx = poly.reduce((s, p) => s + p[0], 0)
  const sy = poly.reduce((s, p) => s + p[1], 0)
  return [sx / poly.length, sy / poly.length]
}

export function roomLabelPoint(room: PRoom): Pt {
  if (room.seed) return room.seed
  return polygonCentroid(room.polygon)
}

// ---------------------------------------------------------------------------
// 吸附：端点 > 正交 > 其他墙的中心线 > 10mm 网格
// ---------------------------------------------------------------------------

export function snapPoint(
  p: Pt,
  doc: PlanDoc,
  opts: { anchor?: Pt; ortho?: boolean; tol: number; excludeWall?: string; excludeEnd?: 'start' | 'end' }
): { point: Pt; hint?: string } {
  let best: { d: number; p: Pt } | null = null
  for (const w of doc.walls) {
    for (const key of ['start', 'end'] as const) {
      if (w.id === opts.excludeWall && key === opts.excludeEnd) continue
      const q = w[key]
      const d = dist(p, q)
      if (d <= opts.tol && (!best || d < best.d)) best = { d, p: q }
    }
  }
  if (best && (!opts.ortho || !opts.anchor || Math.abs(best.p[0] - opts.anchor[0]) < 1 || Math.abs(best.p[1] - opts.anchor[1]) < 1)) {
    return { point: [best.p[0], best.p[1]], hint: '端点' }
  }
  let out: Pt = [p[0], p[1]]
  let axis: 'x' | 'y' | null = null
  if (opts.ortho && opts.anchor) {
    const dx = Math.abs(p[0] - opts.anchor[0])
    const dy = Math.abs(p[1] - opts.anchor[1])
    if (dx >= dy) {
      out = [p[0], opts.anchor[1]]
      axis = 'x'
    } else {
      out = [opts.anchor[0], p[1]]
      axis = 'y'
    }
  }
  let hint: string | undefined
  // 自由方向上吸到垂直墙的中心线（画 T 形交接、对齐墙线）
  for (const w of doc.walls) {
    if (w.id === opts.excludeWall || !isOrtho(w)) continue
    const vertical = Math.abs(w.start[0] - w.end[0]) < 1
    if (vertical && axis !== 'y' && Math.abs(out[0] - w.start[0]) <= opts.tol) {
      out = [w.start[0], out[1]]
      hint = '对齐墙线'
    } else if (!vertical && axis !== 'x' && Math.abs(out[1] - w.start[1]) <= opts.tol) {
      out = [out[0], w.start[1]]
      hint = '对齐墙线'
    }
  }
  return { point: [round10(out[0]), round10(out[1])], hint }
}

// ---------------------------------------------------------------------------
// 修改
// ---------------------------------------------------------------------------

let tempSeq = 0
export const tempId = (prefix: string): string => `new-${prefix}-${Date.now().toString(36)}-${(tempSeq += 1)}`

export function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

export function mostCommon(values: number[], fallback: number): number {
  const counts = new Map<number, number>()
  for (const v of values) counts.set(Math.round(v), (counts.get(Math.round(v)) ?? 0) + 1)
  let best: [number, number] | null = null
  for (const entry of counts) if (!best || entry[1] > best[1]) best = entry
  return best ? best[0] : fallback
}

/** 移动墙的一个端点：洞口按原位置不动（start 变了就把 offset 减掉沿墙的位移），超出新墙长的部分在合入时截掉 */
export function moveWallEnd(doc: PlanDoc, wallId: string, end: 'start' | 'end', to: Pt): PlanDoc {
  const next = clone(doc)
  const w = next.walls.find((x) => x.id === wallId)
  if (!w) return doc
  if (end === 'start') {
    const d = wallDir(w)
    const shift = dot(sub(to, w.start), d)
    w.start = roundPt(to)
    for (const o of next.openings) {
      if (o.wall === wallId) {
        o.offset = Math.max(0, Math.round(o.offset - shift))
      }
    }
  } else {
    w.end = roundPt(to)
  }
  // 拖端点后弧线的圆心/半径已不成立，退回直线墙，避免渲染出一段对不上的弧
  if (w.curve) delete w.curve
  w.manual = true
  return next
}

/** 整段墙平移（正交墙只沿法向，洞口跟着走） */
export function translateWall(doc: PlanDoc, wallId: string, delta: Pt): PlanDoc {
  const next = clone(doc)
  const w = next.walls.find((x) => x.id === wallId)
  if (!w) return doc
  let dv = delta
  if (isOrtho(w)) {
    const vertical = Math.abs(w.start[0] - w.end[0]) < 1
    dv = vertical ? [delta[0], 0] : [0, delta[1]]
  }
  w.start = roundPt(add(w.start, dv))
  w.end = roundPt(add(w.end, dv))
  if (w.curve) {
    w.curve = { ...w.curve, center: roundPt(add(w.curve.center, dv)) }
  }
  w.manual = true
  return next
}

/** 平移室外构件（台阶 / 坡道 / 雨篷 / 壁柱）：几何整体移动，台阶踏步与坡道分段一并跟随 */
export function translateSiteItem(doc: PlanDoc, kind: SelKind, id: string, delta: Pt): PlanDoc {
  const next = clone(doc)
  const dx = Math.round(delta[0] / 10) * 10
  const dy = Math.round(delta[1] / 10) * 10
  const move = (p: Pt): Pt => [p[0] + dx, p[1] + dy]
  if (kind === 'site-step') {
    const step = next.site?.steps?.find((x) => x.id === id)
    if (step) {
      step.box = step.box.map(move)
      for (const tread of step.treads ?? []) tread.polygon = tread.polygon.map(move)
      step.manual = true
    }
  } else if (kind === 'site-ramp') {
    const ramp = next.site?.ramps?.find((x) => x.id === id)
    if (ramp) {
      ramp.points = ramp.points.map(move)
      for (const seg of ramp.segments ?? []) seg.polygon = seg.polygon.map(move)
      ramp.manual = true
    }
  } else if (kind === 'site-canopy') {
    const canopy = next.site?.canopies?.find((x) => x.id === id)
    if (canopy) {
      canopy.polygon = canopy.polygon.map(move)
      canopy.manual = true
    }
  } else if (kind === 'site-trim') {
    const trim = next.site?.trims?.find((x) => x.id === id)
    if (trim) {
      trim.polygon = trim.polygon.map(move)
      trim.manual = true
    }
  }
  return next
}

export function addWall(doc: PlanDoc, start: Pt, end: Pt, thickness: number): { doc: PlanDoc; id: string } {
  const next = clone(doc)
  const id = tempId('W')
  next.walls.push({ id, start: roundPt(start), end: roundPt(end), thickness: Math.round(thickness), manual: true })
  return { doc: next, id }
}

export function openingDefaults(type: OpeningType): { width: number; height: number; sill: number } {
  if (type === 'window') return { width: 1500, height: 1500, sill: 900 }
  return { width: 900, height: 2100, sill: 0 }
}

/** 在墙上 t（沿墙距离）处加门窗；放不下或与已有洞口重叠时返回错误说明 */
export function addOpening(doc: PlanDoc, wallId: string, t: number, type: OpeningType): { doc: PlanDoc; id?: string; error?: string } {
  const w = doc.walls.find((x) => x.id === wallId)
  if (!w) return { doc, error: '没有这面墙' }
  const len = wallLength(w)
  const def = openingDefaults(type)
  const width = Math.min(def.width, Math.max(300, len - 100))
  const offset = Math.round(Math.min(Math.max(0, t - width / 2), len - width))
  const clash = doc.openings.find((o) => o.wall === wallId && offset < o.offset + o.width && o.offset < offset + width)
  if (clash) return { doc, error: `和 ${clash.id} 重叠，先挪开或删掉它` }
  const next = clone(doc)
  const id = tempId(type === 'window' ? 'C' : 'D')
  next.openings.push({ id, type, wall: wallId, offset, width: Math.round(width), height: def.height, sill: def.sill, style: type === 'door' ? 'swing' : undefined, manual: true })
  return { doc: next, id }
}

export function setOpeningType(o: POpening, type: OpeningType): POpening {
  if (o.type === type) return o
  const def = openingDefaults(type)
  const next: POpening = { ...o, type, manual: true }
  next.sill = type === 'window' ? (o.sill > 0 ? o.sill : def.sill) : 0
  next.height = type === 'window' ? (o.type === 'window' ? o.height : def.height) : o.type === 'window' ? def.height : o.height
  if (type === 'door') next.style = next.style ?? 'swing'
  delete next.inferred
  return next
}

export function addColumn(doc: PlanDoc, center: Pt, width: number, depth: number): { doc: PlanDoc; id: string } {
  const next = clone(doc)
  const id = tempId('K')
  next.columns = [...(next.columns ?? []), { id, center: roundPt(center), width, depth, manual: true }]
  return { doc: next, id }
}

export function addRoom(doc: PlanDoc, seed: Pt, name: string): { doc: PlanDoc; id: string } {
  const next = clone(doc)
  const id = tempId('R')
  next.rooms.push({ id, name, seed: roundPt(seed), polygon: [], manual: true })
  return { doc: next, id }
}

// ---------------------------------------------------------------------------
// 坡屋顶：人画轮廓和屋脊，坡面 / 斜脊 / 天沟 / 山墙由 plan_revise 算
// ---------------------------------------------------------------------------

export const ROOF_FORMS: Array<{ value: RoofForm; label: string; hint: string }> = [
  { value: 'hip', label: '四坡', hint: '每条檐口边都起坡，脊由几何算出' },
  { value: 'gable', label: '双坡', hint: '只沿屋脊方向起坡，两端是山墙' },
  { value: 'shed', label: '单坡', hint: '只有一条边起坡' }
]

/** 多边形面积（mm²，取绝对值） */
export function polygonArea(poly: Pt[]): number {
  let sum = 0
  for (let i = 0; i < poly.length; i += 1) {
    const a = poly[i]
    const b = poly[(i + 1) % poly.length]
    sum += a[0] * b[1] - b[0] * a[1]
  }
  return Math.abs(sum) / 2
}

/**
 * 轮廓 / 屋脊 / 坡度改了以后，上次算出来的坡面就作废了。
 * 不清掉的话画布上会留着一份对不上的投影，看着像已经算好了。
 */
export function clearRoofDerived(block: PRoof): void {
  delete block.faces
  delete block.creases
  delete block.gables
  delete block.ridge_line
  delete block.area_m2
}

export function addRoofBlock(doc: PlanDoc, outline: Pt[]): { doc: PlanDoc; id: string } {
  const next = clone(doc)
  const id = tempId('RF')
  const n = (next.roofs ?? []).length + 1
  next.roofs = [
    ...(next.roofs ?? []),
    {
      id,
      name: `屋面${n}`,
      outline: outline.map(roundPt),
      ridge: null,
      form: 'hip',
      pitch: 30,
      overhang: 600,
      manual: true
    }
  ]
  return { doc: next, id }
}

export function setRoofOutline(doc: PlanDoc, id: string, outline: Pt[]): PlanDoc {
  const next = clone(doc)
  const block = (next.roofs ?? []).find((b) => b.id === id)
  if (!block) return doc
  block.outline = outline.map(roundPt)
  block.manual = true
  clearRoofDerived(block)
  return next
}

export function setRoofRidge(doc: PlanDoc, id: string, ridge: Pt[] | null): PlanDoc {
  const next = clone(doc)
  const block = (next.roofs ?? []).find((b) => b.id === id)
  if (!block) return doc
  block.ridge = ridge && ridge.length >= 2 ? ridge.map(roundPt) : null
  block.manual = true
  clearRoofDerived(block)
  return next
}

export function moveRoofVertex(doc: PlanDoc, id: string, index: number, to: Pt): PlanDoc {
  const next = clone(doc)
  const block = (next.roofs ?? []).find((b) => b.id === id)
  if (!block || index < 0 || index >= block.outline.length) return doc
  block.outline[index] = roundPt(to)
  block.manual = true
  clearRoofDerived(block)
  return next
}

export function moveRoofRidgeEnd(doc: PlanDoc, id: string, end: 0 | 1, to: Pt): PlanDoc {
  const next = clone(doc)
  const block = (next.roofs ?? []).find((b) => b.id === id)
  if (!block || !block.ridge || !block.ridge[end]) return doc
  block.ridge[end] = roundPt(to)
  block.manual = true
  clearRoofDerived(block)
  return next
}


export function deleteSelection(doc: PlanDoc, sel: Selection): PlanDoc {
  const next = clone(doc)
  switch (sel.kind) {
    case 'wall':
      next.walls = next.walls.filter((w) => w.id !== sel.id)
      next.openings = next.openings.filter((o) => o.wall !== sel.id)
      break
    case 'opening':
      next.openings = next.openings.filter((o) => o.id !== sel.id)
      break
    case 'column':
      next.columns = (next.columns ?? []).filter((c) => c.id !== sel.id)
      break
    case 'room':
      next.rooms = next.rooms.filter((r) => r.id !== sel.id)
      break
    case 'stair':
      next.stairs = (next.stairs ?? []).filter((s) => s.id !== sel.id)
      break
    case 'railing':
      next.railings = (next.railings ?? []).filter((r) => r.id !== sel.id)
      break
    case 'roof':
      next.roofs = (next.roofs ?? []).filter((r) => r.id !== sel.id)
      break
    case 'site-step':
      if (next.site) next.site.steps = (next.site.steps ?? []).filter((x) => x.id !== sel.id)
      break
    case 'site-ramp':
      if (next.site) next.site.ramps = (next.site.ramps ?? []).filter((x) => x.id !== sel.id)
      break
    case 'site-canopy':
      if (next.site) next.site.canopies = (next.site.canopies ?? []).filter((x) => x.id !== sel.id)
      break
    case 'site-trim':
      if (next.site) next.site.trims = (next.site.trims ?? []).filter((x) => x.id !== sel.id)
      break
  }
  return next
}

export function exists(doc: PlanDoc, sel: Selection | null): boolean {
  if (!sel) return false
  switch (sel.kind) {
    case 'wall':
      return doc.walls.some((x) => x.id === sel.id)
    case 'opening':
      return doc.openings.some((x) => x.id === sel.id)
    case 'column':
      return (doc.columns ?? []).some((x) => x.id === sel.id)
    case 'room':
      return doc.rooms.some((x) => x.id === sel.id)
    case 'stair':
      return (doc.stairs ?? []).some((x) => x.id === sel.id)
    case 'railing':
      return (doc.railings ?? []).some((x) => x.id === sel.id)
    case 'roof':
      return (doc.roofs ?? []).some((x) => x.id === sel.id)
    case 'site-step':
      return (doc.site?.steps ?? []).some((x) => x.id === sel.id)
    case 'site-ramp':
      return (doc.site?.ramps ?? []).some((x) => x.id === sel.id)
    case 'site-canopy':
      return (doc.site?.canopies ?? []).some((x) => x.id === sel.id)
    case 'site-trim':
      return (doc.site?.trims ?? []).some((x) => x.id === sel.id)
  }
  return false
}

/** 统计改动：按 id 对比审核前后（给底栏「已改 N 处」用，与 plan_revise 的修订记录口径一致） */
export function countChanges(base: PlanDoc, doc: PlanDoc): number {
  let n = 0
  if (Math.round(base.storey?.height ?? 2800) !== Math.round(doc.storey?.height ?? 2800)) n += 1
  if (Math.round(base.site?.ground_elevation ?? 0) !== Math.round(doc.site?.ground_elevation ?? 0)) n += 1
  const pairs: Array<[Array<{ id: string }>, Array<{ id: string }>]> = [
    [base.walls, doc.walls],
    [base.openings, doc.openings],
    [base.columns ?? [], doc.columns ?? []],
    [base.rooms, doc.rooms],
    [base.stairs ?? [], doc.stairs ?? []],
    [base.railings ?? [], doc.railings ?? []],
    [base.roofs ?? [], doc.roofs ?? []],
    [base.site?.steps ?? [], doc.site?.steps ?? []],
    [base.site?.ramps ?? [], doc.site?.ramps ?? []],
    [base.site?.canopies ?? [], doc.site?.canopies ?? []],
    [base.site?.trims ?? [], doc.site?.trims ?? []]
  ]
  for (const [a, b] of pairs) {
    const ma = new Map(a.map((x) => [x.id, JSON.stringify(x)]))
    const mb = new Map(b.map((x) => [x.id, JSON.stringify(x)]))
    for (const [id, v] of mb) if (ma.get(id) !== v) n += 1
    for (const id of ma.keys()) if (!mb.has(id)) n += 1
  }
  return n
}
