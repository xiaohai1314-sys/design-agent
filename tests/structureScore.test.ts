import { describe, expect, it } from 'vitest'
import { PNG } from 'pngjs'
import {
  decodePngToGray,
  distanceTransform,
  edgeIoU,
  meanEdgeDistance,
  resizeGray,
  scoreStructure,
  sobelEdgeMask
} from '@shared/structureScore'

function makePng(
  width: number,
  height: number,
  draw: (set: (x: number, y: number, v: number) => void) => void
): Buffer {
  const png = new PNG({ width, height })
  for (let i = 0; i < png.data.length; i += 4) {
    png.data[i] = 255
    png.data[i + 1] = 255
    png.data[i + 2] = 255
    png.data[i + 3] = 255
  }
  const set = (x: number, y: number, v: number): void => {
    const i = (y * width + x) * 4
    png.data[i] = v
    png.data[i + 1] = v
    png.data[i + 2] = v
    png.data[i + 3] = 255
  }
  draw(set)
  return PNG.sync.write(png)
}

function rectOutline(offsetX: number, offsetY: number) {
  return (set: (x: number, y: number, v: number) => void): void => {
    for (let x = 20; x <= 100; x++) {
      set(x + offsetX, 20 + offsetY, 0)
      set(x + offsetX, 100 + offsetY, 0)
    }
    for (let y = 20; y <= 100; y++) {
      set(20 + offsetX, y + offsetY, 0)
      set(100 + offsetX, y + offsetY, 0)
    }
  }
}

describe('structureScore', () => {
  it('相同图片的结构贴合度为 1', () => {
    const buf = makePng(128, 128, rectOutline(0, 0))
    const score = scoreStructure(decodePngToGray(buf), decodePngToGray(buf))
    expect(score.iou).toBe(1)
    expect(score.ok).toBe(true)
    expect(score.meanEdgeDistancePx).toBe(0)
  })

  it('整体平移后 IoU 明显下降', () => {
    const ref = decodePngToGray(makePng(128, 128, rectOutline(0, 0)))
    const shifted = decodePngToGray(makePng(128, 128, rectOutline(18, 18)))
    const score = scoreStructure(ref, shifted, { iouThreshold: 0.6 })
    expect(score.iou).toBeLessThan(0.9)
    expect(score.meanEdgeDistancePx).toBeGreaterThan(1)
  })

  it('空白图与线稿没有交叠', () => {
    const ref = decodePngToGray(makePng(128, 128, rectOutline(0, 0)))
    const blank = decodePngToGray(makePng(128, 128, () => {}))
    expect(sobelEdgeMask(blank).some((v) => v === 1)).toBe(false)
    expect(edgeIoU(sobelEdgeMask(ref), sobelEdgeMask(blank))).toBe(0)
    expect(scoreStructure(ref, blank).ok).toBe(false)
  })

  it('两图都无边缘时不判为满分通过', () => {
    const blank = decodePngToGray(makePng(128, 128, () => {}))
    const score = scoreStructure(blank, blank)
    expect(score.iou).toBe(0)
    expect(score.ok).toBe(false)
  })

  it('输出图全空白时平均边缘偏差不爆成 INF', () => {
    const ref = decodePngToGray(makePng(128, 128, rectOutline(0, 0)))
    const blank = decodePngToGray(makePng(128, 128, () => {}))
    const score = scoreStructure(ref, blank)
    expect(Number.isFinite(score.meanEdgeDistancePx)).toBe(true)
    expect(score.meanEdgeDistancePx).toBeLessThan(1000)
  })

  it('Chamfer 不截断真实距离：128×128 对角线端点 ≈169px', () => {
    const w = 128
    const h = 128
    const mask = new Uint8Array(w * h)
    mask[0] = 1
    const dist = distanceTransform(mask, w, h)
    const corner = dist[h * w - 1] / 3
    expect(corner).toBeGreaterThan(150)
    expect(corner).toBeCloseTo(169.33, 0)
  })

  it('全空白输出走有界惩罚分支而非被截断的 INF', () => {
    const w = 128
    const h = 128
    const from = new Uint8Array(w * h)
    from[0] = 1
    const penalty = (3 * Math.max(w, h) + 4 * Math.min(w, h)) / 3
    expect(meanEdgeDistance(from, new Uint8Array(w * h), w, h)).toBeCloseTo(penalty, 5)
  })

  it('输出尺寸不同也能比较（先缩放到参考图尺寸）', () => {
    const ref = decodePngToGray(makePng(128, 128, rectOutline(0, 0)))
    // 64px 图里画等比缩小一半的矩形，避免越界
    const smallRect = (set: (x: number, y: number, v: number) => void): void => {
      for (let x = 10; x <= 50; x++) {
        set(x, 10, 0)
        set(x, 50, 0)
      }
      for (let y = 10; y <= 50; y++) {
        set(10, y, 0)
        set(50, y, 0)
      }
    }
    const small = decodePngToGray(makePng(64, 64, smallRect))
    const resized = resizeGray(small, 128, 128)
    expect(resized.width).toBe(128)
    expect(resized.height).toBe(128)
    const score = scoreStructure(ref, small)
    expect(score.width).toBe(128)
    expect(score.iou).toBeGreaterThan(0.4)
  })
})
