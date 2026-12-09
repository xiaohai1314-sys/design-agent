import type { CadEntity, CadFrame } from '@shared/ipc'
import { applyAffine, insertAffine, mulAffine, type Affine } from './cadAffine'

/** 图框/标题栏的常见命名（图层或块名）；仅用于识别「图幅」跳转目标，不参与几何计算 */
const FRAME_NAME_RE = /图框|图幅|标题栏|图签|title|frame|border/i

/** 与 cadParse 的 RawInsert / RawBlock 结构一致（只取图幅识别需要的字段） */
export interface FrameInsert {
  block: string
  layer: string
  x: number
  y: number
  sx: number
  sy: number
  rot: number
}

export interface FrameBlock {
  name: string
  baseX: number
  baseY: number
  entities: CadEntity[]
  inserts: FrameInsert[]
}

interface Box {
  x0: number
  y0: number
  x1: number
  y1: number
}

const IDENTITY: Affine = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }

/**
 * 图幅识别：优先取「图框/标题栏」图层上的闭合多段线，其次取同名块的插入范围。
 * 只用于视口跳转，不参与面积或算量；最多返回 12 个，按面积从大到小。
 */
export function detectCadFrames(
  expanded: CadEntity[],
  topInserts: FrameInsert[],
  blocks: ReadonlyMap<string, FrameBlock>
): CadFrame[] {
  const frames: CadFrame[] = []
  const seen = new Set<string>()
  const push = (name: string, x0: number, y0: number, x1: number, y1: number): void => {
    if (![x0, y0, x1, y1].every((v) => Number.isFinite(v))) return
    if (x1 - x0 <= 0 || y1 - y0 <= 0) return
    const key = `${Math.round(x0)}:${Math.round(y0)}:${Math.round(x1)}:${Math.round(y1)}`
    if (seen.has(key)) return
    seen.add(key)
    frames.push({ name, minX: x0, minY: y0, maxX: x1, maxY: y1 })
  }

  for (const ent of expanded) {
    if (ent.kind !== 'polyline' || !ent.closed || ent.pts.length < 4) continue
    if (!FRAME_NAME_RE.test(ent.layer)) continue
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity
    for (const [x, y] of ent.pts) {
      if (x < x0) x0 = x
      if (y < y0) y0 = y
      if (x > x1) x1 = x
      if (y > y1) y1 = y
    }
    push(ent.layer, x0, y0, x1, y1)
  }

  for (const ins of topInserts) {
    if (!FRAME_NAME_RE.test(ins.block)) continue
    const box = blockBBoxOf(ins, 0, IDENTITY, new Set(), blocks)
    if (box) push(ins.block, box.x0, box.y0, box.x1, box.y1)
  }

  frames.sort(
    (a, b) => (b.maxX - b.minX) * (b.maxY - b.minY) - (a.maxX - a.minX) * (a.maxY - a.minY)
  )
  return frames.slice(0, 12)
}

function blockBBoxOf(
  ins: FrameInsert,
  depth: number,
  parent: Affine,
  visiting: Set<string>,
  blocks: ReadonlyMap<string, FrameBlock>
): Box | null {
  if (depth > 6 || visiting.has(ins.block)) return null
  const blk = blocks.get(ins.block)
  if (!blk) return null
  visiting.add(ins.block)
  const m = mulAffine(parent, insertAffine(ins, blk.baseX, blk.baseY))
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity
  const extend = (x: number, y: number): void => {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return
    if (x < x0) x0 = x
    if (y < y0) y0 = y
    if (x > x1) x1 = x
    if (y > y1) y1 = y
  }
  for (const ent of blk.entities) {
    if (ent.kind === 'polyline') {
      for (const [px, py] of ent.pts) extend(...applyAffine(m, px, py))
    } else if (ent.kind === 'circle' || ent.kind === 'arc') {
      const [cx, cy] = applyAffine(m, ent.cx, ent.cy)
      const r = ent.r * Math.max(Math.hypot(m.a, m.b), Math.hypot(m.c, m.d))
      extend(cx - r, cy - r)
      extend(cx + r, cy + r)
    } else if (ent.kind === 'text') {
      extend(...applyAffine(m, ent.x, ent.y))
    }
  }
  for (const nested of blk.inserts) {
    const child = blockBBoxOf(nested, depth + 1, m, visiting, blocks)
    if (!child) continue
    extend(child.x0, child.y0)
    extend(child.x1, child.y1)
  }
  visiting.delete(ins.block)
  return Number.isFinite(x0) ? { x0, y0, x1, y1 } : null
}

/** INSERT 引用了但文件里没有定义的块：多半是未加载的外部参照，必须显式告知而不是静默少画 */
export function findUnresolvedBlocks(
  topInserts: FrameInsert[],
  blocks: ReadonlyMap<string, FrameBlock>,
  maxDepth: number
): string[] {
  const unresolved = new Set<string>()
  const scan = (list: FrameInsert[], depth: number, visiting: Set<string>): void => {
    if (depth > maxDepth) return
    for (const ins of list) {
      if (ins.block.startsWith('*')) continue
      const blk = blocks.get(ins.block)
      if (!blk) {
        unresolved.add(ins.block)
        continue
      }
      if (visiting.has(ins.block)) continue
      visiting.add(ins.block)
      scan(blk.inserts, depth + 1, visiting)
      visiting.delete(ins.block)
    }
  }
  scan(topInserts, 0, new Set())
  return [...unresolved]
}
