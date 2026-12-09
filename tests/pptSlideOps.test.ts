import { copyFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import JSZip from 'jszip'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { applyPptOperationsToFile } from '../src/main/pptPatcher'
import { parsePptxDeck } from '../src/shared/pptParser'

/**
 * 增页 / 排序：只改 presentation.xml 的 sldIdLst、关系表与 Content_Types。
 * 最容易踩的坑是「文件写对了但 PowerPoint 报损坏」——多因漏了 Content_Types Override
 * 或 sldId 重复，所以这里直接查包结构，而不只看解析结果。
 */

const FIXTURE = join(process.cwd(), 'scripts', 'fixtures', 'ppt', 'sample.pptx')
let sandbox = ''
let deckPath = ''

beforeEach(() => {
  sandbox = mkdtempSync(join(tmpdir(), 'ppt-slide-ops-'))
  deckPath = join(sandbox, 'deck.pptx')
  copyFileSync(FIXTURE, deckPath)
})
afterEach(() => {
  rmSync(sandbox, { recursive: true, force: true })
})

const readPres = async (): Promise<string> =>
  (await JSZip.loadAsync(readFileSync(deckPath))).file('ppt/presentation.xml')!.async('string')

const readCt = async (): Promise<string> =>
  (await JSZip.loadAsync(readFileSync(deckPath))).file('[Content_Types].xml')!.async('string')

const slideCount = async (): Promise<number> =>
  Object.keys((await JSZip.loadAsync(readFileSync(deckPath))).files).filter((n) =>
    /^ppt\/slides\/slide\d+\.xml$/.test(n)
  ).length

describe('add_slide（复制当前页）', () => {
  it('页数 +1，且新页在播放顺序里紧跟原页', async () => {
    const before = await parsePptxDeck(readFileSync(deckPath))
    const srcId = before.slides[0].slideId
    const srcCount = await slideCount()

    const res = await applyPptOperationsToFile(deckPath, [
      { op: 'add_slide', slideId: srcId }
    ])
    expect(res.ok).toBe(true)
    expect(res.appliedCount).toBe(1)
    expect(await slideCount()).toBe(srcCount + 1)

    const after = await parsePptxDeck(readFileSync(deckPath))
    expect(after.slides.length).toBe(before.slides.length + 1)
    // 复制页紧跟在源页之后：两页内容一致
    expect(after.slides[1].elements.length).toBe(after.slides[0].elements.length)
  })

  it('新页在 Content_Types 里登记了 Override（否则 PowerPoint 报损坏）', async () => {
    const before = await parsePptxDeck(readFileSync(deckPath))
    await applyPptOperationsToFile(deckPath, [{ op: 'add_slide', slideId: before.slides[0].slideId }])
    const ct = await readCt()
    const slides = await slideCount()
    for (let i = 1; i <= slides; i++) {
      expect(ct).toContain(`PartName="/ppt/slides/slide${i}.xml"`)
    }
  })

  it('sldId 不重复，关系表里每条 slide 关系都有对应文件', async () => {
    const before = await parsePptxDeck(readFileSync(deckPath))
    await applyPptOperationsToFile(deckPath, [{ op: 'add_slide', slideId: before.slides[0].slideId }])
    const pres = await readPres()
    const ids = [...pres.matchAll(/<p:sldId\b[^>]*\bid="(\d+)"/g)].map((m) => m[1])
    expect(new Set(ids).size).toBe(ids.length)

    const zip = await JSZip.loadAsync(readFileSync(deckPath))
    const rels = await zip.file('ppt/_rels/presentation.xml.rels')!.async('string')
    for (const m of rels.matchAll(/Type="[^"]*\/slide"[^>]*Target="([^"]+)"/g)) {
      expect(zip.file(`ppt/${m[1]}`)).toBeTruthy()
    }
  })
})

describe('move_slide（排序）', () => {
  it('把末页移到首位，播放顺序随之改变', async () => {
    const before = await parsePptxDeck(readFileSync(deckPath))
    expect(before.slides.length).toBeGreaterThanOrEqual(2)
    const lastId = before.slides[before.slides.length - 1].slideId
    const lastFirstText = before.slides[before.slides.length - 1].elements.find((e) => e.text)?.text

    const res = await applyPptOperationsToFile(deckPath, [
      { op: 'move_slide', slideId: lastId, toIndex: 0 }
    ])
    expect(res.ok).toBe(true)

    const after = await parsePptxDeck(readFileSync(deckPath))
    expect(after.slides[0].elements.find((e) => e.text)?.text).toBe(lastFirstText)
    // 页数不变
    expect(after.slides.length).toBe(before.slides.length)
  })

  it('越界索引被夹取，不会丢页或错位', async () => {
    const before = await parsePptxDeck(readFileSync(deckPath))
    const firstId = before.slides[0].slideId
    const res = await applyPptOperationsToFile(deckPath, [
      { op: 'move_slide', slideId: firstId, toIndex: 999 }
    ])
    expect(res.ok).toBe(true)
    const after = await parsePptxDeck(readFileSync(deckPath))
    expect(after.slides.length).toBe(before.slides.length)
  })
})

describe('增页后再删页，包结构仍然自洽', () => {
  it('删掉刚复制出来的页，页数回到原值', async () => {
    const before = await parsePptxDeck(readFileSync(deckPath))
    const srcCount = await slideCount()
    await applyPptOperationsToFile(deckPath, [{ op: 'add_slide', slideId: before.slides[0].slideId }])
    const mid = await parsePptxDeck(readFileSync(deckPath))
    expect(mid.slides.length).toBe(before.slides.length + 1)

    await applyPptOperationsToFile(deckPath, [{ op: 'delete_slide', slideId: mid.slides[1].slideId }])
    expect(await slideCount()).toBe(srcCount)
    const after = await parsePptxDeck(readFileSync(deckPath))
    expect(after.slides.length).toBe(before.slides.length)
  })
})
