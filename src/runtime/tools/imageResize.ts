import { PNG } from 'pngjs'
import jpeg from 'jpeg-js'

type Rgba = { width: number; height: number; data: Uint8Array }

function decodeRgba(buf: Buffer, mime: string): Rgba {
  if (mime === 'image/png') {
    const png = PNG.sync.read(buf)
    return { width: png.width, height: png.height, data: png.data }
  }
  const img = jpeg.decode(buf, { useTArray: true })
  return { width: img.width, height: img.height, data: img.data }
}

function resizeNearest(src: Rgba, dstW: number, dstH: number): Rgba {
  const out = new Uint8Array(dstW * dstH * 4)
  for (let y = 0; y < dstH; y++) {
    const sy = Math.min(src.height - 1, Math.floor((y * src.height) / dstH))
    for (let x = 0; x < dstW; x++) {
      const sx = Math.min(src.width - 1, Math.floor((x * src.width) / dstW))
      const si = (sy * src.width + sx) * 4
      const di = (y * dstW + x) * 4
      out[di] = src.data[si]
      out[di + 1] = src.data[si + 1]
      out[di + 2] = src.data[si + 2]
      out[di + 3] = src.data[si + 3]
    }
  }
  return { width: dstW, height: dstH, data: out }
}

function encodeJpegUnderLimit(
  src: Rgba,
  maxBytes: number,
  maxDim: number
): { buf: Buffer; mime: string } | null {
  let scale = Math.min(1, maxDim / Math.max(src.width, src.height))
  for (let attempt = 0; attempt < 3; attempt++) {
    const w = Math.max(1, Math.round(src.width * scale))
    const h = Math.max(1, Math.round(src.height * scale))
    const img = w === src.width && h === src.height ? src : resizeNearest(src, w, h)
    const quality = attempt === 0 ? 78 : attempt === 1 ? 64 : 48
    const encoded = jpeg.encode({ data: img.data, width: img.width, height: img.height }, quality)
    const out = Buffer.from(encoded.data)
    if (out.byteLength <= maxBytes) return { buf: out, mime: 'image/jpeg' }
    scale *= 0.7
  }
  return null
}

/**
 * 超过体积上限的 PNG/JPEG 按最大边缩放并重编码为 JPEG，
 * 避免审图或视频首/尾帧 Base64 请求体过大（413）。解码失败（如 WebP）返回 null。
 */
export function compressImageUnderLimit(
  buf: Buffer,
  mime: string,
  maxBytes: number,
  maxDim = 2048
): { buf: Buffer; mime: string } | null {
  if (buf.byteLength <= maxBytes) return { buf, mime }
  try {
    return encodeJpegUnderLimit(decodeRgba(buf, mime), maxBytes, maxDim)
  } catch {
    // 非 pngjs/jpeg-js 支持格式（如 WebP）返回 null，由调用方决定是否透传或跳过
  }
  return null
}

/**
 * 不管原图是否超限，都转成 JPEG（必要时缩放）。
 * 部分视觉模型/中转只认 JPEG，PNG 会报「图片无法识别」，此时用它重试一次。
 */
export function forceJpegUnderLimit(
  buf: Buffer,
  mime: string,
  maxBytes: number,
  maxDim = 2048
): { buf: Buffer; mime: string } | null {
  try {
    return encodeJpegUnderLimit(decodeRgba(buf, mime), maxBytes, maxDim)
  } catch {
    return null
  }
}
