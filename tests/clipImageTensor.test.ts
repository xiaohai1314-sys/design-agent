import { describe, expect, it } from 'vitest'
import { imageToTensor, type DecodedImage } from '../src/runtime/tools/clipImagePrep'

function solidImage(w: number, h: number, rgba: [number, number, number, number]): DecodedImage {
  const data = new Uint8Array(w * h * 4)
  for (let i = 0; i < w * h; i++) data.set(rgba, i * 4)
  return { width: w, height: h, data }
}

describe('clipEngine.imageToTensor · 等比中心裁剪', () => {
  it('非正方形图先中心裁成正方形，再缩放（不再整图拉伸）', () => {
    // 3×1：左红 / 中绿 / 右蓝；中心裁剪后只应看到中间像素（绿）
    const img: DecodedImage = {
      width: 3,
      height: 1,
      data: new Uint8Array([
        255, 0, 0, 255,
        0, 255, 0, 255,
        0, 0, 255, 255
      ])
    }
    const tensor = imageToTensor(img)
    const size = 224
    // 取中心像素（远离双线性边缘混色）
    const idx = 112 * size + 112
    const r = tensor[idx]
    const g = tensor[size * size + idx]
    const b = tensor[2 * size * size + idx]
    // 绿色通道显著为正、红/蓝显著为负（归一化后的绿≈2.07，红≈-1.79，蓝≈-1.48）
    expect(g).toBeGreaterThan(1.9)
    expect(r).toBeLessThan(-1.5)
    expect(b).toBeLessThan(-1.2)
  })

  it('正方形图输出形状与数值范围稳定', () => {
    const tensor = imageToTensor(solidImage(224, 224, [128, 128, 128, 255]))
    expect(tensor.length).toBe(3 * 224 * 224)
    expect(Number.isFinite(tensor[0])).toBe(true)
  })
})
