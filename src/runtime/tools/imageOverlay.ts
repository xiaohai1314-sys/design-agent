import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { PNG } from 'pngjs'
import jpeg from 'jpeg-js'
import {
  blendRgba,
  resizeNearestRgba,
  sideBySideRgba,
  type RgbaImage
} from './modelingAcceptance'

/**
 * 叠图 / 并排合成的 IO 层（建模真实度第 1 项）：用仓库既有依赖 pngjs 解码两张
 * PNG，像素数学在 modelingAcceptance.ts（纯函数、可单测），这里只做读写与
 * 画布对齐。验收闭环里把「同机位渲染图」与「参考图」合成：
 * - overlay：两图拉到同一画布后 50% 混合，错位会显影成重影；
 * - sideBySide：等高并排，供同屏对照。
 * 输入支持 PNG / JPG / JPEG（设计师发来的参考图绝大多数是 JPG），输出统一为 PNG。
 * WebP 未接入：runtime 是独立子进程，不能调用 Electron 主进程的 nativeImage。
 */

export function readRgbaImage(path: string): RgbaImage {
  const buf = readFileSync(path)
  if (buf[0] === 0xff && buf[1] === 0xd8) {
    const raw = jpeg.decode(buf, { useTArray: true, formatAsRGBA: true })
    return { data: new Uint8Array(raw.data), width: raw.width, height: raw.height }
  }
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    const png = PNG.sync.read(buf)
    return { data: new Uint8Array(png.data), width: png.width, height: png.height }
  }
  throw new Error('仅支持 PNG / JPG / JPEG 参考图（WebP 请先在外部转成 PNG）')
}

function writePng(path: string, img: RgbaImage): void {
  const png = new PNG({ width: img.width, height: img.height })
  png.data = Buffer.from(img.data)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, PNG.sync.write(png))
}

export function composeOverlayPng(params: {
  basePath: string
  topPath: string
  outPath: string
  alpha?: number
}): { outPath: string; width: number; height: number } {
  const base = readRgbaImage(params.basePath)
  const topRaw = readRgbaImage(params.topPath)
  const top = resizeNearestRgba(topRaw, base.width, base.height)
  const out = blendRgba(top, base, params.alpha ?? 0.5)
  writePng(params.outPath, out)
  return { outPath: params.outPath, width: out.width, height: out.height }
}

export function composeSideBySidePng(params: {
  leftPath: string
  rightPath: string
  outPath: string
}): { outPath: string; width: number; height: number } {
  const out = sideBySideRgba(readRgbaImage(params.leftPath), readRgbaImage(params.rightPath))
  writePng(params.outPath, out)
  return { outPath: params.outPath, width: out.width, height: out.height }
}
