import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { inferClauseMandatory } from '../src/shared/regulationMandatory'
import { RegulationClauseService } from '../src/main/regulationClauseService'
import { evaluateRegulationGold, type RegulationGoldSample } from './regulationGold/evaluate'

/**
 * 规范金标集：人工标注的强条 / 非强条 / 跨页 / 扫描件样本。
 * 口径：强条 = 含「必须 / 严禁 / 不得 / 不应」（规范化 OCR 噪声后）；
 * 显式 isMandatory 元数据优先于文本判定，单独用 metadata-corpus 验证。
 */
const ROOT = join(process.cwd(), 'tests', 'regulationGold')

const loadSamples = (): RegulationGoldSample[] =>
  readFileSync(join(ROOT, 'samples.jsonl'), 'utf8')
    .split('\n')
    .filter((line) => line.trim())
    .map((line) => JSON.parse(line) as RegulationGoldSample)

describe('规范金标：强条判定', () => {
  const samples = loadSamples()
  const { overall, byCategory } = evaluateRegulationGold(samples, inferClauseMandatory)

  it('样本量与分类齐全', () => {
    expect(overall.total).toBeGreaterThanOrEqual(50)
    expect(Object.keys(byCategory).sort()).toEqual([
      'cross-page',
      'mandatory',
      'non-mandatory',
      'scanned'
    ])
  })

  it('总体强条召回 ≥98%、误标率 ≤2%', () => {
    expect(overall.recall).toBeGreaterThanOrEqual(0.98)
    expect(overall.falsePositiveRate).toBeLessThanOrEqual(0.02)
  })

  it('跨页与扫描件不因换行 / OCR 噪声漏判', () => {
    expect(byCategory['cross-page'].recall).toBe(1)
    expect(byCategory['scanned'].recall).toBe(1)
    expect(byCategory['mandatory'].recall).toBe(1)
    expect(byCategory['non-mandatory'].falsePositiveRate).toBeLessThanOrEqual(0.02)
  })
})

describe('规范金标：显式 isMandatory 元数据优先', () => {
  it('语料显式 true / false 不被文本关键词覆盖', async () => {
    const corpusPath = join(ROOT, 'metadata-corpus', '规范库.json')
    const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as {
      citations: Array<{ cite: string; isMandatory: boolean }>
    }
    const service = new RegulationClauseService(() => join(ROOT, 'metadata-corpus'))
    for (const item of corpus.citations) {
      const res = await service.context(item.cite)
      expect(res.ok, item.cite).toBe(true)
      expect(res.current?.isMandatory, item.cite).toBe(item.isMandatory)
    }
  })
})
