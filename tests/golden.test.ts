import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { parseDxfPreview, localXrefResolver } from '../src/main/cadParse'
import { parsePptxDeck } from '@shared/pptParser'
import { extFromImageMagic, imagePathWithMagicExt } from '../src/runtime/tools/imageMagic'
import { convertModelToGlb } from '../src/main/modelConvert'
import { RegulationClauseService } from '../src/main/regulationClauseService'
import { isSafeUrlAttr } from '@shared/safeUrl'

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

describe('黄金样例：DXF DIMENSION 组码 12/22 才是块插入平移', () => {
  it('10/20 尺寸线定义点不产生位移，12/22 才平移匿名块', () => {
    const expected = readExpected<{
      entityTotal: number
      entityKinds: string[]
      bbox: { minX: number; minY: number; maxX: number; maxY: number }
      points: number[][]
    }>('dxf-dimension-offset')
    const res = parseDxfPreview(readInput('dxf-dimension-offset', 'input.dxf').toString('utf8'))
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.entityTotal).toBe(expected.entityTotal)
    expect((res.entities ?? []).map((e) => e.kind)).toEqual(expected.entityKinds)
    expect(res.bbox).toEqual(expected.bbox)
    const pl = res.entities?.[0]
    expect(pl?.kind).toBe('polyline')
    if (pl?.kind === 'polyline') expect(pl.pts).toEqual(expected.points)
  })
})

describe('黄金样例：规范条文强条 / 非强条 / 无页码', () => {
  it('JSON 语料按 cite 定位，保留 isMandatory 与 pageNo，相邻条文按条号排序', async () => {
    const expected = readExpected<{
      lookup: string
      current: { cite: string; isMandatory: boolean; pageNo: number }
      before: string[]
      after: string[]
      mandatory: { cite: string; isMandatory: boolean; pageNo: number }
      scanned: { cite: string; pageNo: number | null }
    }>('regulation-clauses')
    const service = new RegulationClauseService(() =>
      join(CASES, 'regulation-clauses', 'corpus')
    )

    const res = await service.context(expected.lookup)
    expect(res.ok).toBe(true)
    expect(res.current?.cite).toBe(expected.current.cite)
    expect(res.current?.isMandatory).toBe(expected.current.isMandatory)
    expect(res.current?.pageNo).toBe(expected.current.pageNo)
    expect(res.before.map((c) => c.cite)).toEqual(expected.before)
    expect(res.after.map((c) => c.cite)).toEqual(expected.after)

    const mandatory = await service.context(expected.mandatory.cite)
    expect(mandatory.current?.isMandatory).toBe(expected.mandatory.isMandatory)
    expect(mandatory.current?.pageNo).toBe(expected.mandatory.pageNo)

    const scanned = await service.context(expected.scanned.cite)
    expect(scanned.current?.pageNo ?? null).toBe(expected.scanned.pageNo)
  })
})

describe('黄金样例：.3dm Z-up → GLB Y-up', () => {
  it('Rhino 的 Z 轴高度落到 GLB 的 Y 轴，且原 Z 轴不再保留高度', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'golden-3dm-'))
    try {
      const res = await convertModelToGlb(
        join(CASES, 'model3dm-yup', 'input.3dm'),
        join(dir, 'cache')
      )
      expect(res.ok).toBe(true)
      if (!res.ok || !res.glbPath) return
      const positions = readGlbPositions(readFileSync(res.glbPath))
      const has = (target: number[]): boolean =>
        positions.some((p) => p.every((v, i) => Math.abs(v - target[i]) < 1e-5))
      expect(has([0, 1, 0])).toBe(true)
      expect(has([0, 0, 1])).toBe(false)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('黄金样例：DXF 外部参照按相对路径加载', () => {
  it('同目录 xref.dxf 被合并进图面并套用 INSERT 变换', () => {
    const expected = readExpected<{
      entityTotal: number
      bbox: { minX: number; minY: number; maxX: number; maxY: number }
      xrefs: string[]
      xrefsLoaded: string[]
      xrefsMissing: string[]
    }>('dxf-xref')
    const dir = join(CASES, 'dxf-xref')
    const res = parseDxfPreview(readInput('dxf-xref', 'input.dxf').toString('utf8'), {
      resolveXref: localXrefResolver(dir, (abs) => {
        try {
          return readFileSync(abs, 'utf8')
        } catch {
          return null
        }
      })
    })
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.entityTotal).toBe(expected.entityTotal)
    expect(res.bbox).toEqual(expected.bbox)
    expect(res.xrefs).toEqual(expected.xrefs)
    expect(res.xrefsLoaded).toEqual(expected.xrefsLoaded)
    expect(res.xrefsMissing ?? []).toEqual(expected.xrefsMissing)
  })
})

describe('黄金样例：Rhino 斜墙定向测量', () => {
  it('沿墙轴长厚为 4000×200，世界 AABB 退化为对角投影', () => {
    const expected = readExpected<{
      spans: number[]
      spansToleranceMm: number
      bounding: number[]
      boundingToleranceMm: number
    }>('rhino-oblique-wall')
    const bundled = join(process.cwd(), 'resources', 'runtime', 'python', 'python.exe')
    const python = existsSync(bundled)
      ? bundled
      : process.platform === 'win32'
        ? 'python'
        : 'python3'
    const runner = join(process.cwd(), 'scripts', 'golden', 'run_rhino_wall.py')
    const res = spawnSync(python, ['-I', runner, join(CASES, 'rhino-oblique-wall', 'input.json')], {
      encoding: 'utf8'
    })
    expect(res.status, res.stderr || res.error?.message).toBe(0)
    const out = JSON.parse(res.stdout) as { spans: number[]; bounding: number[] }
    out.spans.forEach((v, i) => expect(Math.abs(v - expected.spans[i])).toBeLessThanOrEqual(expected.spansToleranceMm))
    out.bounding.forEach((v, i) =>
      expect(Math.abs(v - expected.bounding[i])).toBeLessThanOrEqual(expected.boundingToleranceMm)
    )
  })
})

describe('黄金样例：geometry_lint 建模精度（±5mm / 悬空 / 穿插 1mm³ / 层间偏移）', () => {
  it('穿插、悬空、窗台与上下层偏移按判据输出', () => {
    const expected = readExpected<{
      passed: boolean
      issueCount: number
      highCount: number
      issueKinds: string[]
      clashOverlapM3: number
      floatingDeltaMm: number
      windowSillDeltaMm: number
      outlineShiftMm: number
      columnOffsetMm: number
    }>('modeling-lint')
    const bundled = join(process.cwd(), 'resources', 'runtime', 'python', 'python.exe')
    const python = existsSync(bundled)
      ? bundled
      : process.platform === 'win32'
        ? 'python'
        : 'python3'
    const runner = join(process.cwd(), 'scripts', 'golden', 'run_geometry_lint.py')
    const res = spawnSync(python, ['-I', runner, join(CASES, 'modeling-lint', 'input.json')], {
      encoding: 'utf8'
    })
    expect(res.status, res.stderr || res.error?.message).toBe(0)
    const out = JSON.parse(res.stdout) as {
      passed: boolean
      issue_count: number
      high_count: number
      issues: Array<Record<string, number | string>>
    }
    expect(out.passed).toBe(expected.passed)
    expect(out.issue_count).toBe(expected.issueCount)
    expect(out.high_count).toBe(expected.highCount)
    expect(out.issues.map((i) => i.kind)).toEqual(expected.issueKinds)
    const byKind = (kind: string): Record<string, number | string> =>
      out.issues.find((i) => i.kind === kind) ?? {}
    expect(byKind('clash').overlap_m3).toBe(expected.clashOverlapM3)
    expect(byKind('floating').delta_mm).toBe(expected.floatingDeltaMm)
    expect(byKind('window_sill').delta_mm).toBe(expected.windowSillDeltaMm)
    expect(byKind('outline_shift').shift_mm).toBe(expected.outlineShiftMm)
    expect(byKind('column_offset').offset_mm).toBe(expected.columnOffsetMm)
  })
})

describe('黄金样例：HTML URL 属性 XSS 白名单', () => {
  it('javascript:/vbscript:/data:text/html 拒绝，http(s)/相对路径/data:image 放行', () => {
    const corpus = JSON.parse(readInput('xss-url-attrs', 'input.json').toString('utf8')) as {
      cases: Array<{ value: string; safe: boolean }>
    }
    for (const c of corpus.cases) {
      expect(isSafeUrlAttr(c.value), JSON.stringify(c.value)).toBe(c.safe)
    }
  })
})

/** 读 GLB 的 POSITION 顶点（JSON 头 + BIN 块 + accessor/bufferView 偏移） */
function readGlbPositions(glb: Buffer): number[][] {
  const jsonLen = glb.readUInt32LE(12)
  const json = JSON.parse(glb.subarray(20, 20 + jsonLen).toString('utf8'))
  const binHeader = 20 + jsonLen
  const binLen = glb.readUInt32LE(binHeader)
  const bin = glb.subarray(binHeader + 8, binHeader + 8 + binLen)
  const prim = json.meshes[0].primitives[0]
  const acc = json.accessors[prim.attributes.POSITION]
  const view = json.bufferViews[acc.bufferView]
  const start = (view.byteOffset ?? 0) + (acc.byteOffset ?? 0)
  const floats = new Float32Array(
    bin.buffer.slice(bin.byteOffset + start, bin.byteOffset + start + acc.count * 3 * 4)
  )
  const out: number[][] = []
  for (let i = 0; i < acc.count; i++) {
    out.push([floats[i * 3], floats[i * 3 + 1], floats[i * 3 + 2]])
  }
  return out
}
