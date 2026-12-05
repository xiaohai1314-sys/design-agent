/**
 * 透视定标纯几何（建模真实度第 3 项：单图反推补信息管线 · 第一步）。
 *
 * 从参考图上的标注反算尺寸：两组平行线 → 灭点 → 地平线；一条已知真实长度
 * 的线段 → 该平面上的毫米/像素比例；正面 + 背面竖边高差 → 进深估计。
 * 全部纯函数、无 IO，单测见 tests/perspectiveCalib.test.ts。
 *
 * 诚实口径：单图反推是估算不是测量。estimateBoxFromFrontFace 的前提
 * （正面近似平行于像平面、顶面为水平矩形）在 assumptions 里逐条写明，
 * 调用方（技能流程）必须把定标结果连同 assumptions 一起写进依据包，
 * 建模时按估算用、关键尺寸仍以用户给定值为准并用第 1 项断言复核。
 */

export interface ImagePoint {
  x: number
  y: number
}

export interface ImageLine {
  a: ImagePoint
  b: ImagePoint
}

export interface BoxEstimate {
  /** 正面平面比例（毫米/像素） */
  scaleFrontMmPerPx: number
  /** 背面平面比例（毫米/像素，由同一真实高度在背面显得更矮反推） */
  scaleBackMmPerPx: number
  /** 估计总高（毫米） */
  estHeightMm: number
  /** 估计进深（毫米） */
  estDepthMm: number
  /** 本次估计成立的前提（写进依据包，不许丢） */
  assumptions: string[]
}

/** 两条直线求交点（灭点）；近似平行返回 null */
export function intersectLines(l1: ImageLine, l2: ImageLine): ImagePoint | null {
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

/** 一组平行线（两条）的灭点 */
export function vanishingPoint(lineA: ImageLine, lineB: ImageLine): ImagePoint | null {
  return intersectLines(lineA, lineB)
}

/** 地平线 = 两灭点连线；在给定 x 处的地平线 y（竖线时返回 null） */
export function horizonYAt(vp1: ImagePoint, vp2: ImagePoint, x: number): number | null {
  const dx = vp2.x - vp1.x
  if (Math.abs(dx) < 1e-9) return null
  return vp1.y + ((x - vp1.x) * (vp2.y - vp1.y)) / dx
}

/**
 * 相机是否近似水平：地平线在画面高度中线附近（偏移 < 高度的 8%）视为水平拍摄，
 * 水平拍摄时竖直方向的比例关系更可信，置信度可上调一档。
 */
export function isLevelCamera(
  vp1: ImagePoint,
  vp2: ImagePoint,
  imageWidth: number,
  imageHeight: number
): boolean {
  const y = horizonYAt(vp1, vp2, imageWidth / 2)
  if (y == null) return false
  return Math.abs(y - imageHeight / 2) / imageHeight < 0.08
}

/** 已知真实长度 → 该平面比例（毫米/像素）；像素长 ≤0 返回 null */
export function scaleFromKnownLength(knownMm: number, pixelLength: number): number | null {
  if (!(pixelLength > 0) || !(knownMm > 0)) return null
  return knownMm / pixelLength
}

/** 两点像素距离 */
export function pixelDistance(a: ImagePoint, b: ImagePoint): number {
  return Math.hypot(b.x - a.x, b.y - a.y)
}

/**
 * 盒体三维估计：给定正面宽（像素 + 真实毫米）、正面高（像素）、背面竖边高
 * （像素，与正面同为一条真实等高竖边的成像）、顶面退缩边的水平投影（像素）。
 *
 * 原理：正面比例 sF = 真实宽 / 正面宽(px)；总高 = 正面高(px) × sF；
 * 背面同高竖边成像更矮 → 背面比例 sB = 总高 / 背面高(px)（sB > sF）；
 * 进深 ≈ 退缩边水平投影 × (sF + sB) / 2（沿退缩方向比例由 sF 线性变到 sB）。
 */
export function estimateBoxFromFrontFace(input: {
  frontWidthPx: number
  frontHeightPx: number
  backHeightPx: number
  recedingDxPx: number
  knownWidthMm: number
}): BoxEstimate | null {
  const { frontWidthPx, frontHeightPx, backHeightPx, recedingDxPx, knownWidthMm } = input
  if (
    !(frontWidthPx > 0) ||
    !(frontHeightPx > 0) ||
    !(backHeightPx > 0) ||
    !(knownWidthMm > 0) ||
    recedingDxPx < 0
  ) {
    return null
  }
  const scaleFront = knownWidthMm / frontWidthPx
  const estHeight = frontHeightPx * scaleFront
  const scaleBack = estHeight / backHeightPx
  const estDepth = recedingDxPx * ((scaleFront + scaleBack) / 2)
  return {
    scaleFrontMmPerPx: round2(scaleFront),
    scaleBackMmPerPx: round2(scaleBack),
    estHeightMm: Math.round(estHeight),
    estDepthMm: Math.round(estDepth),
    assumptions: [
      '正面近似平行于像平面（正立面/正视角拍摄），正面比例按已知宽度直算',
      '主体是盒体：顶面水平、背面与正面平行且等高',
      '进深按退缩方向比例线性插值估算，斜面/曲面不适用',
      '结果是估算值：关键尺寸以用户给定为准，建模后必须跑尺寸断言复核'
    ]
  }
}

function round2(v: number): number {
  return Math.round(v * 100) / 100
}
