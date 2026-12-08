import type { CadEntity, CadSnapPoint } from '@shared/ipc'

/**
 * CAD 捕捉点/线段的空间索引（均匀网格）。
 *
 * 背景：大图（数万捕捉点、上万折线段）下，鼠标每次移动都全量扫描，
 * 命中判定从 O(N) 退化到不可用。这里按均匀网格分桶，查询只扫光标周围若干格，
 * 结果与「全量遍历 + 取最近」**完全等价**（含同距时取原始顺序靠前者）。
 *
 * cellSize 由数据范围决定（与缩放无关），缩放只影响查询半径换算出的格数，
 * 因此缩放时无需重建索引。
 */

export interface SnapPointGrid {
  points: CadSnapPoint[]
  cellSize: number
  cells: Map<string, number[]>
}

export interface SegmentRef {
  entity: number
  seg: number
  a: [number, number]
  b: [number, number]
  layer: string
}

export interface SegmentGrid {
  segments: SegmentRef[]
  cellSize: number
  cells: Map<string, number[]>
  /** 每段包围盒，查询时二次过滤，避免整段被桶边界放大 */
  bboxes: Array<[number, number, number, number]>
}

const DEFAULT_CELL_DIVISIONS = 64
const MIN_CELL_SIZE = 1e-6

const key = (cx: number, cy: number): string => `${cx}:${cy}`

const cellOf = (v: number, size: number): number => Math.floor(v / size)

/** 依据坐标范围给出网格尺寸：范围越大格子越多，但总格数有上限 */
export function pickCellSize(extent: number, divisions = DEFAULT_CELL_DIVISIONS): number {
  if (!Number.isFinite(extent) || extent <= 0) return 1
  return Math.max(MIN_CELL_SIZE, extent / divisions)
}

export function buildSnapPointGrid(
  points: readonly CadSnapPoint[],
  cellSize?: number
): SnapPointGrid {
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const p of points) {
    if (p.x < minX) minX = p.x
    if (p.x > maxX) maxX = p.x
    if (p.y < minY) minY = p.y
    if (p.y > maxY) maxY = p.y
  }
  const extent = Number.isFinite(minX) ? Math.max(maxX - minX, maxY - minY) : 0
  const size = cellSize && cellSize > 0 ? cellSize : pickCellSize(extent)
  const cells = new Map<string, number[]>()
  points.forEach((p, i) => {
    const k = key(cellOf(p.x, size), cellOf(p.y, size))
    const bucket = cells.get(k)
    if (bucket) bucket.push(i)
    else cells.set(k, [i])
  })
  return { points: [...points], cellSize: size, cells }
}

/**
 * 取 (x,y) 半径 maxDist 内最近的捕捉点。
 * 与全量遍历等价：同距时返回索引更小者（原始顺序靠前）。
 */
export function nearestSnapPoint(
  grid: SnapPointGrid,
  x: number,
  y: number,
  maxDist: number,
  isVisible?: (layer: string) => boolean
): CadSnapPoint | null {
  if (!(maxDist > 0) || grid.points.length === 0) return null
  const maxDistSq = maxDist * maxDist
  const size = grid.cellSize
  const cx0 = cellOf(x - maxDist, size)
  const cx1 = cellOf(x + maxDist, size)
  const cy0 = cellOf(y - maxDist, size)
  const cy1 = cellOf(y + maxDist, size)
  // 先收集候选再按原始索引升序比较：保证「同距取靠前者」与全量遍历完全一致
  const candidates = new Set<number>()
  for (let cx = cx0; cx <= cx1; cx++) {
    for (let cy = cy0; cy <= cy1; cy++) {
      const bucket = grid.cells.get(key(cx, cy))
      if (!bucket) continue
      for (const idx of bucket) candidates.add(idx)
    }
  }
  if (candidates.size === 0) return null
  let bestIdx = -1
  let bestSq = maxDistSq
  for (const idx of [...candidates].sort((a, b) => a - b)) {
    const sp = grid.points[idx]
    if (isVisible && !isVisible(sp.layer)) continue
    const dx = sp.x - x
    const dy = sp.y - y
    const d2 = dx * dx + dy * dy
    if (d2 < bestSq) {
      bestSq = d2
      bestIdx = idx
    }
  }
  return bestIdx >= 0 ? grid.points[bestIdx] : null
}

/** 折线按段拆解建索引（圆/弧/文字不参与捕捉线段） */
export function buildSegmentGrid(
  entities: readonly CadEntity[],
  cellSize?: number
): SegmentGrid {
  const segments: SegmentRef[] = []
  const bboxes: Array<[number, number, number, number]> = []
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  entities.forEach((ent, entityIdx) => {
    if (ent.kind !== 'polyline') return
    for (let i = 0; i + 1 < ent.pts.length; i++) {
      const a = ent.pts[i]
      const b = ent.pts[i + 1]
      segments.push({ entity: entityIdx, seg: i, a, b, layer: ent.layer })
      const bx0 = Math.min(a[0], b[0])
      const bx1 = Math.max(a[0], b[0])
      const by0 = Math.min(a[1], b[1])
      const by1 = Math.max(a[1], b[1])
      bboxes.push([bx0, by0, bx1, by1])
      if (bx0 < minX) minX = bx0
      if (bx1 > maxX) maxX = bx1
      if (by0 < minY) minY = by0
      if (by1 > maxY) maxY = by1
    }
  })
  const extent = Number.isFinite(minX) ? Math.max(maxX - minX, maxY - minY) : 0
  const size = cellSize && cellSize > 0 ? cellSize : pickCellSize(extent)
  const cells = new Map<string, number[]>()
  bboxes.forEach((bb, i) => {
    // 段跨越多格时注册到所有覆盖格，查询才不漏
    const cx0 = cellOf(bb[0], size)
    const cx1 = cellOf(bb[2], size)
    const cy0 = cellOf(bb[1], size)
    const cy1 = cellOf(bb[3], size)
    for (let cx = cx0; cx <= cx1; cx++) {
      for (let cy = cy0; cy <= cy1; cy++) {
        const k = key(cx, cy)
        const bucket = cells.get(k)
        if (bucket) bucket.push(i)
        else cells.set(k, [i])
      }
    }
  })
  return { segments, cellSize: size, cells, bboxes }
}

/** 取查询方框附近的线段（去重，按原始顺序返回） */
export function segmentsNear(
  grid: SegmentGrid,
  x: number,
  y: number,
  radius: number,
  isVisible?: (layer: string) => boolean
): SegmentRef[] {
  if (!(radius > 0) || grid.segments.length === 0) return []
  const size = grid.cellSize
  const cx0 = cellOf(x - radius, size)
  const cx1 = cellOf(x + radius, size)
  const cy0 = cellOf(y - radius, size)
  const cy1 = cellOf(y + radius, size)
  const hit = new Set<number>()
  for (let cx = cx0; cx <= cx1; cx++) {
    for (let cy = cy0; cy <= cy1; cy++) {
      const bucket = grid.cells.get(key(cx, cy))
      if (!bucket) continue
      for (const idx of bucket) hit.add(idx)
    }
  }
  const result: SegmentRef[] = []
  for (const idx of [...hit].sort((a, b) => a - b)) {
    const seg = grid.segments[idx]
    if (isVisible && !isVisible(seg.layer)) continue
    const bb = grid.bboxes[idx]
    // 包围盒与查询方框不相交则跳过（桶是方形的，会带进邻格无关段）
    if (bb[2] < x - radius || bb[0] > x + radius || bb[3] < y - radius || bb[1] > y + radius) continue
    result.push(seg)
  }
  return result
}
