import { describe, expect, it as test } from 'vitest'
import {
  estimateBoxFromFrontFace,
  horizonYAt,
  intersectLines,
  isLevelCamera,
  pixelDistance,
  scaleFromKnownLength,
  vanishingPoint
} from '../src/runtime/tools/perspectiveCalib'

describe('perspectiveCalib 直线交点与灭点', () => {
  test('两条斜线交点正确', () => {
    const p = intersectLines(
      { a: { x: 0, y: 0 }, b: { x: 10, y: 10 } },
      { a: { x: 0, y: 10 }, b: { x: 10, y: 0 } }
    )
    expect(p).not.toBeNull()
    expect(p!.x).toBeCloseTo(5)
    expect(p!.y).toBeCloseTo(5)
  })

  test('平行线无交点', () => {
    const p = vanishingPoint(
      { a: { x: 0, y: 0 }, b: { x: 10, y: 0 } },
      { a: { x: 0, y: 5 }, b: { x: 10, y: 5 } }
    )
    expect(p).toBeNull()
  })

  test('地平线插值与水平相机判定', () => {
    const vp1 = { x: -100, y: 400 }
    const vp2 = { x: 1100, y: 400 }
    expect(horizonYAt(vp1, vp2, 500)).toBeCloseTo(400)
    // 地平线在画面中线（800x800 时 y=400）→ 水平
    expect(isLevelCamera(vp1, vp2, 1000, 800)).toBe(true)
    // 地平线明显偏上 → 非水平
    expect(isLevelCamera({ x: -100, y: 100 }, { x: 1100, y: 100 }, 1000, 800)).toBe(false)
  })
})

describe('perspectiveCalib 比例与盒体估计', () => {
  test('已知长度换比例', () => {
    expect(scaleFromKnownLength(8400, 840)).toBe(10)
    expect(scaleFromKnownLength(8400, 0)).toBeNull()
  })

  test('像素距离', () => {
    expect(pixelDistance({ x: 0, y: 0 }, { x: 3, y: 4 })).toBe(5)
  })

  test('盒体估计：正面 400px=4000mm，正面高 300px，背面高 240px，退缩投影 160px', () => {
    const est = estimateBoxFromFrontFace({
      frontWidthPx: 400,
      frontHeightPx: 300,
      backHeightPx: 240,
      recedingDxPx: 160,
      knownWidthMm: 4000
    })
    expect(est).not.toBeNull()
    expect(est!.scaleFrontMmPerPx).toBe(10)
    expect(est!.estHeightMm).toBe(3000)
    expect(est!.scaleBackMmPerPx).toBe(12.5)
    // 进深 = 160 × (10 + 12.5) / 2 = 1800
    expect(est!.estDepthMm).toBe(1800)
    expect(est!.assumptions.length).toBeGreaterThan(0)
  })

  test('非法输入返回 null', () => {
    expect(
      estimateBoxFromFrontFace({
        frontWidthPx: 0,
        frontHeightPx: 300,
        backHeightPx: 240,
        recedingDxPx: 160,
        knownWidthMm: 4000
      })
    ).toBeNull()
  })
})
