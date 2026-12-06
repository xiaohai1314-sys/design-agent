import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import jpeg from 'jpeg-js'
import { PNG } from 'pngjs'
import { decodeImageToGray, scoreStructureFiles } from '../src/shared/structureScore'

function makePng(path: string, size: number, fill: (x: number, y: number) => number): void {
  const png = new PNG({ width: size, height: size })
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const v = fill(x, y)
      png.data[(y * size + x) * 4] = v
      png.data[(y * size + x) * 4 + 1] = v
      png.data[(y * size + x) * 4 + 2] = v
      png.data[(y * size + x) * 4 + 3] = 255
    }
  }
  writeFileSync(path, PNG.sync.write(png))
}

describe('structureScore 图片解码', () => {
  let dir: string
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'struct-')) })
  afterEach(() => { rmSync(dir, { recursive: true, force: true }) })

  it('JPG 解码为灰度且尺寸正确', () => {
    const raw = Buffer.alloc(8 * 8 * 4)
    for (let i = 0; i < 64; i++) {
      raw[i * 4] = 128; raw[i * 4 + 1] = 128; raw[i * 4 + 2] = 128; raw[i * 4 + 3] = 255
    }
    const jpg = join(dir, 'a.jpg')
    writeFileSync(jpg, jpeg.encode({ data: raw, width: 8, height: 8 }, 95).data)
    const gray = decodeImageToGray(readFileSync(jpg))
    expect(gray.width).toBe(8)
    expect(gray.height).toBe(8)
    expect(gray.data[0]).toBeGreaterThan(110)
    expect(gray.data[0]).toBeLessThan(145)
  })

  it('JPG 参考图与 PNG 渲染图可计算结构分', () => {
    const ref = join(dir, 'ref.jpg')
    const out = join(dir, 'out.png')
    const pattern = (x: number, y: number): number => (x < 16 ? 255 : 0)
    makePng(out, 32, pattern)
    const raw = Buffer.alloc(32 * 32 * 4)
    for (let y = 0; y < 32; y++) {
      for (let x = 0; x < 32; x++) {
        const v = pattern(x, y)
        const i = (y * 32 + x) * 4
        raw[i] = v; raw[i + 1] = v; raw[i + 2] = v; raw[i + 3] = 255
      }
    }
    writeFileSync(ref, jpeg.encode({ data: raw, width: 32, height: 32 }, 95).data)
    const score = scoreStructureFiles(ref, out)
    expect(score.width).toBe(32)
    expect(score.iou).toBeGreaterThan(0)
    expect(score.meanEdgeDistancePx).toBeGreaterThanOrEqual(0)
  })

  it('不支持的格式给出明确错误', () => {
    const p = join(dir, 'x.webp')
    writeFileSync(p, 'RIFFxxxxWEBP')
    expect(() => decodeImageToGray(readFileSync(p))).toThrow('仅支持 PNG / JPG')
  })
})
