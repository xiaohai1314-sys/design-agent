import { describe, expect, it } from 'vitest'
import { PNG } from 'pngjs'
import {
  MAX_COLLAGE_DIM,
  composeGridBuffers,
  composeGridRgba,
  gridColumns
} from '../src/runtime/tools/imageCollage'
import type { RgbaImage } from '../src/runtime/tools/modelingAcceptance'

function solid(w: number, h: number, rgba: [number, number, number, number]): RgbaImage {
  const data = new Uint8Array(w * h * 4)
  for (let i = 0; i < data.length; i += 4) {
    data[i] = rgba[0]
    data[i + 1] = rgba[1]
    data[i + 2] = rgba[2]
    data[i + 3] = rgba[3]
  }
  return { data, width: w, height: h }
}

function px(img: RgbaImage, x: number, y: number): number[] {
  const i = (y * img.width + x) * 4
  return [img.data[i], img.data[i + 1], img.data[i + 2], img.data[i + 3]]
}

describe('imageCollage 分镜拼图', () => {
  it('列数按格数排布', () => {
    expect(gridColumns(1)).toBe(1)
    expect(gridColumns(2)).toBe(2)
    expect(gridColumns(3)).toBe(3)
    expect(gridColumns(4)).toBe(2)
    expect(gridColumns(5)).toBe(3)
    expect(gridColumns(6)).toBe(3)
  })

  it('两图并排：尺寸含白缝，像素位置正确', () => {
    const out = composeGridRgba(
      [solid(10, 10, [255, 0, 0, 255]), solid(10, 10, [0, 255, 0, 255])],
      { gap: 4 }
    )
    expect(out.width).toBe(24)
    expect(out.height).toBe(10)
    expect(px(out, 0, 0)).toEqual([255, 0, 0, 255])
    expect(px(out, 14, 0)).toEqual([0, 255, 0, 255])
    expect(px(out, 12, 0)).toEqual([255, 255, 255, 255])
  })

  it('不同比例图片等比缩放并居中，留白不拉伸', () => {
    const out = composeGridRgba(
      [solid(10, 5, [255, 0, 0, 255]), solid(10, 10, [0, 0, 255, 255])],
      { gap: 0 }
    )
    // 单元格 10×10；第一张 10×5 上下各留 2/3 行白边
    expect(out.width).toBe(20)
    expect(out.height).toBe(10)
    expect(px(out, 0, 0)).toEqual([255, 255, 255, 255])
    expect(px(out, 0, 5)).toEqual([255, 0, 0, 255])
    expect(px(out, 10, 0)).toEqual([0, 0, 255, 255])
  })

  it('4 格按 2×2 排布', () => {
    const imgs = [
      solid(4, 4, [255, 0, 0, 255]),
      solid(4, 4, [0, 255, 0, 255]),
      solid(4, 4, [0, 0, 255, 255]),
      solid(4, 4, [255, 255, 0, 255])
    ]
    const out = composeGridRgba(imgs, { gap: 2 })
    expect(out.width).toBe(10)
    expect(out.height).toBe(10)
    expect(px(out, 0, 0)).toEqual([255, 0, 0, 255])
    expect(px(out, 6, 0)).toEqual([0, 255, 0, 255])
    expect(px(out, 0, 6)).toEqual([0, 0, 255, 255])
    expect(px(out, 6, 6)).toEqual([255, 255, 0, 255])
  })

  it('拼图输出受 maxDim 限制：等比缩小单格尺寸，不超限', () => {
    const imgs = Array.from({ length: 6 }, () => solid(600, 450, [10, 20, 30, 255]))
    const out = composeGridRgba(imgs, { gap: 12, maxDim: 400 })
    expect(Math.max(out.width, out.height)).toBeLessThanOrEqual(400)
    expect(out.data.length).toBe(out.width * out.height * 4)
    // 3 列 2 行、格缝 12：反推单格尺寸应保持 4:3 比例（允许取整误差）
    const cellW = (out.width - 24) / 3
    const cellH = (out.height - 12) / 2
    expect(cellW / cellH).toBeCloseTo(4 / 3, 1)
  })

  it('默认最大边长上限为 4096', () => {
    expect(MAX_COLLAGE_DIM).toBe(4096)
  })

  it('非 PNG/JPEG 子图报错文案指向分镜拼图', () => {
    expect(() => composeGridBuffers([Buffer.from('not-an-image')])).toThrow(
      '分镜拼图仅支持 PNG / JPG / JPEG'
    )
  })

  it('composeGridBuffers 支持自定义报错文案 label（家具三视图）', () => {
    expect(() =>
      composeGridBuffers([Buffer.from('not-an-image')], { cols: 3, label: '家具三视图' })
    ).toThrow('家具三视图仅支持 PNG / JPG / JPEG')
  })

  it('composeGridBuffers 输出可解码 PNG，空输入报错', () => {
    const png = (w: number, h: number, v: number): Buffer => {
      const p = new PNG({ width: w, height: h })
      p.data.fill(v)
      return PNG.sync.write(p)
    }
    const res = composeGridBuffers([png(4, 4, 255), png(4, 4, 128)], { gap: 4 })
    expect(res.width).toBe(12)
    expect(res.height).toBe(4)
    expect(res.buf[0]).toBe(0x89)
    expect(() => composeGridRgba([])).toThrow('至少需要一张图片')
  })
})
