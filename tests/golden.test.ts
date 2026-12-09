import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { parseDxfPreview } from '../src/main/cadParse'
import { parsePptxDeck } from '@shared/pptParser'
import { extFromImageMagic, imagePathWithMagicExt } from '../src/runtime/tools/imageMagic'

/**
 * 黄金样例：输入 + 期望输出放在 tests/golden/cases/<case>/，
 * 守住准确度类修复（DXF 图元、OOXML 容错、错误页拒绝）。
 * 修复准确度类 P0 时必须新增一个对应样例。
 */
const CASES = join(process.cwd(), 'tests', 'golden', 'cases')
const readInput = (dir: string, file: string): Buffer => readFileSync(join(CASES, dir, file))
const readExpected = <T>(dir: string): T =>
  JSON.parse(readInput(dir, 'expected.json').toString('utf8')) as T

describe('黄金样例：DXF 嵌套块 / Bulge / HATCH 多段线边界', () => {
  it('图元数量、包围盒、图层与弧段离散与期望一致', () => {
    const expected = readExpected<{
      entityTotal: number
      bbox: { minX: number; minY: number; maxX: number; maxY: number }
      layers: string[]
      entityKinds: string[]
      pointCounts: number[]
    }>('dxf-nested-bulge-hatch')
    const res = parseDxfPreview(readInput('dxf-nested-bulge-hatch', 'input.dxf').toString('utf8'))
    expect(res.ok).toBe(true)
    if (!res.ok) return

    expect(res.entityTotal).toBe(expected.entityTotal)
    expect(res.bbox).toEqual(expected.bbox)
    expect((res.layers ?? []).map((l) => l.name).sort()).toEqual([...expected.layers].sort())
    expect((res.entities ?? []).map((e) => e.kind).sort()).toEqual([...expected.entityKinds].sort())
    const pointCounts = (res.entities ?? [])
      .map((e) => (e.kind === 'polyline' ? e.pts.length : 0))
      .sort((a, b) => a - b)
    expect(pointCounts).toEqual([...expected.pointCounts].sort((a, b) => a - b))
  })
})

describe('黄金样例：PPTX OOXML 容错（自闭合 <a:t/>、空段落、rPr 顺序）', () => {
  it('段落、文字与首段样式按期望解析', async () => {
    const expected = readExpected<{
      slideCount: number
      elementCount: number
      kind: string
      text: string
      paragraphs: string[]
      firstRun: { text: string; fontSizePt: number; bold: boolean }
      thirdParagraphRuns: Array<{ text: string; fontSizePt?: number; bold: boolean }>
    }>('pptx-ooxml-order')
    const deck = await parsePptxDeck(readInput('pptx-ooxml-order', 'input.pptx'))
    expect(deck.slides.length).toBe(expected.slideCount)
    const slide = deck.slides[0]
    expect(slide.elements.length).toBe(expected.elementCount)
    const el = slide.elements[0]
    expect(el.kind).toBe(expected.kind)
    expect(el.text).toBe(expected.text)
    expect(el.paragraphs.map((p) => p.text)).toEqual(expected.paragraphs)
    expect(el.paragraphs[0]?.runs[0]).toMatchObject(expected.firstRun)
    expect(el.paragraphs[2]?.runs).toEqual(expected.thirdParagraphRuns)
  })
})

describe('黄金样例：HTML 错误页不得当图片落盘', () => {
  it('无法识别魔数并明确拒绝', () => {
    const expected = readExpected<{ magic: string | null; errorPattern: string }>('image-html-error')
    const buf = readInput('image-html-error', 'input.html')
    expect(extFromImageMagic(buf)).toBe(expected.magic)
    expect(() => imagePathWithMagicExt('out.png', buf)).toThrow(expected.errorPattern)
  })
})
