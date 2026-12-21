import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { PNG } from 'pngjs'
import {
  decodeRgbaBuffer,
  encodePngBuffer,
  lanczosResizeRgba,
  sharpenRgba,
  upscaleImageBuffer,
  type RgbaImage
} from '../src/runtime/tools/imageUpscale'

function makePng(w: number, h: number, pixel: (x: number, y: number) => [number, number, number, number]): Buffer {
  const png = new PNG({ width: w, height: h })
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4
      const [r, g, b, a] = pixel(x, y)
      png.data[i] = r
      png.data[i + 1] = g
      png.data[i + 2] = b
      png.data[i + 3] = a
    }
  }
  return PNG.sync.write(png)
}

function px(img: RgbaImage, x: number, y: number): [number, number, number, number] {
  const i = (y * img.width + x) * 4
  return [img.data[i], img.data[i + 1], img.data[i + 2], img.data[i + 3]]
}

describe('imageUpscale 本地高清放大', () => {
  it('2× 放大：尺寸翻倍、颜色与 alpha 保持、输出为 PNG', () => {
    // 纯色小图放大后每个像素值应精确保持（权重已归一化）
    const solid = makePng(2, 2, () => [20, 90, 220, 128])
    const res = upscaleImageBuffer(solid, { factor: 2, sharpen: false })
    expect(res.width).toBe(4)
    expect(res.height).toBe(4)
    expect(res.scale).toBe(2)
    expect(res.buf[0]).toBe(0x89)
    const out = decodeRgbaBuffer(res.buf)
    expect(px(out, 0, 0)).toEqual([20, 90, 220, 128])
    expect(px(out, 3, 3)).toEqual([20, 90, 220, 128])

    // 双色图：内部区域保持原色（边缘允许 Lanczos 轻微过渡）
    const split = makePng(8, 8, (x) => (x < 4 ? [200, 30, 40, 255] : [20, 90, 220, 255]))
    const up = decodeRgbaBuffer(upscaleImageBuffer(split, { factor: 2, sharpen: false }).buf)
    expect(px(up, 2, 2)[0]).toBeGreaterThan(190)
    expect(px(up, 2, 2)[1]).toBeLessThan(45)
    expect(px(up, 13, 13)[2]).toBeGreaterThan(210)
  })

  it('4× 放大受 maxDim 限制时按实际上限缩放，不静默超限', () => {
    const src = makePng(100, 50, () => [10, 20, 30, 255])
    const res = upscaleImageBuffer(src, { factor: 4, sharpen: false, maxDim: 200 })
    expect(res.width).toBe(200)
    expect(res.height).toBe(100)
    expect(res.scale).toBe(2)
    expect(res.requestedFactor).toBe(4)
  })

  it('原图已达到或超过放大上限时明确报错', () => {
    const src = makePng(20, 10, () => [0, 0, 0, 255])
    expect(() => upscaleImageBuffer(src, { factor: 2, maxDim: 10 })).toThrow('放大上限')
  })

  it('无法识别的字节流给出明确提示', () => {
    expect(() => decodeRgbaBuffer(Buffer.from('not-an-image'))).toThrow(
      '仅支持 PNG / JPG / JPEG / WebP / GIF / BMP'
    )
  })

  const bundledPython = join(process.cwd(), 'resources', 'runtime', 'python', 'python.exe')
  it.skipIf(!existsSync(bundledPython))(
    'WebP 经随包 Pillow 解码，可继续走放大 / 混合 / 拼图链路',
    () => {
      const webp = Buffer.from(
        'UklGRiwAAABXRUJQVlA4TB8AAAAvAUAAAB8gEEjaH3qN+RcQFPk/2vwHXyTgBwgR/Q8BAA==',
        'base64'
      )
      const img = decodeRgbaBuffer(webp)
      expect(img.width).toBe(2)
      expect(img.height).toBe(2)
      expect(px(img, 0, 0)).toEqual([255, 0, 0, 255])
      expect(px(img, 1, 0)).toEqual([0, 255, 0, 255])
      expect(px(img, 0, 1)).toEqual([0, 0, 255, 255])
      expect(px(img, 1, 1)).toEqual([255, 255, 0, 255])
      const up = upscaleImageBuffer(webp, { factor: 2, sharpen: false })
      expect(up.width).toBe(4)
      expect(up.height).toBe(4)
    }
  )

  it('损坏的 WebP 给出明确解码失败提示', () => {
    expect(() => decodeRgbaBuffer(Buffer.from('RIFFxxxxWEBP'))).toThrow(/WebP 图片解码失败/)
  })

  it('lanczosResizeRgba 同尺寸返回拷贝，目标尺寸非法时报错', () => {
    const img: RgbaImage = { width: 2, height: 2, data: new Uint8Array(16).fill(9) }
    const same = lanczosResizeRgba(img, 2, 2)
    expect(same).not.toBe(img)
    expect(same.data).toEqual(img.data)
    expect(() => lanczosResizeRgba(img, 0, 2)).toThrow('目标尺寸必须为正')
  })

  it('sharpenRgba 提高边缘对比且不改 alpha', () => {
    const img: RgbaImage = { width: 3, height: 3, data: new Uint8Array(3 * 3 * 4) }
    for (let y = 0; y < 3; y++) {
      for (let x = 0; x < 3; x++) {
        const i = (y * 3 + x) * 4
        const v = x === 1 && y === 1 ? 200 : 100
        img.data[i] = v
        img.data[i + 1] = v
        img.data[i + 2] = v
        img.data[i + 3] = 180
      }
    }
    const out = sharpenRgba(img, 0.35)
    expect(out.data[(1 * 3 + 1) * 4]).toBeGreaterThan(200)
    expect(out.data[(1 * 3 + 1) * 4 + 3]).toBe(180)
  })

  it('encodePngBuffer / decodeRgbaBuffer 往返一致', () => {
    const buf = makePng(3, 2, (x, y) => [x * 10, y * 10, 50, 255])
    const img = decodeRgbaBuffer(buf)
    expect(img.width).toBe(3)
    expect(img.height).toBe(2)
    expect(px(decodeRgbaBuffer(encodePngBuffer(img)), 2, 1)).toEqual([20, 10, 50, 255])
  })
})
