import type { BlendMode, ChannelTransferMode } from '@shared/imageTaskPresets'
import type { RgbaImage } from './modelingAcceptance'
import { decodeRgbaBuffer, encodePngBuffer, lanczosResizeRgba } from './imageUpscale'

/**
 * 画布生成节点「叠加混合 / 通道迁移」的本地像素实现（可选项 6）：
 * 只做确定性的像素运算，不调用生图渠道，因此不消耗额度、不会改变画面构图。
 * 纯函数（blendRgbaImages / transferChannelsRgba）与缓冲区封装（compose*Buffers）分层，便于单测。
 */

/** 输出最大边长（与高清放大 / 拼图上限一致，避免超大图占满内存） */
export const MAX_BLEND_DIM = 4096

function clampByte(v: number): number {
  return v < 0 ? 0 : v > 255 ? 255 : Math.round(v)
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v
}

function luma(r: number, g: number, b: number): number {
  return 0.299 * r + 0.587 * g + 0.114 * b
}

/** 尺寸不一致时等比缩放铺满目标尺寸并居中裁切（cover），避免异比例图被拉伸变形 */
export function alignRgba(src: RgbaImage, width: number, height: number): RgbaImage {
  if (src.width === width && src.height === height) return src
  const scale = Math.max(width / src.width, height / src.height)
  const rw = Math.max(width, Math.round(src.width * scale))
  const rh = Math.max(height, Math.round(src.height * scale))
  const scaled = rw === src.width && rh === src.height ? src : lanczosResizeRgba(src, rw, rh)
  if (rw === width && rh === height) return scaled
  const ox = Math.floor((rw - width) / 2)
  const oy = Math.floor((rh - height) / 2)
  const out = new Uint8Array(width * height * 4)
  for (let y = 0; y < height; y++) {
    const srcOff = ((y + oy) * rw + ox) * 4
    out.set(scaled.data.subarray(srcOff, srcOff + width * 4), y * width * 4)
  }
  return { data: out, width, height }
}

function blendChannel(base: number, top: number, mode: BlendMode): number {
  switch (mode) {
    case 'multiply':
      return (base * top) / 255
    case 'screen':
      return 255 - ((255 - base) * (255 - top)) / 255
    case 'overlay':
      return base < 128
        ? (2 * base * top) / 255
        : 255 - (2 * (255 - base) * (255 - top)) / 255
    case 'darken':
      return Math.min(base, top)
    case 'lighten':
      return Math.max(base, top)
    case 'softLight': {
      const b = base / 255
      const s = top / 255
      if (s <= 0.5) return (b - (1 - 2 * s) * b * (1 - b)) * 255
      const d = b <= 0.25 ? ((16 * b - 12) * b + 4) * b : Math.sqrt(b)
      return (b + (2 * s - 1) * (d - b)) * 255
    }
    default:
      return top
  }
}

/**
 * 把 top 按 mode 与 opacity(0..1) 叠加到 base 上，返回新图（不修改输入）。
 * 采用非预乘 alpha 的标准 source-over 合成：
 * - ta = topA × opacity，outA = ta + ba × (1 - ta)；
 * - 混合色 co = (1 - ba) × Cs + ba × B(Cb, Cs)，透明底图处退化为源色（避免叠黑）；
 * - 输出 RGB = (co × ta + Cb × ba × (1 - ta)) / outA，按 outA 归一化。
 * ba = 1（不透明底图）时退化为 b × (1 - ta) + B × ta，与既有结果一致。
 */
export function blendRgbaImages(
  base: RgbaImage,
  top: RgbaImage,
  mode: BlendMode = 'normal',
  opacity = 0.5
): RgbaImage {
  const aligned = alignRgba(top, base.width, base.height)
  const alpha = clamp01(opacity)
  const out = new Uint8Array(base.data.length)
  for (let i = 0; i < base.data.length; i += 4) {
    const ba = base.data[i + 3] / 255
    const ta = (aligned.data[i + 3] / 255) * alpha
    const outA = ta + ba * (1 - ta)
    if (outA <= 0) {
      out[i] = 0
      out[i + 1] = 0
      out[i + 2] = 0
      out[i + 3] = 0
      continue
    }
    for (let c = 0; c < 3; c++) {
      const cb = base.data[i + c]
      const cs = aligned.data[i + c]
      const blended = blendChannel(cb, cs, mode)
      const co = (1 - ba) * cs + ba * blended
      out[i + c] = clampByte((co * ta + cb * ba * (1 - ta)) / outA)
    }
    out[i + 3] = clampByte(outA * 255)
  }
  return { data: out, width: base.width, height: base.height }
}

/** 统计不透明像素的 RGB 均值与标准差（Reinhard 全局色调匹配用） */
function channelStats(img: RgbaImage): { mean: number[]; std: number[] } {
  const sum = [0, 0, 0]
  const sumSq = [0, 0, 0]
  let n = 0
  for (let i = 0; i < img.data.length; i += 4) {
    if (img.data[i + 3] === 0) continue
    n += 1
    for (let c = 0; c < 3; c++) {
      const v = img.data[i + c]
      sum[c] += v
      sumSq[c] += v * v
    }
  }
  if (n === 0) return { mean: [0, 0, 0], std: [0, 0, 0] }
  const mean = sum.map((s) => s / n)
  const std = sumSq.map((s, c) => Math.sqrt(Math.max(0, s / n - mean[c] * mean[c])))
  return { mean, std }
}

/**
 * 通道迁移（strength 0..1 为强度）：
 * - color：保留底图明度，迁移通道源图的色相/饱和度（底图灰度 + 源图色差）；
 * - luma：保留底图色相/饱和度，迁移通道源图的明暗分布（源图明度 + 底图色差）；
 * - rgb：按强度直接混合源图 RGB 三通道；
 * - reinhard：全局色调匹配——按整图各通道均值/方差把底图映射到源图色调分布，不要求同机位、不出重影。
 */
export function transferChannelsRgba(
  base: RgbaImage,
  src: RgbaImage,
  mode: ChannelTransferMode = 'color',
  strength = 1
): RgbaImage {
  const k = clamp01(strength)
  const out = new Uint8Array(base.data.length)
  // Reinhard 只看整图统计量、不按像素坐标对齐：直接统计原始源图（跳过重采样，且保留边缘区域色彩信息）
  if (mode === 'reinhard') {
    const baseStats = channelStats(base)
    const srcStats = channelStats(src)
    for (let i = 0; i < base.data.length; i += 4) {
      for (let c = 0; c < 3; c++) {
        const ratio = baseStats.std[c] > 1e-6 ? srcStats.std[c] / baseStats.std[c] : 1
        const b = base.data[i + c]
        const target = (b - baseStats.mean[c]) * ratio + srcStats.mean[c]
        out[i + c] = clampByte(b + (target - b) * k)
      }
      out[i + 3] = base.data[i + 3]
    }
    return { data: out, width: base.width, height: base.height }
  }
  const aligned = alignRgba(src, base.width, base.height)
  for (let i = 0; i < base.data.length; i += 4) {
    const br = base.data[i]
    const bg = base.data[i + 1]
    const bb = base.data[i + 2]
    const sr = aligned.data[i]
    const sg = aligned.data[i + 1]
    const sb = aligned.data[i + 2]
    let tr: number
    let tg: number
    let tb: number
    if (mode === 'rgb') {
      tr = sr
      tg = sg
      tb = sb
    } else if (mode === 'luma') {
      const bl = luma(br, bg, bb)
      const sl = luma(sr, sg, sb)
      const d = sl - bl
      tr = br + d
      tg = bg + d
      tb = bb + d
    } else {
      const bl = luma(br, bg, bb)
      const sl = luma(sr, sg, sb)
      tr = bl + (sr - sl)
      tg = bl + (sg - sl)
      tb = bl + (sb - sl)
    }
    out[i] = clampByte(br + (tr - br) * k)
    out[i + 1] = clampByte(bg + (tg - bg) * k)
    out[i + 2] = clampByte(bb + (tb - bb) * k)
    out[i + 3] = base.data[i + 3]
  }
  return { data: out, width: base.width, height: base.height }
}

function fitMaxDim(img: RgbaImage): RgbaImage {
  const scale = Math.min(1, MAX_BLEND_DIM / Math.max(img.width, img.height))
  if (scale >= 1) return img
  return lanczosResizeRgba(
    img,
    Math.max(1, Math.round(img.width * scale)),
    Math.max(1, Math.round(img.height * scale))
  )
}

/** 多图叠加混合：第 1 张为底图，后续图片依次按同一模式与不透明度叠加，输出 PNG */
export function composeBlendBuffers(
  bufs: Buffer[],
  opts: { mode?: BlendMode; opacity?: number } = {}
): { buf: Buffer; width: number; height: number } {
  if (bufs.length < 2) throw new Error('叠加混合至少需要 2 张图片')
  const images = bufs.map((b) => decodeRgbaBuffer(b, '叠加混合'))
  let out = fitMaxDim(images[0])
  const mode = opts.mode ?? 'normal'
  const opacity = opts.opacity ?? 0.5
  for (let i = 1; i < images.length; i++) {
    out = blendRgbaImages(out, images[i], mode, opacity)
  }
  return { buf: encodePngBuffer(out), width: out.width, height: out.height }
}

/** 通道迁移：底图 + 通道源图，输出 PNG（尺寸以底图为准，超过上限先等比缩小） */
export function composeChannelTransferBuffers(
  baseBuf: Buffer,
  srcBuf: Buffer,
  opts: { mode?: ChannelTransferMode; strength?: number } = {}
): { buf: Buffer; width: number; height: number } {
  const base = fitMaxDim(decodeRgbaBuffer(baseBuf, '通道迁移'))
  const src = decodeRgbaBuffer(srcBuf, '通道迁移')
  const out = transferChannelsRgba(base, src, opts.mode ?? 'color', opts.strength ?? 1)
  return { buf: encodePngBuffer(out), width: out.width, height: out.height }
}
