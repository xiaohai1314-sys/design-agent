import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { copyFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parsePptxDeck } from '@shared/pptParser'
import JSZip from 'jszip'
import type { PptOperation } from '@shared/protocol'
import { applyPptOperationsToFile } from '../src/main/pptPatcher'

const FIXTURE = join(process.cwd(), 'scripts', 'fixtures', 'ppt', 'sample.pptx')
const PNG_B64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='

let sandbox = ''
let deckPath = ''

beforeAll(() => {
  sandbox = mkdtempSync(join(tmpdir(), 'ppt-patcher-test-'))
  deckPath = join(sandbox, 'sample.pptx')
  copyFileSync(FIXTURE, deckPath)
})

afterAll(() => {
  rmSync(sandbox, { recursive: true, force: true })
})

describe('applyPptOperationsToFile', () => {
  it('文字 / 样式 / 几何 / 背景 / 插入元素一次写回', async () => {
    const before = await parsePptxDeck(readFileSync(deckPath), true)
    const slide = before.slides[0]
    const title = slide.elements.find((e) => e.kind === 'text')
    expect(title).toBeTruthy()

    const ops: PptOperation[] = [
      { op: 'set_background', slideId: slide.slideId, colorHex: 'FF0000' },
      {
        op: 'insert_text',
        slideId: slide.slideId,
        text: '测试插入',
        xPct: 10,
        yPct: 10,
        wPct: 30,
        hPct: 12,
        fontSizePt: 20
      },
      { op: 'update_text', slideId: slide.slideId, elementId: title!.elementId, text: '标题改' },
      {
        op: 'update_style',
        slideId: slide.slideId,
        elementId: title!.elementId,
        fontSizePt: 24,
        bold: true,
        colorHex: '00FF00',
        align: 'center'
      },
      {
        op: 'update_geometry',
        slideId: slide.slideId,
        elementId: title!.elementId,
        xPct: 10,
        yPct: 20,
        wPct: 35,
        hPct: 12
      },
      {
        op: 'insert_image',
        slideId: slide.slideId,
        dataUrl: `data:image/png;base64,${PNG_B64}`,
        xPct: 60,
        yPct: 60,
        wPct: 20,
        hPct: 20
      }
    ]

    const res = await applyPptOperationsToFile(deckPath, ops)
    expect(res.ok).toBe(true)
    expect(res.appliedCount).toBe(ops.length)

    const after = await parsePptxDeck(readFileSync(deckPath), true)
    const out = after.slides[0]
    expect(out.backgroundHex).toBe('#FF0000')
    expect(out.elements.some((e) => e.text.includes('测试插入'))).toBe(true)
    expect(out.elements.filter((e) => e.kind === 'image').length).toBeGreaterThanOrEqual(1)

    const changed = out.elements.find((e) => e.text.endsWith('改'))
    expect(changed).toBeTruthy()
    expect(Math.abs(changed!.xPct - 10)).toBeLessThan(1)
    expect(Math.abs(changed!.wPct - 35)).toBeLessThan(1)
    expect(changed!.paragraphs[0]?.runs[0]?.fontSizePt).toBe(24)
    expect(changed!.paragraphs[0]?.runs[0]?.bold).toBe(true)
    expect(changed!.paragraphs[0]?.align).toBe('center')
  })

  it('置顶与删除元素', async () => {
    const before = await parsePptxDeck(readFileSync(deckPath), true)
    const slide = before.slides[0]
    const changed = slide.elements.find((e) => e.text.endsWith('改'))
    const other = slide.elements.find(
      (e) => e.elementId !== changed?.elementId && e.kind !== 'image'
    )
    expect(changed).toBeTruthy()
    expect(other).toBeTruthy()

    const res = await applyPptOperationsToFile(deckPath, [
      { op: 'reorder', slideId: slide.slideId, elementId: changed!.elementId, direction: 'front' },
      { op: 'delete_element', slideId: slide.slideId, elementId: other!.elementId }
    ])
    expect(res.ok).toBe(true)

    const after = await parsePptxDeck(readFileSync(deckPath), true)
    const els = after.slides[0].elements
    expect(els.some((e) => e.elementId === other!.elementId)).toBe(false)
    expect(els[els.length - 1]?.elementId).toBe(changed!.elementId)
  })

  it('删除幻灯片会同步清理 [Content_Types].xml 的 Override', async () => {
    const path = join(sandbox, 'delete-slide.pptx')
    copyFileSync(FIXTURE, path)
    const deck = await parsePptxDeck(readFileSync(path), true)
    const slide = deck.slides[0]
    const res = await applyPptOperationsToFile(path, [{ op: 'delete_slide', slideId: slide.slideId }])
    expect(res.ok).toBe(true)
    const zip = await JSZip.loadAsync(readFileSync(path))
    const ct = await zip.file('[Content_Types].xml')!.async('string')
    expect(ct).not.toMatch(/PartName="\/ppt\/slides\/slide1\.xml"/)
    expect(ct).toMatch(/PartName="\/ppt\/slides\/slide2\.xml"/)
  })
})
