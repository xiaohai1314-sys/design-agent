import { describe, expect, it } from 'vitest'
import type { CadEntity, CadSnapPoint } from '../src/shared/ipc'
import {
  buildSegmentGrid,
  buildSnapPointGrid,
  nearestSnapPoint,
  pickCellSize,
  segmentsNear
} from '../src/renderer/src/components/cadSnapIndex'

/**
 * 空间索引必须与「全量遍历」等价——否则捕捉手感会在大图上悄悄变差。
 * 这里用固定种子随机数据做对拍，覆盖半径内/外、同距、层过滤与跨格线段。
 */

const lcg = (seed: number) => () => {
  seed = (seed * 1664525 + 1013904223) % 4294967296
  return seed / 4294967296
}

const rand = lcg(20261209)

const makePoints = (n: number): CadSnapPoint[] =>
  Array.from({ length: n }, (_, i) => ({
    x: rand() * 10000,
    y: rand() * 8000,
    kind: (['endpoint', 'midpoint', 'center'] as const)[i % 3],
    layer: `L${i % 5}`
  }))

/** 暴力参照：与改造前的实现逐字同义 */
const bruteNearest = (
  points: CadSnapPoint[],
  x: number,
  y: number,
  maxDist: number,
  isVisible?: (layer: string) => boolean
): CadSnapPoint | null => {
  let best: CadSnapPoint | null = null
  let bestSq = maxDist * maxDist
  for (const sp of points) {
    if (isVisible && !isVisible(sp.layer)) continue
    const d2 = (sp.x - x) ** 2 + (sp.y - y) ** 2
    if (d2 < bestSq) {
      bestSq = d2
      best = sp
    }
  }
  return best
}

describe('pickCellSize', () => {
  it('范围越大格越大，零范围给安全值', () => {
    expect(pickCellSize(0)).toBe(1)
    expect(pickCellSize(6400)).toBe(100)
    expect(pickCellSize(6400, 32)).toBe(200)
  })
})

describe('nearestSnapPoint 与全量遍历对拍', () => {
  const points = makePoints(3000)
  const grid = buildSnapPointGrid(points)

  it('200 次随机查询结果完全一致', () => {
    for (let i = 0; i < 200; i++) {
      const x = rand() * 10000
      const y = rand() * 8000
      const maxDist = 5 + rand() * 60
      const fast = nearestSnapPoint(grid, x, y, maxDist)
      const slow = bruteNearest(points, x, y, maxDist)
      expect(fast).toEqual(slow)
    }
  })

  it('层过滤后仍与暴力结果一致', () => {
    const visible = (layer: string): boolean => layer !== 'L2'
    for (let i = 0; i < 80; i++) {
      const x = rand() * 10000
      const y = rand() * 8000
      const maxDist = 20 + rand() * 40
      expect(nearestSnapPoint(grid, x, y, maxDist, visible)).toEqual(
        bruteNearest(points, x, y, maxDist, visible)
      )
    }
  })

  it('半径外返回 null，非法半径也返回 null', () => {
    expect(nearestSnapPoint(grid, -50000, -50000, 10)).toBeNull()
    expect(nearestSnapPoint(grid, 100, 100, 0)).toBeNull()
    expect(nearestSnapPoint(grid, 100, 100, Number.NaN)).toBeNull()
  })

  it('空数据不抛错', () => {
    const empty = buildSnapPointGrid([])
    expect(nearestSnapPoint(empty, 0, 0, 10)).toBeNull()
  })

  it('同距时取原始顺序靠前者（与暴力一致）', () => {
    const pair: CadSnapPoint[] = [
      { x: 0, y: 10, kind: 'endpoint', layer: 'A' },
      { x: 10, y: 0, kind: 'endpoint', layer: 'A' }
    ]
    const g = buildSnapPointGrid(pair)
    expect(nearestSnapPoint(g, 0, 0, 20)).toEqual(bruteNearest(pair, 0, 0, 20))
    expect(nearestSnapPoint(g, 0, 0, 20)?.x).toBe(0)
  })
})

describe('segmentsNear', () => {
  const entities: CadEntity[] = [
    {
      kind: 'polyline',
      layer: 'WALL',
      closed: false,
      pts: [
        [0, 0],
        [1000, 0],
        [1000, 1000]
      ]
    },
    {
      kind: 'polyline',
      layer: 'HIDDEN',
      closed: false,
      pts: [
        [0, 2000],
        [1000, 2000]
      ]
    },
    { kind: 'circle', layer: 'WALL', center: [0, 0], r: 10, color: undefined } as never
  ]

  it('只返回查询框附近的折线段，且不含圆', () => {
    const grid = buildSegmentGrid(entities)
    const near = segmentsNear(grid, 500, 10, 50)
    expect(near).toHaveLength(1)
    expect(near[0].layer).toBe('WALL')
    expect(near[0].seg).toBe(0)
  })

  it('跨格长线段也能命中（注册到覆盖的所有格）', () => {
    const grid = buildSegmentGrid(entities)
    const near = segmentsNear(grid, 500, 0, 20)
    expect(near.some((s) => s.a[0] === 0 && s.b[0] === 1000)).toBe(true)
  })

  it('层过滤生效', () => {
    const grid = buildSegmentGrid(entities)
    const near = segmentsNear(grid, 500, 2000, 50, (layer) => layer !== 'HIDDEN')
    expect(near).toEqual([])
  })

  it('半径外返回空，空数据不抛错', () => {
    const grid = buildSegmentGrid(entities)
    expect(segmentsNear(grid, 99999, 99999, 10)).toEqual([])
    expect(segmentsNear(buildSegmentGrid([]), 0, 0, 10)).toEqual([])
  })
})
