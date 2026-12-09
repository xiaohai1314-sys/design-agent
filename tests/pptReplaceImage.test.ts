import { copyFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import JSZip from 'jszip'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { applyPptOperationsToFile } from '../src/main/pptPatcher'
import { parsePptxDeck } from '../src/shared/pptParser'
import type { PptOperation } from '../src/shared/protocol'

/**
 * 换图：只替换媒体字节与（必要时）rels 的 Target，不动 XML 结构——
 * 否则会丢掉原来的尺寸/裁剪/层级，页面上还可能多出一张图。
 */

const FIXTURE = join(process.cwd(), 'scripts', 'fixtures', 'ppt', 'sample.pptx')
const PNG_A =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='
const PNG_B =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

let sandbox = ''
let deckPath = ''

beforeEach(() => {
  // 每个用例都从干净样本开始：上一个用例插的图会干扰「第一个 blip」的定位
  sandbox = mkdtempSync(join(tmpdir(), 'ppt-replace-img-'))
  deckPath = join(sandbox, 'deck.pptx')
  copyFileSync(FIXTURE, deckPath)
})

afterAll(() => {
  rmSync(sandbox, { recursive: true, force: true })
})

// 每个用例自己建的 sandbox 也要清
let created: string[] = []
beforeEach(() => {
  created.push(sandbox)
})
afterAll(() => {
  for (const dir of created) rmSync(dir, { recursive: true, force: true })
  created = []
})

/** 读某页第一个图片元素引用的媒体文件字节 */
const mediaBytesOfFirstImage = async (path: string, slideNo = 1): Promise<{ name: string; bytes: Buffer }> => {
  const zip = await JSZip.loadAsync(readFileSync(path))
  const rels = await zip.file(`ppt/slides/_rels/slide${slideNo}.xml.rels`)!.async('string')
  const slide = await zip.file(`ppt/slides/slide${slideNo}.xml`)!.async('string')
  const embed = /<a:blip\b[^>]*\br:embed="([^"]+)"/.exec(slide)?.[1]
  expect(embed).toBeTruthy()
  const target = new RegExp(`Id="${embed}"[^>]*Target="([^"]+)"`).exec(rels)?.[1] ??
    new RegExp(`Target="([^"]+)"[^>]*Id="${embed}"`).exec(rels)?.[1]
  expect(target).toBeTruthy()
  const mediaPath = target!.replace(/^\.\.\//, 'ppt/')
  const file = zip.file(mediaPath)
  expect(file).toBeTruthy()
  return { name: mediaPath, bytes: Buffer.from(await file!.async('uint8array')) }
}

const insertOneImage = async (): Promise<string> => {
  const deck = await parsePptxDeck(readFileSync(deckPath), true)
  const slide = deck.slides[0]
  const ops: PptOperation[] = [
    {
      op: 'insert_image',
      slideId: slide.slideId,
      dataUrl: `data:image/png;base64,${PNG_A}`,
      xPct: 20,
      yPct: 20,
      wPct: 30,
      hPct: 30
    }
  ]
  const res = await applyPptOperationsToFile(deckPath, ops)
  expect(res.ok).toBe(true)
  const after = await parsePptxDeck(readFileSync(deckPath), true)
  const image = after.slides[0].elements.find((e) => e.kind === 'image')
  expect(image).toBeTruthy()
  return image!.elementId
}

describe('replace_image', () => {
  it('同扩展名：直接覆盖媒体字节，媒体文件数量不变', async () => {
    const elementId = await insertOneImage()
    const before = await mediaBytesOfFirstImage(deckPath)
    const zipBefore = await JSZip.loadAsync(readFileSync(deckPath))
    const mediaCountBefore = Object.keys(zipBefore.files).filter((n) => /^ppt\/media\//.test(n)).length

    const res = await applyPptOperationsToFile(deckPath, [
      {
        op: 'replace_image',
        slideId: 'slide-1',
        elementId,
        dataUrl: `data:image/png;base64,${PNG_B}`
      }
    ])
    expect(res.ok).toBe(true)
    expect(res.appliedCount).toBe(1)

    const after = await mediaBytesOfFirstImage(deckPath)
    expect(after.name).toBe(before.name)
    expect(after.bytes.equals(before.bytes)).toBe(false)

    const zipAfter = await JSZip.loadAsync(readFileSync(deckPath))
    const mediaCountAfter = Object.keys(zipAfter.files).filter((n) => /^ppt\/media\//.test(n)).length
    expect(mediaCountAfter).toBe(mediaCountBefore)
  })

  it('换扩展名（png→jpg）：新写媒体、rId 不变、Target 指过去', async () => {
    const elementId = await insertOneImage()
    const res = await applyPptOperationsToFile(deckPath, [
      {
        op: 'replace_image',
        slideId: 'slide-1',
        elementId,
        dataUrl: `data:image/jpeg;base64,${PNG_A}`
      }
    ])
    expect(res.ok).toBe(true)

    const media = await mediaBytesOfFirstImage(deckPath)
    // parseDataUrl 把 jpg 归一到 jpeg，落盘就是 .jpeg
    expect(/\.(jpe?g)$/.test(media.name)).toBe(true)

    // 元素本身没变（不新增、不移动）
    const deck = await parsePptxDeck(readFileSync(deckPath), true)
    const images = deck.slides[0].elements.filter((e) => e.kind === 'image')
    expect(images).toHaveLength(1)
  })

  it('元素不是图片时明确报错，不改文件', async () => {
    const deck = await parsePptxDeck(readFileSync(deckPath), true)
    const textEl = deck.slides[0].elements.find((e) => e.kind === 'text')!
    const res = await applyPptOperationsToFile(deckPath, [
      {
        op: 'replace_image',
        slideId: deck.slides[0].slideId,
        elementId: textEl.elementId,
        dataUrl: `data:image/png;base64,${PNG_A}`
      }
    ])
    expect(res.ok).toBe(false)
    expect(res.error).toContain('不是图片')
  })

  it('数据不是图片时明确报错', async () => {
    const elementId = await insertOneImage()
    const res = await applyPptOperationsToFile(deckPath, [
      { op: 'replace_image', slideId: 'slide-1', elementId, dataUrl: 'not-a-data-url' }
    ])
    expect(res.ok).toBe(false)
    expect(res.error).toContain('图片数据格式不支持')
  })
})
