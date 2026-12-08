import { describe, expect, it } from 'vitest'
import {
  addOpening,
  openingEnds,
  openingPolyline,
  pointAtWallOffset,
  projectOnWall,
  wallLength,
  wallPolyline,
  type POpening,
  type PWall,
  type PlanDoc
} from '../src/renderer/src/components/planReviewModel'

/**
 * 弧形墙上的门窗定位：offset 是**弧长**（与 wallLength / plan.json 一致）。
 * 改造前 openingEnds / projectOnWall 用弦方向，门窗会被画到墙外——这里锁死口径。
 */

const R = 3000
const straight: PWall = { id: 'w1', start: [0, 0], end: [5000, 0], thickness: 200 }
/** 四分之一圆：圆心 (0,0)，半径 3000，从 0° 到 90°（逆时针） */
const arc: PWall = {
  id: 'w2',
  start: [R, 0],
  end: [0, R],
  thickness: 200,
  curve: { center: [0, 0], radius: R, start_angle: 0, end_angle: 90, direction: 1 }
}

const door: POpening = { id: 'D1', type: 'door', wall: 'w2', offset: 1000, width: 900, height: 2100, sill: 0 }

const close = (a: number, b: number, tol = 1e-6): boolean => Math.abs(a - b) <= tol
const onCircle = (p: [number, number]): boolean => close(Math.hypot(p[0], p[1]), R, 1e-6)

describe('wallLength 口径', () => {
  it('弧形墙按弧长而非弦长', () => {
    expect(wallLength(arc)).toBeCloseTo((Math.PI / 2) * R, 6)
    expect(wallLength(straight)).toBe(5000)
  })
})

describe('pointAtWallOffset', () => {
  it('直线墙沿方向向量取点', () => {
    expect(pointAtWallOffset(straight, 1200)).toEqual([1200, 0])
  })

  it('弧形墙按弧长换算角度，落点必须在圆上', () => {
    const p = pointAtWallOffset(arc, 1000)
    expect(onCircle(p)).toBe(true)
    // 弧长 1000 / 半径 3000 ≈ 0.333 rad
    expect(Math.atan2(p[1], p[0])).toBeCloseTo(1000 / R, 9)
  })

  it('弧长取到末端时回到墙的终点', () => {
    const end = pointAtWallOffset(arc, wallLength(arc))
    expect(end[0]).toBeCloseTo(0, 6)
    expect(end[1]).toBeCloseTo(R, 6)
  })

  it('顺时针（direction=-1）沿反方向推进', () => {
    const cw: PWall = {
      ...arc,
      curve: { center: [0, 0], radius: R, start_angle: 90, end_angle: 0, direction: -1 }
    }
    const p = pointAtWallOffset(cw, 1000)
    expect(Math.atan2(p[1], p[0])).toBeCloseTo(Math.PI / 2 - 1000 / R, 9)
  })
})

describe('openingEnds（弧形墙不再飘到墙外）', () => {
  it('两个端点都落在圆弧上，且间隔等于门宽（弧长）', () => {
    const [a, b] = openingEnds(door, arc)
    expect(onCircle(a)).toBe(true)
    expect(onCircle(b)).toBe(true)
    const angA = Math.atan2(a[1], a[0])
    const angB = Math.atan2(b[1], b[0])
    expect((angB - angA) * R).toBeCloseTo(door.width, 6)
  })

  it('直线墙行为不变', () => {
    const flat: POpening = { ...door, wall: 'w1', offset: 500, width: 900 }
    expect(openingEnds(flat, straight)).toEqual([
      [500, 0],
      [1400, 0]
    ])
  })
})

describe('openingPolyline', () => {
  it('弧形墙采样出多个点且都在弧上', () => {
    const pts = openingPolyline(door, arc)
    expect(pts.length).toBeGreaterThan(2)
    expect(pts.every(onCircle)).toBe(true)
  })

  it('直线墙只返回两端点', () => {
    const flat: POpening = { ...door, wall: 'w1' }
    expect(openingPolyline(flat, straight)).toHaveLength(2)
  })
})

describe('projectOnWall（拖拽用弧长参数）', () => {
  it('弧上一点投影回来，弧长与垂距都对', () => {
    const p = pointAtWallOffset(arc, 1500)
    const res = projectOnWall(p, arc)
    expect(res.t).toBeCloseTo(1500, 6)
    expect(res.off).toBeCloseTo(0, 6)
  })

  it('偏离中心线的点给出垂距（半径差）', () => {
    const res = projectOnWall([R + 120, 0], arc)
    expect(res.t).toBeCloseTo(0, 6)
    expect(res.off).toBeCloseTo(120, 6)
  })

  it('跨过 0° 的点按整圈归一（不返回负值，夹取交给调用方）', () => {
    // 起始角 0°，点落在 -5°：换算成接近整圈的角度而不是负数；
    // 这里不做墙长夹取——拖拽时靠夹取会让门在墙端"粘住"，
    // 真正的越界夹取由 addOpening / moveOpening 按 wallLength 统一处理。
    const p: [number, number] = [R * Math.cos(-0.05), R * Math.sin(-0.05)]
    const res = projectOnWall(p, arc)
    expect(res.t).toBeGreaterThan(0)
    expect(res.t / R).toBeLessThan(Math.PI * 2)
    // 与 -5° 对应的弧长同余（mod 2πR）
    const expected = (Math.PI * 2 - 0.05) * R
    expect(res.t).toBeCloseTo(expected, 6)
  })

  it('直线墙投影行为不变', () => {
    expect(projectOnWall([700, 50], straight)).toEqual({ t: 700, off: 50 })
  })
})

describe('addOpening 在弧形墙上的偏移口径', () => {
  it('按弧长夹取，门窗不会超出墙端', () => {
    const doc = { walls: [arc], openings: [], rooms: [] } as unknown as PlanDoc
    const nearEnd = addOpening(doc, 'w2', wallLength(arc) - 10, 'door')
    expect(nearEnd.error).toBeUndefined()
    const created = nearEnd.doc.openings[0]
    expect(created.offset + created.width).toBeLessThanOrEqual(wallLength(arc) + 0.5)
  })
})

describe('与墙体采样一致性', () => {
  it('门窗端点落在墙体折线的邻域内（不是横穿弧线的弦）', () => {
    const wallPts = wallPolyline(arc)
    const [a] = openingEnds(door, arc)
    const minDist = Math.min(...wallPts.map((p) => Math.hypot(p[0] - a[0], p[1] - a[1])))
    expect(minDist).toBeLessThan(60) // 6° 采样步长的最大弦高
  })
})
