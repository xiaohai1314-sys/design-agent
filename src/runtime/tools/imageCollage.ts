import type { RgbaImage } from './modelingAcceptance'
import { decodeRgbaBuffer, encodePngBuffer, lanczosResizeRgba } from './imageUpscale'

/**
 * 分镜拼图（画布「分镜拼图」生成节点）：把多格分镜合成一张网格图。
 * 像素合成是纯函数（可单测），IO 只在 composeGridBuffers 里做解码/编码。
 */

/** 拼图输出最大边长（与高清放大上限一致，避免 6 格高分辨率子图拼出超大 RGBA 缓冲） */
export const MAX_COLLAGE_DIM = 4096

/** 按格数决定列数：1 格单列，2-3 格并排，4 格 2×2，5-6 格 3 列两行 */
export function gridColumns(count: number): number {
  if (count <= 1) return 1
  if (count <= 3) return count
  return Math.ceil(count / 2)
}

function blitCell(canvas: RgbaImage, cell: RgbaImage, ox: number, oy: number): void {
  for (let y = 0; y < cell.height; y++) {
    const srcOff = y * cell.width * 4
    const dstOff = ((oy + y) * canvas.width + ox) * 4
    canvas.data.set(cell.data.subarray(srcOff, srcOff + cell.width * 4), dstOff)
  }
}

/** 等比缩放并居中放入 cellW×cellH 的白底格子（不拉伸变形） */
function fitIntoCell(src: RgbaImage, cellW: number, cellH: number): RgbaImage {
  const cell: RgbaImage = {
    data: new Uint8Array(cellW * cellH * 4).fill(255),
    width: cellW,
    height: cellH
  }
  const scale = Math.min(cellW / src.width, cellH / src.height)
  const w = Math.max(1, Math.round(src.width * scale))
  const h = Math.max(1, Math.round(src.height * scale))
  const resized = w === src.width && h === src.height ? src : lanczosResizeRgba(src, w, h)
  const ox = Math.floor((cellW - w) / 2)
  const oy = Math.floor((cellH - h) / 2)
  blitCell(cell, resized, ox, oy)
  return cell
}

export function composeGridRgba(
  images: RgbaImage[],
  opts: { cols?: number; gap?: number; background?: number; maxDim?: number } = {}
): RgbaImage {
  if (images.length === 0) throw new Error('分镜拼图至少需要一张图片')
  const cols = Math.max(1, Math.min(images.length, opts.cols ?? gridColumns(images.length)))
  const rows = Math.ceil(images.length / cols)
  const gap = Math.max(0, opts.gap ?? 12)
  const bg = opts.background ?? 255
  const maxDim = Math.max(1, Math.floor(opts.maxDim ?? MAX_COLLAGE_DIM))
  const naturalCellW = Math.max(...images.map((i) => i.width))
  const naturalCellH = Math.max(...images.map((i) => i.height))
  // 输出上限：若拼图最大边会超过 maxDim，等比缩小单格尺寸（同时压缩格缝），避免分配超大缓冲
  const maxCells = Math.max(cols, rows)
  const effectiveGap =
    maxCells > 1
      ? Math.min(gap, Math.max(0, Math.floor((maxDim - maxCells) / (maxCells - 1))))
      : gap
  const availW = Math.max(1, maxDim - (cols - 1) * effectiveGap)
  const availH = Math.max(1, maxDim - (rows - 1) * effectiveGap)
  const fit = Math.min(1, availW / (cols * naturalCellW), availH / (rows * naturalCellH))
  const cellW = Math.max(1, Math.floor(naturalCellW * fit))
  const cellH = Math.max(1, Math.floor(naturalCellH * fit))
  const width = cols * cellW + (cols - 1) * effectiveGap
  const height = rows * cellH + (rows - 1) * effectiveGap
  const canvas: RgbaImage = {
    data: new Uint8Array(width * height * 4).fill(bg),
    width,
    height
  }
  images.forEach((img, idx) => {
    const col = idx % cols
    const row = Math.floor(idx / cols)
    const cell = fitIntoCell(img, cellW, cellH)
    blitCell(canvas, cell, col * (cellW + effectiveGap), row * (cellH + effectiveGap))
  })
  return canvas
}

export function composeGridBuffers(
  bufs: Buffer[],
  opts: { cols?: number; gap?: number; maxDim?: number; label?: string } = {}
): { buf: Buffer; width: number; height: number } {
  const images = bufs.map((b) => decodeRgbaBuffer(b, opts.label ?? '分镜拼图'))
  const out = composeGridRgba(images, opts)
  return { buf: encodePngBuffer(out), width: out.width, height: out.height }
}
