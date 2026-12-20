import { PNG } from 'pngjs'
import jpeg from 'jpeg-js'
import type { RgbaImage } from './modelingAcceptance'

export type { RgbaImage } from './modelingAcceptance'

/**
 * 本地高清放大（画布生成节点「高清放大」）：
 * 只做确定性的像素级重采样（Lanczos3）与轻度锐化，不调用生图模型，
 * 因此不会改变画面内容、不产生幻觉，适合交付前把 1024/1536 级效果图放大到 2K/4K。
 */

/** 放大后的最大边长（与画布 2× 导出上限一致，避免超大图占满内存） */
export const MAX_UPSCALE_DIM = 4096
export const MAX_UPSCALE_FACTOR = 4

/** 解码 PNG / JPEG（与 imageOverlay 口径一致；WebP/GIF 不支持时给出明确提示）
 *  label 为调用方功能名（默认「高清放大」），用于拼出对应场景的报错文案。 */
export function decodeRgbaBuffer(buf: Buffer, label = '高清放大'): RgbaImage {
  if (buf.length >= 4 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    const png = PNG.sync.read(buf)
    return { data: new Uint8Array(png.data), width: png.width, height: png.height }
  }
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xd8) {
    const raw = jpeg.decode(buf, { useTArray: true, formatAsRGBA: true })
    return { data: new Uint8Array(raw.data), width: raw.width, height: raw.height }
  }
  throw new Error(`${label}仅支持 PNG / JPG / JPEG 图片（WebP / GIF 请先转为 PNG）`)
}

export function encodePngBuffer(img: RgbaImage): Buffer {
  const png = new PNG({ width: img.width, height: img.height })
  png.data = Buffer.from(img.data)
  return PNG.sync.write(png)
}

function clampChannel(v: number): number {
  return v < 0 ? 0 : v > 255 ? 255 : Math.round(v)
}

function lanczosWeight(x: number, a: number): number {
  const ax = Math.abs(x)
  if (ax < 1e-8) return 1
  if (ax >= a) return 0
  const px = Math.PI * x
  return (a * Math.sin(px) * Math.sin(px / a)) / (px * px)
}

interface Tap {
  start: number
  weights: Float32Array
}

/** 为一维重采样预计算每个目标像素的源起点与归一化权重 */
function buildTaps(srcLen: number, dstLen: number, a = 3): Tap[] {
  const scale = srcLen / dstLen
  const support = a * Math.max(1, scale)
  const taps: Tap[] = new Array(dstLen)
  for (let i = 0; i < dstLen; i++) {
    const center = (i + 0.5) * scale - 0.5
    const left = Math.max(0, Math.ceil(center - support))
    const right = Math.min(srcLen - 1, Math.floor(center + support))
    const count = Math.max(1, right - left + 1)
    const weights = new Float32Array(count)
    let sum = 0
    for (let k = 0; k < count; k++) {
      const w = lanczosWeight((left + k - center) / Math.max(1, scale), a)
      weights[k] = w
      sum += w
    }
    if (Math.abs(sum) > 1e-8) {
      for (let k = 0; k < count; k++) weights[k] /= sum
    }
    taps[i] = { start: left, weights }
  }
  return taps
}

function resampleHorizontal(src: RgbaImage, dstW: number): RgbaImage {
  const taps = buildTaps(src.width, dstW)
  const out = new Uint8Array(dstW * src.height * 4)
  for (let y = 0; y < src.height; y++) {
    const srcRow = y * src.width * 4
    const dstRow = y * dstW * 4
    for (let x = 0; x < dstW; x++) {
      const tap = taps[x]
      let r = 0
      let g = 0
      let b = 0
      let a = 0
      for (let k = 0; k < tap.weights.length; k++) {
        const si = srcRow + (tap.start + k) * 4
        const w = tap.weights[k]
        r += src.data[si] * w
        g += src.data[si + 1] * w
        b += src.data[si + 2] * w
        a += src.data[si + 3] * w
      }
      const di = dstRow + x * 4
      out[di] = clampChannel(r)
      out[di + 1] = clampChannel(g)
      out[di + 2] = clampChannel(b)
      out[di + 3] = clampChannel(a)
    }
  }
  return { data: out, width: dstW, height: src.height }
}

function resampleVertical(src: RgbaImage, dstH: number): RgbaImage {
  const taps = buildTaps(src.height, dstH)
  const out = new Uint8Array(src.width * dstH * 4)
  const rowStride = src.width * 4
  for (let y = 0; y < dstH; y++) {
    const tap = taps[y]
    const dstRow = y * rowStride
    for (let x = 0; x < src.width; x++) {
      let r = 0
      let g = 0
      let b = 0
      let a = 0
      const xoff = x * 4
      for (let k = 0; k < tap.weights.length; k++) {
        const si = (tap.start + k) * rowStride + xoff
        const w = tap.weights[k]
        r += src.data[si] * w
        g += src.data[si + 1] * w
        b += src.data[si + 2] * w
        a += src.data[si + 3] * w
      }
      const di = dstRow + xoff
      out[di] = clampChannel(r)
      out[di + 1] = clampChannel(g)
      out[di + 2] = clampChannel(b)
      out[di + 3] = clampChannel(a)
    }
  }
  return { data: out, width: src.width, height: dstH }
}

/** Lanczos3 缩放（先横后纵；与最近邻相比边缘更干净，适合放大交付图） */
export function lanczosResizeRgba(src: RgbaImage, dstW: number, dstH: number): RgbaImage {
  if (dstW <= 0 || dstH <= 0) throw new Error('目标尺寸必须为正')
  if (src.width === dstW && src.height === dstH) {
    return { data: new Uint8Array(src.data), width: dstW, height: dstH }
  }
  const horizontal = src.width === dstW ? src : resampleHorizontal(src, dstW)
  return horizontal.height === dstH ? horizontal : resampleVertical(horizontal, dstH)
}

/** 轻度 USM 锐化：只作用于 RGB，alpha 原样保留；放大后补偿重采样带来的边缘发软 */
export function sharpenRgba(src: RgbaImage, amount = 0.35): RgbaImage {
  const { width: w, height: h, data } = src
  const out = new Uint8Array(data)
  const a = Math.max(0, amount)
  if (a === 0 || w < 3 || h < 3) return { data: out, width: w, height: h }
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = (y * w + x) * 4
      for (let c = 0; c < 3; c++) {
        const center = data[i + c]
        const neighbors =
          (data[i - w * 4 + c] +
            data[i + w * 4 + c] +
            data[i - 4 + c] +
            data[i + 4 + c]) /
          4
        out[i + c] = clampChannel(center + a * (center - neighbors))
      }
    }
  }
  return { data: out, width: w, height: h }
}

export interface UpscaleResult {
  buf: Buffer
  width: number
  height: number
  /** 实际生效倍率（原图过大受 MAX_UPSCALE_DIM 限制时会小于请求倍率） */
  scale: number
  requestedFactor: number
}

/**
 * 放大图片字节流：按请求倍率放大，最大边不超过 maxDim；
 * 原图已达到上限时明确报错（不静默返回原图冒充放大结果）。
 */
export function upscaleImageBuffer(
  buf: Buffer,
  opts: { factor: number; sharpen?: boolean; maxDim?: number }
): UpscaleResult {
  const maxDim = opts.maxDim ?? MAX_UPSCALE_DIM
  const factor = Math.max(1, Math.min(MAX_UPSCALE_FACTOR, Math.round(opts.factor || 2)))
  const src = decodeRgbaBuffer(buf)
  const scale = Math.min(factor, maxDim / Math.max(src.width, src.height))
  if (scale <= 1.0001) {
    throw new Error(
      `原图尺寸 ${src.width}×${src.height} 已达到或超过放大上限 ${maxDim}px，无法继续放大`
    )
  }
  const dstW = Math.max(1, Math.round(src.width * scale))
  const dstH = Math.max(1, Math.round(src.height * scale))
  let out = lanczosResizeRgba(src, dstW, dstH)
  if (opts.sharpen !== false) out = sharpenRgba(out, 0.35)
  return {
    buf: encodePngBuffer(out),
    width: dstW,
    height: dstH,
    scale,
    requestedFactor: factor
  }
}
