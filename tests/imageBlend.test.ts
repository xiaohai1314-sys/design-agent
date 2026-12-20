import { describe, expect, it } from 'vitest'
import { PNG } from 'pngjs'
import {
  blendRgbaImages,
  composeBlendBuffers,
  composeChannelTransferBuffers,
  transferChannelsRgba
} from '../src/runtime/tools/imageBlend'
import type { RgbaImage } from '../src/runtime/tools/modelingAcceptance'

/**
 * 可选项 6 本地像素模式：叠加混合（normal / multiply / screen / overlay + 不透明度）与通道迁移
 * （色彩 / 明度 / RGB + 强度），覆盖纯函数与 PNG 缓冲区封装。
 */

function solid(w: number, h: number, r: number, g: number, b: number, a = 255): RgbaImage {
  const data = new Uint8Array(w * h * 4)
  for (let i = 0; i < data.length; i += 4) {
    data[i] = r
    data[i + 1] = g
    data[i + 2] = b
    data[i + 3] = a
  }
  return { data, width: w, height: h }
}

function toPng(img: RgbaImage): Buffer {
  const png = new PNG({ width: img.width, height: img.height })
  png.data = Buffer.from(img.data)
  return PNG.sync.write(png)
}

function pixel(img: RgbaImage, x = 0, y = 0): number[] {
  const i = (y * img.width + x) * 4
  return [img.data[i], img.data[i + 1], img.data[i + 2], img.data[i + 3]]
}

describe('blendRgbaImages 叠加混合', () => {
  const base = solid(2, 2, 200, 100, 50)

  it('normal：按不透明度线性插值，0 / 1 / 0.5 边界正确', () => {
    const top = solid(2, 2, 40, 180, 240)
    expect(pixel(blendRgbaImages(base, top, 'normal', 0))).toEqual([200, 100, 50, 255])
    expect(pixel(blendRgbaImages(base, top, 'normal', 1))).toEqual([40, 180, 240, 255])
    expect(pixel(blendRgbaImages(base, top, 'normal', 0.5))).toEqual([120, 140, 145, 255])
  })

  it('multiply 正片叠底：base * top / 255', () => {
    const top = solid(2, 2, 128, 255, 0)
    const out = blendRgbaImages(base, top, 'multiply', 1)
    expect(pixel(out)).toEqual([100, 100, 0, 255])
  })

  it('screen 滤色：255 - (255-b)*(255-t)/255', () => {
    const top = solid(2, 2, 128, 0, 255)
    const out = blendRgbaImages(base, top, 'screen', 1)
    // r: 255 - 55*127/255 = 227.6 -> 228; g: 255 - 155*255/255 = 100; b: 255 - 205*0/255 = 255
    expect(pixel(out)).toEqual([228, 100, 255, 255])
  })

  it('overlay 叠加：底图暗部正片叠底、亮部滤色', () => {
    const top = solid(2, 2, 200, 200, 200)
    const dark = solid(1, 1, 100, 100, 100)
    const light = solid(1, 1, 200, 200, 200)
    // 暗部：2*100*200/255 = 156.86 -> 157；亮部：255 - 2*55*55/255 = 231.27 -> 231
    expect(pixel(blendRgbaImages(dark, top, 'overlay', 1))[0]).toBe(157)
    expect(pixel(blendRgbaImages(light, top, 'overlay', 1))[0]).toBe(231)
  })

  it('顶层透明区域不参与混合，尺寸不同时对齐到底图尺寸', () => {
    const transparent = solid(1, 1, 0, 0, 0, 0)
    expect(pixel(blendRgbaImages(base, transparent, 'normal', 1))).toEqual([200, 100, 50, 255])
    const out = blendRgbaImages(solid(4, 4, 10, 20, 30), solid(1, 1, 200, 200, 200), 'normal', 1)
    expect(out.width).toBe(4)
    expect(out.height).toBe(4)
    expect(pixel(out, 3, 3)).toEqual([200, 200, 200, 255])
  })

  it('透明底图叠加不发暗：按 source-over 归一化，RGB 保持源色、alpha 按不透明度累加', () => {
    const transparentBase = solid(1, 1, 0, 0, 0, 0)
    const top = solid(1, 1, 200, 100, 50)
    expect(pixel(blendRgbaImages(transparentBase, top, 'normal', 0.5))).toEqual([200, 100, 50, 128])
    // 透明底图没有背景可叠：正片叠底退化为源色，而不是与黑色相乘变暗
    expect(pixel(blendRgbaImages(transparentBase, top, 'multiply', 1))).toEqual([200, 100, 50, 255])
    // 双方全透明：输出仍为全透明
    expect(pixel(blendRgbaImages(transparentBase, transparentBase, 'normal', 0.5))).toEqual([0, 0, 0, 0])
  })

  it('半透明底图按 source-over 归一化 RGB 与 alpha', () => {
    const base = solid(1, 1, 100, 100, 100, 128)
    const top = solid(1, 1, 200, 200, 200)
    expect(pixel(blendRgbaImages(base, top, 'normal', 0.5))).toEqual([167, 167, 167, 192])
  })
})

describe('transferChannelsRgba 通道迁移', () => {
  const gray = solid(1, 1, 128, 128, 128)
  const red = solid(1, 1, 255, 0, 0)

  it('color 色彩通道：保留底图明度，迁移源图色相/饱和度', () => {
    const out = pixel(transferChannelsRgba(gray, red, 'color', 1))
    // 底图明度 128 + (源图 - 源图明度 76.245)
    expect(out[0]).toBe(255)
    expect(out[1]).toBe(52)
    expect(out[2]).toBe(52)
    expect(out[3]).toBe(255)
  })

  it('luma 明度通道：保留底图颜色，迁移源图明暗分布', () => {
    const base = solid(1, 1, 255, 0, 0)
    const white = solid(1, 1, 255, 255, 255)
    const out = pixel(transferChannelsRgba(base, white, 'luma', 1))
    // 底图明度 76.245，差值 +178.755：r 饱和到 255，g/b 178.755 -> 179
    expect(out).toEqual([255, 179, 179, 255])
  })

  it('rgb 通道按强度混合，强度 0 时保持底图不变', () => {
    const base = solid(1, 1, 10, 20, 30)
    const src = solid(1, 1, 200, 100, 50)
    expect(pixel(transferChannelsRgba(base, src, 'rgb', 0.5))).toEqual([105, 60, 40, 255])
    expect(pixel(transferChannelsRgba(base, src, 'rgb', 0))).toEqual([10, 20, 30, 255])
  })

  it('尺寸不同时源图对齐到底图尺寸', () => {
    const out = transferChannelsRgba(solid(3, 2, 100, 100, 100), solid(1, 1, 255, 0, 0), 'rgb', 1)
    expect(out.width).toBe(3)
    expect(out.height).toBe(2)
    expect(pixel(out, 2, 1)).toEqual([255, 0, 0, 255])
  })
})

describe('PNG 缓冲区封装', () => {
  it('composeBlendBuffers 至少需要 2 张图片', () => {
    expect(() => composeBlendBuffers([toPng(solid(2, 2, 1, 2, 3))])).toThrow('至少需要 2 张图片')
  })

  it('composeBlendBuffers 依次叠加 3 张图并输出 PNG', () => {
    const a = toPng(solid(2, 2, 100, 100, 100))
    const b = toPng(solid(2, 2, 200, 200, 200))
    const c = toPng(solid(2, 2, 50, 50, 50))
    const res = composeBlendBuffers([a, b, c], { mode: 'normal', opacity: 0.5 })
    expect(res.width).toBe(2)
    expect(res.height).toBe(2)
    const png = PNG.sync.read(res.buf)
    // a->b 50% = 150，再与 c 50% = 100
    expect([png.data[0], png.data[1], png.data[2], png.data[3]]).toEqual([100, 100, 100, 255])
  })

  it('composeChannelTransferBuffers 输出底图尺寸，超上限时等比缩小', () => {
    const base = toPng(solid(4, 2, 100, 100, 100))
    const src = toPng(solid(4, 2, 255, 0, 0))
    const res = composeChannelTransferBuffers(base, src, { mode: 'rgb', strength: 1 })
    expect(res.width).toBe(4)
    expect(res.height).toBe(2)
    const png = PNG.sync.read(res.buf)
    expect([png.data[0], png.data[1], png.data[2]]).toEqual([255, 0, 0])

    const wide = toPng(solid(4097, 1, 10, 10, 10))
    const small = toPng(solid(1, 1, 10, 10, 10))
    const capped = composeChannelTransferBuffers(wide, small, { mode: 'rgb', strength: 0.5 })
    expect(capped.width).toBe(4096)
    expect(capped.height).toBe(1)
  })
})
