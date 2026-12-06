import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import jpeg from 'jpeg-js'
import { PNG } from 'pngjs'
import { composeOverlayPng, composeSideBySidePng, readRgbaImage } from '../src/runtime/tools/imageOverlay'

function makePng(path: string, w: number, h: number, rgb: [number, number, number]): void {
  const png = new PNG({ width: w, height: h })
  for (let i = 0; i < w * h; i++) {
    png.data[i * 4] = rgb[0]
    png.data[i * 4 + 1] = rgb[1]
    png.data[i * 4 + 2] = rgb[2]
    png.data[i * 4 + 3] = 255
  }
  writeFileSync(path, PNG.sync.write(png))
}

function makeJpg(path: string, w: number, h: number, rgb: [number, number, number]): void {
  const data = Buffer.alloc(w * h * 4)
  for (let i = 0; i < w * h; i++) {
    data[i * 4] = rgb[0]
    data[i * 4 + 1] = rgb[1]
    data[i * 4 + 2] = rgb[2]
    data[i * 4 + 3] = 255
  }
  writeFileSync(path, jpeg.encode({ data, width: w, height: h }, 90).data)
}

describe('imageOverlay：JPG 参考图', () => {
  let dir: string

  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'overlay-')) })
  afterEach(() => { rmSync(dir, { recursive: true, force: true }) })

  it('按文件头解码 JPG 为 RGBA', () => {
    const jpgPath = join(dir, 'ref.jpg')
    makeJpg(jpgPath, 4, 4, [200, 100, 50])
    const img = readRgbaImage(jpgPath)
    expect(img.width).toBe(4)
    expect(img.height).toBe(4)
    expect(img.data[0]).toBeGreaterThan(180)
    expect(img.data[2]).toBeLessThan(80)
  })

  it('JPG 基准图 + PNG 待比对图可合成 overlay', () => {
    const base = join(dir, 'ref.jpg')
    const top = join(dir, 'render.png')
    const out = join(dir, 'out.png')
    makeJpg(base, 8, 8, [255, 255, 255])
    makePng(top, 8, 8, [0, 0, 0])

    const res = composeOverlayPng({ basePath: base, topPath: top, outPath: out, alpha: 0.5 })

    expect(res.width).toBe(8)
    expect(res.height).toBe(8)
    const decoded = PNG.sync.read(readFileSync(out))
    expect(decoded.data[0]).toBeGreaterThan(80)
    expect(decoded.data[0]).toBeLessThan(180)
  })

  it('两张 JPG 可合成 side-by-side', () => {
    const left = join(dir, 'a.jpeg')
    const right = join(dir, 'b.jpg')
    const out = join(dir, 'side.png')
    makeJpg(left, 4, 4, [255, 0, 0])
    makeJpg(right, 4, 4, [0, 0, 255])

    const res = composeSideBySidePng({ leftPath: left, rightPath: right, outPath: out })

    expect(res.width).toBe(16) // 4 + 8px 间隔 + 4
    expect(res.height).toBe(4)
    const decoded = PNG.sync.read(readFileSync(out))
    expect(decoded.data[0]).toBeGreaterThan(180)
    expect(decoded.data[(12 + 0) * 4 + 2]).toBeGreaterThan(180)
  })

  it('未知格式给出明确提示', () => {
    const p = join(dir, 'x.webp')
    writeFileSync(p, 'RIFFxxxxWEBP')
    expect(() => readRgbaImage(p)).toThrow('仅支持 PNG / JPG / JPEG')
  })
})
