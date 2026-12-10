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

  it('标注映射优先于同条号，映射条不在候选时回落', () => {
    const current = chunk({ successorClauses: ['7.1.3'] })
    const same = chunk({
      cite: 'GB55037-2022-5.5.17',
      standardNo: 'GB 55037-2022',
      clauseId: '5.5.17',
      text: '与疏散距离无关的条文。'
    })
    const mapped = chunk({
      cite: 'GB55037-2022-7.1.3',
      standardNo: 'GB 55037-2022',
      clauseId: '7.1.3',
      text: '建筑中的最大疏散距离应根据建筑的耐火等级等因素确定。'
    })
    const picked = pickSuccessorClauses(current, [same, mapped])
    expect(picked.match).toBe('mapped')
    expect(picked.clauses.map((c) => c.clauseId)).toEqual(['7.1.3'])
    // 映射条未在本地语料（继任标准未加载对应条）时回落到同条号定位
    expect(pickSuccessorClauses(current, [same]).match).toBe('same-clause')
  })

  it('空数组表示已核查无对应，不再按文本相近猜测', () => {
    const current = chunk({ successorClauses: [] })
    const similar = chunk({
      cite: 'GB55037-2022-7.1.3',
      standardNo: 'GB 55037-2022',
      clauseId: '7.1.3',
      text: '公共建筑安全出口距离不应大于30m。'
    })
    const picked = pickSuccessorClauses(current, [similar])
    expect(picked.match).toBe('none')
    expect(picked.clauses).toHaveLength(0)
  })

  it('标注映射多条时不截断', () => {
    const current = chunk({ successorClauses: ['7.4.8', '7.1.16', '7.1.3', '8.2.1'] })
    const candidates = ['7.4.8', '7.1.16', '7.1.3', '8.2.1'].map((id) =>
      chunk({ cite: `GB55037-2022-${id}`, standardNo: 'GB 55037-2022', clauseId: id, text: '条文。' })
    )
    const picked = pickSuccessorClauses(current, candidates)
    expect(picked.match).toBe('mapped')
    expect(picked.clauses).toHaveLength(4)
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
