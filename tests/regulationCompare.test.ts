import { describe, expect, it } from 'vitest'
import {
  clauseSimilarity,
  extractNumericFacts,
  normalizeStandardNo,
  pickSuccessorClauses,
  standardNameFromSupersededBy,
  standardNoFromSupersededBy
} from '../src/shared/regulationCompare'
import type { RegulationChunk } from '../src/shared/protocol'

const chunk = (over: Partial<RegulationChunk>): RegulationChunk => ({
  cite: 'GB50016-2014-5.5.17',
  standardName: '建筑设计防火规范',
  standardNo: 'GB 50016-2014',
  clauseId: '5.5.17',
  text: '公共建筑安全出口距离不应大于40m。',
  validityStatus: '现行·强条已替代',
  ...over
})

describe('regulationCompare', () => {
  it('标准号与替代字符串归一', () => {
    expect(normalizeStandardNo('GB 55037-2022')).toBe('GB55037-2022')
    expect(standardNoFromSupersededBy('GB 55037-2022《建筑防火通用规范》')).toBe('GB 55037-2022')
    expect(standardNameFromSupersededBy('GB 55037-2022《建筑防火通用规范》')).toBe(
      '建筑防火通用规范'
    )
  })

  it('抽取数值时排除条号与年份', () => {
    const facts = extractNumericFacts('5.5.17 公共建筑安全出口距离不应大于40m，宽度不应小于1.20m。')
    expect(facts.map((fact) => fact.raw)).toContain('40m')
    expect(facts.map((fact) => fact.raw)).toContain('1.20m')
    expect(facts.some((fact) => fact.raw.startsWith('5.5'))).toBe(false)
    expect(extractNumericFacts('GB 50016-2014 的规定').some((fact) => fact.value === 2014)).toBe(
      false
    )
  })

  it('同条号优先，其次文本相近', () => {
    const current = chunk({})
    const same = chunk({
      cite: 'GB55037-2022-5.5.17',
      standardNo: 'GB 55037-2022',
      clauseId: '5.5.17',
      text: '公共建筑安全出口距离不应大于30m。'
    })
    expect(pickSuccessorClauses(current, [same]).match).toBe('same-clause')

    const renumbered = chunk({
      cite: 'GB55037-2022-3.2.1',
      standardNo: 'GB 55037-2022',
      clauseId: '3.2.1',
      text: '公共建筑安全出口距离不应大于30m。'
    })
    const picked = pickSuccessorClauses(current, [renumbered])
    expect(picked.match).toBe('keyword')
    expect(picked.clauses[0]?.clauseId).toBe('3.2.1')
  })

  it('完全不相关的条文不给候选', () => {
    const current = chunk({})
    const unrelated = chunk({
      cite: 'X-1',
      standardNo: 'GB 1',
      clauseId: '1',
      text: '厨房排烟管道应独立设置。'
    })
    expect(pickSuccessorClauses(current, [unrelated]).match).toBe('none')
    expect(clauseSimilarity(current.text, unrelated.text)).toBeLessThan(0.18)
  })

  it('PDF 语料的 P1 条号不当成同条号匹配', () => {
    const current = chunk({ clauseId: 'P1', text: '公共建筑安全出口距离不应大于40m。' })
    const unrelated = chunk({
      cite: 'X-P1',
      standardNo: 'GB 2',
      clauseId: 'P1',
      text: '厨房排烟管道应独立设置。'
    })
    expect(pickSuccessorClauses(current, [unrelated]).match).toBe('none')
  })
})
