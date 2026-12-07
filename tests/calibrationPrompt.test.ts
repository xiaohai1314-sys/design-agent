import { describe, expect, it as test } from 'vitest'
import { buildPerspectiveCalibrationPrompt } from '../src/renderer/src/components/modeling/calibrationPrompt'
import type { CalibLines } from '../src/renderer/src/components/modeling/calibrationGeometry'

const lines: CalibLines = {
  x1: { a: { x: 10.123, y: 20.456 }, b: { x: 300, y: 25 } },
  x2: { a: { x: 12, y: 200 }, b: { x: 310, y: 210 } },
  y1: { a: { x: 400, y: 30 }, b: { x: 600, y: 80 } },
  y2: { a: { x: 405, y: 220 }, b: { x: 610, y: 260 } },
  known: { a: { x: 100, y: 100 }, b: { x: 500, y: 100 } },
  verticalSegments: [{ a: { x: 50, y: 10 }, b: { x: 52, y: 300 } }]
}

describe('buildPerspectiveCalibrationPrompt', () => {
  test('包含工具参数、像素坐标与已知长度', () => {
    const text = buildPerspectiveCalibrationPrompt({
      imagePath: 'C:\\ws\\ref.png',
      lines,
      knownMm: 3000,
      imageSize: { w: 800, h: 600 }
    })
    expect(text).toContain('calibrate_perspective')
    expect(text).toContain('reference_image: C:/ws/ref.png')
    expect(text).toContain('image_width: 800')
    expect(text).toContain('line_a1: {x: 10.12, y: 20.46}')
    expect(text).toContain('line_y2b: {x: 610.00, y: 260.00}')
    expect(text).toContain('known_mm: 3000')
    expect(text).toContain('vertical_segments:')
    expect(text).toContain('.design-agent/models/evidence_pack.json')
  })

  test('没有竖线参考时不输出 vertical_segments', () => {
    const text = buildPerspectiveCalibrationPrompt({
      imagePath: 'a.png',
      lines: { ...lines, verticalSegments: undefined },
      knownMm: 1200,
      imageSize: { w: 400, h: 300 }
    })
    expect(text).not.toContain('vertical_segments')
  })
})
