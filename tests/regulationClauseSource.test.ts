import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { RegulationClauseService } from '../src/main/regulationClauseService'

/**
 * 条文跳页：只有语料里给了 path 且该 PDF 真实存在时才带 sourcePdf。
 * 否则界面上会出现一个点不开的「PDF 第 N 页」按钮——比没有按钮更糟。
 */

describe('RegulationClauseService 源 PDF 解析', () => {
  let folder: string

  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), 'reg-clause-'))
  })
  afterEach(() => {
    rmSync(folder, { recursive: true, force: true })
  })

  const writeCorpus = (items: Array<Record<string, unknown>>): void => {
    writeFileSync(join(folder, 'corpus.json'), JSON.stringify({ citations: items }), 'utf8')
  }

  const chunk = (patch: Record<string, unknown> = {}): Record<string, unknown> => ({
    cite: 'GB50763-2012-3.9.3',
    standardNo: 'GB50763-2012',
    standardName: '无障碍设计规范',
    clauseId: '3.9.3',
    pageNo: 42,
    text: '公共厕所应设置无障碍厕位。',
    validityStatus: '现行',
    ...patch
  })

  it('语料给了相对 path 且文件存在 → 带 sourcePdf', async () => {
    mkdirSync(join(folder, 'pdf'), { recursive: true })
    writeFileSync(join(folder, 'pdf', 'GB50763-2012.pdf'), '%PDF-1.4')
    writeCorpus([chunk({ path: 'pdf/GB50763-2012.pdf' })])
    const res = await new RegulationClauseService(() => folder).context('GB50763-2012-3.9.3')
    expect(res.ok).toBe(true)
    expect(res.current?.sourcePdf).toBe(join(folder, 'pdf', 'GB50763-2012.pdf'))
    expect(res.current?.pageNo).toBe(42)
  })

  it('path 指向不存在的文件 → 不带 sourcePdf（不产生死按钮）', async () => {
    writeCorpus([chunk({ path: 'pdf/missing.pdf' })])
    const res = await new RegulationClauseService(() => folder).context('GB50763-2012-3.9.3')
    expect(res.ok).toBe(true)
    expect(res.current?.sourcePdf).toBeUndefined()
  })

  it('path 不是 PDF（例如 md/图片）→ 不带 sourcePdf', async () => {
    writeFileSync(join(folder, 'note.md'), '# 条文')
    writeCorpus([chunk({ path: 'note.md' })])
    const res = await new RegulationClauseService(() => folder).context('GB50763-2012-3.9.3')
    expect(res.current?.sourcePdf).toBeUndefined()
  })

  it('没有 path 字段时照常返回条文（只是不能跳页）', async () => {
    writeCorpus([chunk()])
    const res = await new RegulationClauseService(() => folder).context('GB50763-2012-3.9.3')
    expect(res.ok).toBe(true)
    expect(res.current?.text).toContain('无障碍厕位')
    expect(res.current?.sourcePdf).toBeUndefined()
  })

  it('上下文仍返回同标准相邻条文', async () => {
    writeCorpus([
      chunk({ cite: 'GB50763-2012-3.9.2', clauseId: '3.9.2', text: '前一条' }),
      chunk(),
      chunk({ cite: 'GB50763-2012-3.9.4', clauseId: '3.9.4', text: '后一条' })
    ])
    const res = await new RegulationClauseService(() => folder).context('GB50763-2012-3.9.3')
    expect(res.before.map((c) => c.clauseId)).toEqual(['3.9.2'])
    expect(res.after.map((c) => c.clauseId)).toEqual(['3.9.4'])
  })
})
