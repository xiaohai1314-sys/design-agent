/**
 * 参考图 4 线定标器（建模精度 P2-2）的纯几何交互 helper：视图变换、
 * 亚像素坐标换算、灭点/地平线实时校验。无 React 依赖，可单测；
 * 视图组件见 ReferenceImageCalibrator.tsx。
 */

export interface Pt {
  x: number
  y: number
}

export interface Line {
  a: Pt
  b: Pt
}

/** 视图状态：屏幕像素 ↔ 图像像素 的平移缩放（scale 为屏幕/图像比） */
export interface ViewState {
  /** 平移（屏幕像素） */
  panX: number
  panY: number
  /** 缩放（屏幕像素 / 图像像素） */
  scale: number
}

export function imageToScreen(p: Pt, view: ViewState): Pt {
  return { x: p.x * view.scale + view.panX, y: p.y * view.scale + view.panY }
}

export function screenToImage(p: Pt, view: ViewState): Pt {
  return { x: (p.x - view.panX) / view.scale, y: (p.y - view.panY) / view.scale }
}

/**
 * 初始视图：图像适配容器（contain），居中。留 pad 像素边距。
 */
export function fitView(
  imageW: number,
  imageH: number,
  containerW: number,
  containerH: number,
  pad = 24
): ViewState {
  if (!(imageW > 0) || !(imageH > 0) || !(containerW > 0) || !(containerH > 0)) {
    return { panX: 0, panY: 0, scale: 1 }
  }
  const scale = Math.min(
    (containerW - pad * 2) / imageW,
    (containerH - pad * 2) / imageH
  )
  const s = Math.max(scale, 0.01)
  return {
    panX: (containerW - imageW * s) / 2,
    panY: (containerH - imageH * s) / 2,
    scale: s
  }
}

/** 滚轮缩放：以屏幕点 anchor 为中心保持该点图像坐标不变 */
export function zoomAt(view: ViewState, anchorScreen: Pt, factor: number): ViewState {
  const scale = Math.min(Math.max(view.scale * factor, 0.01), 64)
  const img = screenToImage(anchorScreen, view)
  return {
    scale,
    panX: anchorScreen.x - img.x * scale,
    panY: anchorScreen.y - img.y * scale
  }
}

/** 拖拽平移 */
export function panBy(view: ViewState, dx: number, dy: number): ViewState {
  return { ...view, panX: view.panX + dx, panY: view.panY + dy }
}

/** 两条直线的交点（灭点）；近乎平行返回 null */
export function lineIntersection(l1: Line, l2: Line): Pt | null {
  const d1x = l1.b.x - l1.a.x
  const d1y = l1.b.y - l1.a.y
  const d2x = l2.b.x - l2.a.x
  const d2y = l2.b.y - l2.a.y
  const denom = d1x * d2y - d1y * d2x
  const len = Math.hypot(d1x, d1y) * Math.hypot(d2x, d2y)
  if (len === 0 || Math.abs(denom) / len < 1e-9) return null
  const t = ((l2.a.x - l1.a.x) * d2y - (l2.a.y - l1.a.y) * d2x) / denom
  return { x: l1.a.x + t * d1x, y: l1.a.y + t * d1y }
}

/** 地平线（两灭点连线）在 x 处的 y；竖直地平线返回 null */
export function horizonLineYAt(vp1: Pt, vp2: Pt, x: number): number | null {
  const dx = vp2.x - vp1.x
  if (Math.abs(dx) < 1e-9) return null
  return vp1.y + ((x - vp1.x) * (vp2.y - vp1.y)) / dx
}

/** 线段上的最近点（拖拽吸附用） */
export function closestPointOnSegment(p: Pt, l: Line): Pt {
  const dx = l.b.x - l.a.x
  const dy = l.b.y - l.a.y
  const len2 = dx * dx + dy * dy
  if (len2 < 1e-12) return l.a
  const t = Math.min(Math.max(((p.x - l.a.x) * dx + (p.y - l.a.y) * dy) / len2, 0), 1)
  return { x: l.a.x + t * dx, y: l.a.y + t * dy }
}

/** 点到线段的像素距离（命中检测用） */
export function distanceToSegment(p: Pt, l: Line): number {
  const q = closestPointOnSegment(p, l)
  return Math.hypot(p.x - q.x, p.y - q.y)
}

export type CalibRole = 'x1' | 'x2' | 'y1' | 'y2' | 'known'

/** 4 线定标状态：X/Y 方向各两条 + 已知长度线段 + 可选竖直参考线（俯仰拍检测） */
export interface CalibLines {
  x1: Line
  x2: Line
  y1: Line
  y2: Line
  known: Line
  /** 可选：≥2 条竖直参考线（门窗边/墙角）才做竖向汇聚检测 */
  verticalSegments?: Line[]
}

export const CALIB_LINE_ORDER: CalibRole[] = ['x1', 'x2', 'y1', 'y2', 'known']

export const CALIB_LINE_LABELS: Record<CalibRole, string> = {
  x1: 'X 方向线 1（如屋檐）',
  x2: 'X 方向线 2（如窗台）',
  y1: 'Y 方向线 1（如侧檐）',
  y2: 'Y 方向线 2（如勒脚）',
  known: '已知长度线段'
}

/** 全部 5 条线就位才可定标 */
export function linesComplete(lines: Partial<CalibLines>): lines is CalibLines {
  return CALIB_LINE_ORDER.every((k) => {
    const l = lines[k]
    return !!l && Math.hypot(l.b.x - l.a.x, l.b.y - l.a.y) > 1e-6
  })
}

/** 实时校验结果：灭点、地平线样本与三点透视警告 */
export interface LiveCheck {
  vpX: Pt | null
  vpY: Pt | null
  /** 地平线在画面左右边缘与中心的 y（vpX/vpY 都有时） */
  horizon: Array<Pt> | null
  /** 竖直线段横向偏斜警告（接近三点透视） */
  verticalWarning: string | null
  /** 平行线近乎平行的警告 */
  parallelWarning: string | null
}

export function liveCheck(lines: CalibLines, imageW: number, imageH: number): LiveCheck {
  const vpX = lineIntersection(lines.x1, lines.x2)
  const vpY = lineIntersection(lines.y1, lines.y2)
  let horizon: Array<Pt> | null = null
  if (vpX && vpY) {
    const samples: Array<Pt> = []
    for (const x of [0, imageW / 2, imageW]) {
      const y = horizonLineYAt(vpX, vpY, x)
      if (y !== null && Number.isFinite(y)) samples.push({ x, y })
    }
    horizon = samples.length > 0 ? samples : null
  }
  // 竖直偏斜：known 线当作竖直参考不合适——这里只看 X/Y 线与画面轴的夹角是否过小
  let verticalWarning: string | null = null
  // 竖向汇聚检测只针对可选的竖直参考线（门窗边/墙角等竖直线段），由调用方
  // 传 segments；y1/y2 本身是水平进深线，拿它们的横向偏斜判断会把正常
  // 水平测线误报成「竖向汇聚」。
  const vertical = lines.verticalSegments
  if (vertical && vertical.length >= 2) {
    const converged = vertical.filter((s) => {
      const dx = Math.abs(s.b.x - s.a.x)
      const dy = Math.abs(s.b.y - s.a.y)
      return dy > 1e-6 && dx / dy > 0.12
    }).length
    if (converged >= 2) {
      verticalWarning = '竖直参考线明显偏斜：可能存在竖向汇聚（俯仰拍），定标会按回退焦距处理'
    }
  }
  let parallelWarning: string | null = null
  if (!vpX) parallelWarning = 'X 方向两条线近乎平行：灭点在画外极远处或标线有误（单点透视可改用盒体估计路径）'
  if (!vpY && !parallelWarning) parallelWarning = 'Y 方向两条线近乎平行：灭点不可用，请重新标线'
  return { vpX, vpY, horizon, verticalWarning, parallelWarning }
}
