import { describe, expect, it } from 'vitest'
import {
  CALIB_LINE_ORDER,
  closestPointOnSegment,
  distanceToSegment,
  fitView,
  horizonLineYAt,
  imageToScreen,
  lineIntersection,
  linesComplete,
  liveCheck,
  panBy,
  screenToImage,
  zoomAt,
  type CalibLines
} from '@renderer/components/modeling/calibrationGeometry'

describe('calibrationGeometry 视图变换', () => {
  it('imageToScreen / screenToImage 互逆', () => {
    const view = { panX: 40, panY: -15, scale: 1.6 }
    const p = { x: 120, y: 300 }
    const s = imageToScreen(p, view)
    const back = screenToImage(s, view)
    expect(back.x).toBeCloseTo(p.x)
    expect(back.y).toBeCloseTo(p.y)
  })

  it('fitView contain 居中', () => {
    const v = fitView(1000, 500, 600, 600, 20)
    // 缩放受宽度约束：(600-40)/1000 = 0.56
    expect(v.scale).toBeCloseTo(0.56)
    // 居中：y 方向有上下留白
    expect(v.panY).toBeCloseTo((600 - 500 * 0.56) / 2)
  })

  it('zoomAt 保持锚点图像坐标不变', () => {
    const view = { panX: 10, panY: 20, scale: 1 }
    const anchor = { x: 110, y: 220 }
    const img = screenToImage(anchor, view)
    const z = zoomAt(view, anchor, 2)
    const after = screenToImage(anchor, z)
    expect(after.x).toBeCloseTo(img.x)
    expect(after.y).toBeCloseTo(img.y)
    expect(z.scale).toBeCloseTo(2)
  })

  it('zoomAt 限制缩放范围', () => {
    const v = zoomAt({ panX: 0, panY: 0, scale: 64 }, { x: 0, y: 0 }, 2)
    expect(v.scale).toBeLessThanOrEqual(64)
    const v2 = zoomAt({ panX: 0, panY: 0, scale: 0.005 }, { x: 0, y: 0 }, 0.5)
    expect(v2.scale).toBeGreaterThanOrEqual(0.01)
  })

  it('panBy 平移', () => {
    const v = panBy({ panX: 1, panY: 2, scale: 3 }, 10, -4)
    expect(v.panX).toBe(11)
    expect(v.panY).toBe(-2)
    expect(v.scale).toBe(3)
  })
})

describe('calibrationGeometry 线几何', () => {
  it('交点与平行判定', () => {
    const p = lineIntersection(
      { a: { x: 0, y: 0 }, b: { x: 10, y: 10 } },
      { a: { x: 0, y: 10 }, b: { x: 10, y: 0 } }
    )
    expect(p).not.toBeNull()
    expect(p!.x).toBeCloseTo(5)
    expect(p!.y).toBeCloseTo(5)
    expect(
      lineIntersection(
        { a: { x: 0, y: 0 }, b: { x: 10, y: 0 } },
        { a: { x: 0, y: 5 }, b: { x: 10, y: 5 } }
      )
    ).toBeNull()
  })

  it('地平线插值', () => {
    const y = horizonLineYAt({ x: -100, y: 400 }, { x: 1100, y: 400 }, 500)
    expect(y).toBeCloseTo(400)
    expect(horizonLineYAt({ x: 5, y: 1 }, { x: 5, y: 9 }, 0)).toBeNull()
  })

  it('closestPointOnSegment 吸附与端点截断', () => {
    const l = { a: { x: 0, y: 0 }, b: { x: 10, y: 0 } }
    expect(closestPointOnSegment({ x: 3, y: 4 }, l)).toEqual({ x: 3, y: 0 })
    // 垂足在段外 → 截断到端点
    expect(closestPointOnSegment({ x: -5, y: 2 }, l)).toEqual({ x: 0, y: 0 })
    expect(distanceToSegment({ x: 3, y: 4 }, l)).toBeCloseTo(4)
  })
})

describe('calibrationGeometry 定标状态', () => {
  const line = (ax: number, ay: number, bx: number, by: number) => ({ a: { x: ax, y: ay }, b: { x: bx, y: by } })

  const full: CalibLines = {
    x1: line(0, 0, 100, 5),
    x2: line(0, 50, 100, 62),
    y1: line(200, 100, 220, 0),
    y2: line(400, 90, 430, 0),
    known: line(0, 200, 70, 200)
  }

  it('CALIB_LINE_ORDER 覆盖 5 条线', () => {
    expect(CALIB_LINE_ORDER).toHaveLength(5)
  })

  it('linesComplete 判定', () => {
    expect(linesComplete(full)).toBe(true)
    expect(linesComplete({ x1: full.x1 })).toBe(false)
    // 退化线（零长）不算完成
    expect(linesComplete({ ...full, known: line(5, 5, 5, 5) })).toBe(false)
  })

  it('liveCheck 求出双灭点与地平线', () => {
    const c = liveCheck(full, 1000, 800)
    expect(c.vpX).not.toBeNull()
    expect(c.vpY).not.toBeNull()
    expect(c.horizon).not.toBeNull()
    expect(c.horizon!.length).toBe(3)
    expect(c.parallelWarning).toBeNull()
  })

  it('liveCheck 平行线警告', () => {
    const c = liveCheck(
      { ...full, x1: line(0, 0, 100, 0), x2: line(0, 50, 100, 50) },
      1000,
      800
    )
    expect(c.vpX).toBeNull()
    expect(c.parallelWarning).toContain('X 方向')
  })

  it('liveCheck 竖向偏斜警告', () => {
    const c = liveCheck(
      { ...full, y1: line(100, 100, 180, 0), y2: full.y2 },
      1000,
      800
    )
    expect(c.verticalWarning).toContain('偏斜')
  })
})
