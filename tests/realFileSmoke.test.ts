import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { parsePptxDeck } from '../src/shared/pptParser'
import { createDocumentTools } from '../src/runtime/tools/documentTool'
import { parseDxfPreview } from '../src/main/cadParse'

/**
 * 真实文件冒烟：用仓库里的**真实样本**跑三个解析器，只断言「结构不崩、内容不丢」的硬不变量。
 *
 * 为什么需要这一层：手写 XML / 极简夹具会掩盖真实文件的结构差异。
 * 12-09 一天内就因此漏掉两处——PPT 的 <p:ph> 藏在 nvPr 下（继承全失效）、
 * 规范 PDF 的条文只有 sourceFile 没有 sourcePdf（跳页按钮不出现）。
 * 这一组用例的价值不在于覆盖分支，而在于「换个真实文件还成立」。
 */

const FIXTURES = join(process.cwd(), 'scripts', 'fixtures')
const PYTHON = join(process.cwd(), 'resources', 'runtime', 'python', 'python.exe')
// 内置 Python 在资源包里、不入 Git：CI / 干净检出没有它，依赖它的用例跳过而非失败
// （本机装了资源包时照常跑，覆盖不丢）。此前 CI 因此长期红，后续步骤全被跳过。
const HAS_PYTHON = existsSync(PYTHON)

describe('PPT：真实 pptx', () => {
  it('能解析出页面与元素，且没有零尺寸/空文本的幽灵元素', async () => {
    const deck = await parsePptxDeck(new Uint8Array(readFileSync(join(FIXTURES, 'ppt', 'sample.pptx'))))
    expect(deck.slides.length).toBeGreaterThan(0)
    for (const slide of deck.slides) {
      expect(slide.elements.length).toBeGreaterThan(0)
      for (const el of slide.elements) {
        // 位置/尺寸必须是有效百分比（继承失效时这里会退化成 1% 或整页）
        expect(el.xPct).toBeGreaterThanOrEqual(0)
        expect(el.yPct).toBeGreaterThanOrEqual(0)
        expect(el.wPct).toBeGreaterThan(0)
        expect(el.hPct).toBeGreaterThan(0)
        expect(el.wPct).toBeLessThanOrEqual(100)
        expect(el.hPct).toBeLessThanOrEqual(100)
        if (el.kind === 'text') expect((el.text ?? '').trim().length).toBeGreaterThan(0)
      }
    }
  })

  it('占位符继承到母版字号（不是 undefined）', async () => {
    const deck = await parsePptxDeck(new Uint8Array(readFileSync(join(FIXTURES, 'ppt', 'sample.pptx'))))
    const runs = deck.slides
      .flatMap((s) => s.elements)
      .flatMap((e) => e.paragraphs ?? [])
      .flatMap((p) => p.runs)
      .filter((r) => r.text.trim())
    expect(runs.length).toBeGreaterThan(0)
    // 真实 PPT 里正文/标题几乎都靠母版 txStyles 给字号
    expect(runs.some((r) => typeof r.fontSizePt === 'number' && r.fontSizePt > 0)).toBe(true)
  })
})

describe('规范/文档 PDF：真实 pdf', () => {
  let folder = ''
  beforeAll(() => {
    // 索引会写进目录，用临时目录避免污染仓库夹具
    folder = mkdtempSync(join(tmpdir(), 'doc-smoke-'))
    mkdirSync(folder, { recursive: true })
    copyFileSync(join(FIXTURES, 'regulation', 'sample-standard.pdf'), join(folder, 'sample-standard.pdf'))
  })
  afterAll(() => {
    rmSync(folder, { recursive: true, force: true })
  })

  const search = async (query: string): Promise<Record<string, unknown>> => {
    const tool = createDocumentTools({ documentFolder: folder, pythonExe: PYTHON })[0]
    const out = String(await tool.func({ query } as never, {} as never, {} as never))
    return JSON.parse(out) as Record<string, unknown>
  }

  it.skipIf(!HAS_PYTHON)('抽取到全部 3 页，且命中带正确页码', async () => {
    const res = await search('防火分区')
    expect(res.indexedFiles).toBe(1)
    expect(res.total as number).toBeGreaterThan(0)
    const hits = res.hits as Array<{ page?: number; text: string; file: string }>
    const hit = hits.find((h) => h.text.includes('防火分区'))!
    expect(hit).toBeTruthy()
    // 「3 防火分隔」在第 2 页
    expect(hit.page).toBe(2)
    expect(hit.file).toBe('sample-standard.pdf')
  })

  it.skipIf(!HAS_PYTHON)('跨页检索也能命中（不只看第一页）', async () => {
    const res = await search('疏散走道')
    const hits = res.hits as Array<{ page?: number; text: string }>
    expect(hits.some((h) => h.page === 3 && h.text.includes('1.10m'))).toBe(true)
  })

  it('抽不到正文的文件要显式报错，不能静默变成空结果', async () => {
    const empty = mkdtempSync(join(tmpdir(), 'doc-empty-'))
    try {
      const tool = createDocumentTools({ documentFolder: empty, pythonExe: PYTHON })[0]
      const out = String(await tool.func({ query: '任意' } as never, {} as never, {} as never))
      expect(out).toContain('未找到')
    } finally {
      rmSync(empty, { recursive: true, force: true })
    }
  })
})

describe('CAD DXF：真实 dxf', () => {
  const res = parseDxfPreview(readFileSync(join(FIXTURES, 'cad', 'simple-room.dxf'), 'utf8'))

  it('解析成功且图元数不为 0', () => {
    expect(res.ok).toBe(true)
    expect(res.entityTotal ?? 0).toBeGreaterThan(0)
    expect(res.entities?.length).toBeGreaterThan(0)
  })

  it('各类图元都被识别（线/圆/弧/多段线/文字）', () => {
    const kinds = new Set(res.entities?.map((e) => e.kind))
    for (const k of ['polyline', 'circle', 'arc', 'text']) expect(kinds.has(k as never)).toBe(true)
  })

  it('块引用被展开并应用插入点偏移', () => {
    // 块 DOOR 里是一条 0→900 的线 + 半径 900 的弧，插入点在 (500,0)
    const lines = res.entities?.filter((e) => e.kind === 'polyline') ?? []
    const doorLine = lines.find((e) =>
      e.kind === 'polyline' && e.pts.some(([x, y]) => x === 500 && y === 0)
    )
    expect(doorLine).toBeTruthy()
  })

  it('包围盒贴合真实几何：圆弧按弧段算，不按整圆', () => {
    // 夹具里最低点是 y=0（墙线/多段线），若按整圆算弧会多出 -900
    expect(res.bbox!.minY).toBe(0)
    expect(res.bbox!.minX).toBe(0)
    expect(res.bbox!.maxX).toBe(4000)
    expect(res.bbox!.maxY).toBe(3000)
  })

  it('图层与单位被正确识别', () => {
    const names = res.layers?.map((l) => l.name) ?? []
    expect(names).toContain('WALL')
    expect(names).toContain('TEXT')
    expect(res.unitLabel).toBe('mm')
  })
})
