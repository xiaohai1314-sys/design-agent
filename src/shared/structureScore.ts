import { readFileSync } from 'node:fs'
import { PNG } from 'pngjs'
import jpeg from 'jpeg-js'

/**
 * 结构漂移量化：把参考图（白模线稿 / 深度图）和生成图都转成边缘掩膜，
 * 用 IoU 与平均边缘距离判断结构是否保持。
 *
 * 只做灰度 + Sobel + 形态学，不依赖模型，结果可回归。
 */

export interface GrayImage {
  width: number
  height: number
  data: Uint8Array
}

export interface StructureScore {
  /** 边缘交并比，0–1，越高越贴合 */
  iou: number
  /** 参考图边缘到生成图边缘的平均距离（像素） */
  meanEdgeDistancePx: number
  /** 是否达到阈值 */
  ok: boolean
  width: number
  height: number
}

/** 按文件头解码 PNG / JPG 为灰度图（建模验收的参考图与渲染图两种都常见） */
export function decodeImageToGray(buf: Buffer): GrayImage {
  if (buf[0] === 0xff && buf[1] === 0xd8) {
    const raw = jpeg.decode(buf, { useTArray: true, formatAsRGBA: true })
    return rgbaToGray(raw.data, raw.width, raw.height)
  }
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    return decodePngToGray(buf)
  }
  throw new Error('结构评分仅支持 PNG / JPG 图片')
}

export function decodePngToGray(buf: Buffer): GrayImage {
  const png = PNG.sync.read(buf)
  const { width, height, data } = png
  const gray = new Uint8Array(width * height)
  for (let i = 0, j = 0; i < gray.length; i++, j += 4) {
    gray[i] = (data[j] * 299 + data[j + 1] * 587 + data[j + 2] * 114) / 1000
  }
  return { width, height, data: gray }
}

/** RGBA → 灰度（Rec.601），JPG 解码走这里 */
function rgbaToGray(data: Uint8Array, width: number, height: number): GrayImage {
  const out = new Uint8Array(width * height)
  for (let i = 0; i < width * height; i++) {
    const o = i * 4
    out[i] = Math.round(data[o] * 0.299 + data[o + 1] * 0.587 + data[o + 2] * 0.114)
  }
  return { width, height, data: out }
}

export function resizeGray(img: GrayImage, width: number, height: number): GrayImage {
  if (img.width === width && img.height === height) return img
  const out = new Uint8Array(width * height)
  for (let y = 0; y < height; y++) {
    const sy = Math.min(img.height - 1, Math.floor((y * img.height) / height))
    for (let x = 0; x < width; x++) {
      const sx = Math.min(img.width - 1, Math.floor((x * img.width) / width))
      out[y * width + x] = img.data[sy * img.width + sx]
    }
  }
  return { width, height, data: out }
}

const SOBEL_X = [-1, 0, 1, -2, 0, 2, -1, 0, 1]
const SOBEL_Y = [-1, -2, -1, 0, 0, 0, 1, 2, 1]

/** Sobel 梯度幅值，阈值取最大梯度的固定比例，避免空白区域把分位数拉低 */
export function sobelEdgeMask(img: GrayImage, thresholdRatio = 0.2): Uint8Array {
  const { width: w, height: h, data } = img
  const mask = new Uint8Array(w * h)
  if (w < 3 || h < 3) return mask

  const mag = new Float32Array(w * h)
  let max = 0
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      let sx = 0
      let sy = 0
      let k = 0
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const v = data[(y + dy) * w + (x + dx)]
          sx += v * SOBEL_X[k]
          sy += v * SOBEL_Y[k]
          k++
        }
      }
      const m = Math.sqrt(sx * sx + sy * sy)
      mag[y * w + x] = m
      if (m > max) max = m
    }
  }
  if (max <= 0) return mask

  const threshold = max * thresholdRatio
  for (let i = 0; i < mag.length; i++) {
    if (mag[i] >= threshold) mask[i] = 1
  }
  return mask
}

/** 3x3 膨胀，容忍 1 像素级偏移 */
export function dilate(mask: Uint8Array, w: number, h: number): Uint8Array {
  const out = new Uint8Array(w * h)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x
      if (mask[i]) {
        out[i] = 1
        continue
      }
      let hit = 0
      for (let dy = -1; dy <= 1 && !hit; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx
          const ny = y + dy
          if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue
          if (mask[ny * w + nx]) {
            hit = 1
            break
          }
        }
      }
      out[i] = hit
    }
  }
  return out
}

export function edgeIoU(a: Uint8Array, b: Uint8Array): number {
  let inter = 0
  let union = 0
  const n = Math.min(a.length, b.length)
  for (let i = 0; i < n; i++) {
    const av = a[i] ? 1 : 0
    const bv = b[i] ? 1 : 0
    if (av && bv) inter++
    if (av || bv) union++
  }
  // 两图都无边缘：无结构可比对，不能判为满分通过
  return union === 0 ? 0 : inter / union
}

/** Chamfer 距离变换（3/4 近似），返回每个像素到最近边缘的像素距离 */
export function distanceTransform(mask: Uint8Array, w: number, h: number): Float32Array {
  // 不能用有限上界：3/4 Chamfer 在 128×128 内部最远可达 ≈169px（> hypot(w,h)=181 的 2/3），
  // 有限 INF 会把真实距离截断，且让 maxDistance 分支永远走不到。Float32Array 原生支持 Infinity。
  const INF = Number.POSITIVE_INFINITY
  const d = new Float32Array(w * h)
  for (let i = 0; i < d.length; i++) d[i] = mask[i] ? 0 : INF

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x
      if (d[i] === 0) continue
      let v = d[i]
      if (x > 0) v = Math.min(v, d[i - 1] + 3)
      if (y > 0) v = Math.min(v, d[i - w] + 3)
      if (x > 0 && y > 0) v = Math.min(v, d[i - w - 1] + 4)
      if (x < w - 1 && y > 0) v = Math.min(v, d[i - w + 1] + 4)
      d[i] = v
    }
  }
  for (let y = h - 1; y >= 0; y--) {
    for (let x = w - 1; x >= 0; x--) {
      const i = y * w + x
      if (d[i] === 0) continue
      let v = d[i]
      if (x < w - 1) v = Math.min(v, d[i + 1] + 3)
      if (y < h - 1) v = Math.min(v, d[i + w] + 3)
      if (x < w - 1 && y < h - 1) v = Math.min(v, d[i + w + 1] + 4)
      if (x > 0 && y < h - 1) v = Math.min(v, d[i + w - 1] + 4)
      d[i] = v
    }
  }
  return d
}

export function meanEdgeDistance(
  from: Uint8Array,
  to: Uint8Array,
  w: number,
  h: number
): number {
  const dist = distanceTransform(to, w, h)
  // 输出图没有任何边缘时距离变换残留 Infinity；用覆盖 Chamfer 上界的有限值惩罚，
  // 既不会把平均值爆成上千万像素，也明确表示「所有参考边缘都找不到」。
  // maxDistance 必须 >= Chamfer 真实上界（3*max(w,h)+4*min(w,h)）/3，否则会低估空白图惩罚。
  const maxDistance = (3 * Math.max(w, h) + 4 * Math.min(w, h)) / 3
  let sum = 0
  let count = 0
  for (let i = 0; i < from.length; i++) {
    if (!from[i]) continue
    sum += Number.isFinite(dist[i]) ? dist[i] / 3 : maxDistance
    count++
  }
  return count === 0 ? 0 : sum / count
}

export interface ScoreOptions {
  /** 边缘阈值占最大梯度的比例，默认 0.2 */
  thresholdRatio?: number
  /** IoU 合格线，默认 0.6；白模线稿与成品图之间建议 0.5–0.7 标定 */
  iouThreshold?: number
}

export function scoreStructure(
  reference: GrayImage,
  output: GrayImage,
  opts: ScoreOptions = {}
): StructureScore {
  const thresholdRatio = opts.thresholdRatio ?? 0.2
  const threshold = opts.iouThreshold ?? 0.6

  const out = resizeGray(output, reference.width, reference.height)
  const refMask = dilate(sobelEdgeMask(reference, thresholdRatio), reference.width, reference.height)
  const outMask = dilate(sobelEdgeMask(out, thresholdRatio), reference.width, reference.height)

  const iou = edgeIoU(refMask, outMask)
  const meanEdgeDistancePx = meanEdgeDistance(refMask, outMask, reference.width, reference.height)

  return {
    iou: Number(iou.toFixed(3)),
    meanEdgeDistancePx: Number(meanEdgeDistancePx.toFixed(2)),
    ok: iou >= threshold,
    width: reference.width,
    height: reference.height
  }
}

export function scoreStructureFiles(
  referencePath: string,
  outputPath: string,
  opts: ScoreOptions = {}
): StructureScore {
  const reference = decodeImageToGray(readFileSync(referencePath))
  const output = decodeImageToGray(readFileSync(outputPath))
  return scoreStructure(reference, output, opts)
}
