import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { RegulationClauseService } from '../src/main/regulationClauseService'
import {
  collectRegulationLoadWarnings,
  loadChunksFromFileWithDiagnostic
} from '../src/runtime/tools/regulationFallback'

const corpusJson = (clauseId: string): string =>
  JSON.stringify({
    schema: 'design-agent/regulations@1',
    citations: [
      {
        cite: `GB55038-2025-${clauseId}`,
        standardNo: 'GB 55038-2025',
        standardName: '住宅项目规范',
        clauseId,
        text: '新建住宅建筑的层高不应低于3.00m。',
        validityStatus: '现行'
      }
    ]
  })

let sandbox = ''

beforeAll(() => {
  sandbox = mkdtempSync(join(tmpdir(), 'reg-loadwarn-test-'))

  // 正常语料包：JSON + 同名 HTML 人读底本（无数据块，陪衬不报警）
  const pkg = join(sandbox, 'GB55038-2025-住宅项目规范-语料包')
  mkdirSync(pkg, { recursive: true })
  writeFileSync(join(pkg, 'GB55038-2025-住宅项目规范.json'), corpusJson('4.1.2'), 'utf8')
  writeFileSync(
    join(pkg, 'GB55038-2025-住宅项目规范.html'),
    '<!doctype html><html><body><h1>住宅项目规范</h1><p>人读底本</p></body></html>',
    'utf8'
  )

  // 带 corpus-data 数据块的 HTML：正常加载
  writeFileSync(
    join(sandbox, '带数据块.html'),
    `<html><body><script id="corpus-data" type="application/json">${corpusJson('4.1.3')}</script></body></html>`,
    'utf8'
  )

  // 孤儿 HTML：无数据块且无同名 JSON → html-no-corpus-data
  writeFileSync(
    join(sandbox, '散装网页.html'),
    '<html><body><p>随手存的网页</p></body></html>',
    'utf8'
  )

  // MD 无条文结构 → md-no-structure
  writeFileSync(join(sandbox, '散文.md'), '# 随笔\n\n今天天气不错，没有条文。\n', 'utf8')

  // JSON 解析失败 → parse-failed
  writeFileSync(join(sandbox, '损坏.json'), '{ 这不是合法 JSON', 'utf8')

  // citations 为空 → empty
  writeFileSync(
    join(sandbox, '空包.json'),
    JSON.stringify({ schema: 'design-agent/regulations@1', citations: [] }),
    'utf8'
  )

  // MD 有条文结构：正常加载
  writeFileSync(
    join(sandbox, 'GB55038-2025-住宅项目规范.md'),
    ['# 住宅项目规范', '', '4.1.2 新建住宅建筑的层高不应低于3.00m。'].join('\n'),
    'utf8'
  )
})

afterAll(() => {
  rmSync(sandbox, { recursive: true, force: true })
})

describe('规范库加载诊断（跳过可见）', () => {
  it('主进程：四类诊断齐全，陪衬 HTML 与正常包不报警', async () => {
    const svc = new RegulationClauseService(() => sandbox)
    const warnings = await svc.loadWarnings()
    const byFile = new Map(warnings.map((w) => [w.file, w.reason]))

    expect(byFile.get('散装网页.html')).toBe('html-no-corpus-data')
    expect(byFile.get('散文.md')).toBe('md-no-structure')
    expect(byFile.get('损坏.json')).toBe('parse-failed')
    expect(byFile.get('空包.json')).toBe('empty')

    // 同名 JSON 陪衬的人读底本不报警；正常 JSON / 带数据块 HTML / 有结构 MD 不报警
    expect([...byFile.keys()].some((f) => f.endsWith('住宅项目规范.html'))).toBe(false)
    expect(byFile.has('带数据块.html')).toBe(false)
    expect(byFile.has('GB55038-2025-住宅项目规范.md')).toBe(false)
    expect(warnings).toHaveLength(4)

    // 正常条文仍可加载
    const docs = await svc.documents()
    expect(docs.some((d) => d.standardCode.includes('55038'))).toBe(true)
  })

  it('运行时侧口径一致：collectRegulationLoadWarnings 给出同样四类', async () => {
    const warnings = await collectRegulationLoadWarnings(sandbox)
    const reasons = warnings.map((w) => w.reason).sort()
    expect(reasons).toEqual(['empty', 'html-no-corpus-data', 'md-no-structure', 'parse-failed'])
  })

  it('单文件：陪衬判定由 hasCompanionJson 控制', async () => {
    const orphan = join(sandbox, '散装网页.html')
    const withCompanion = await loadChunksFromFileWithDiagnostic(orphan, sandbox, {
      hasCompanionJson: true
    })
    expect(withCompanion.chunks).toEqual([])
    expect(withCompanion.diagnostic).toBeUndefined()

    const without = await loadChunksFromFileWithDiagnostic(orphan, sandbox)
    expect(without.diagnostic?.reason).toBe('html-no-corpus-data')
    expect(without.diagnostic?.file).toBe('散装网页.html')
  })

  it('单文件：解析失败带 detail，空 citations 为 empty', async () => {
    const broken = await loadChunksFromFileWithDiagnostic(join(sandbox, '损坏.json'), sandbox)
    expect(broken.diagnostic?.reason).toBe('parse-failed')
    expect(broken.diagnostic?.detail).toBeTruthy()

    const empty = await loadChunksFromFileWithDiagnostic(join(sandbox, '空包.json'), sandbox)
    expect(empty.diagnostic?.reason).toBe('empty')
  })

  it('全正常目录无诊断', async () => {
    const clean = mkdtempSync(join(tmpdir(), 'reg-loadwarn-clean-'))
    try {
      writeFileSync(join(clean, 'a.json'), corpusJson('4.1.2'), 'utf8')
      writeFileSync(join(clean, 'a.html'), '<html><body>底本</body></html>', 'utf8')
      const svc = new RegulationClauseService(() => clean)
      expect(await svc.loadWarnings()).toEqual([])
      expect(await collectRegulationLoadWarnings(clean)).toEqual([])
    } finally {
      rmSync(clean, { recursive: true, force: true })
    }
  })
})
