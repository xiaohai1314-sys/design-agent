// 平面几何：向量运算、墙/洞口/房间的几何推导与吸附。数据模型与修改操作在
// planReviewModel.ts（它 re-export 这里的全部导出，现有 import 路径不变）。
import type { POpening, PlanDoc, PRoom, PWall, Pt } from './planReviewModel'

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
