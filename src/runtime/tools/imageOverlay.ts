import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { PNG } from 'pngjs'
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
 * 仅支持 PNG（宿主导出的验收图与参考图通常即为 PNG）。
 */

function readPng(path: string): RgbaImage {
  const png = PNG.sync.read(readFileSync(path))
  return { data: new Uint8Array(png.data), width: png.width, height: png.height }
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
  const base = readPng(params.basePath)
  const topRaw = readPng(params.topPath)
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
  const out = sideBySideRgba(readPng(params.leftPath), readPng(params.rightPath))
  writePng(params.outPath, out)
  return { outPath: params.outPath, width: out.width, height: out.height }
}
