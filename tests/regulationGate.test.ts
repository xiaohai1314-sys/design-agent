import { describe, expect, it } from 'vitest'
import { shouldNudgeRegulationEvidence } from '../src/runtime/regulationGate'

const evidence = (searched: boolean, submitted: boolean): { searched: boolean; submitted: boolean } => ({
  searched,
  submitted
})

describe('shouldNudgeRegulationEvidence（严格证据模式）', () => {
  it('引用规范但未登记证据时要求补一轮', () => {
    expect(
      shouldNudgeRegulationEvidence({
        strict: true,
        nudged: false,
        evidence: evidence(true, false),
        text: '结论：净高不应低于 2.60m。<source>GB55038-2025-4.1.2</source>'
      })
    ).toBe(true)
  })

  it('检索过但回答漏写 <source> 时也要求补登记', () => {
    expect(
      shouldNudgeRegulationEvidence({
        strict: true,
        nudged: false,
        evidence: evidence(true, false),
        text: '这段回答没有引用规范条文。'
      })
    ).toBe(true)
  })

  it('既没检索也没引用时不触发', () => {
    expect(
      shouldNudgeRegulationEvidence({
        strict: true,
        nudged: false,
        evidence: evidence(false, false),
        text: '这段回答没有引用规范条文。'
      })
    ).toBe(false)
  })

  it('已登记 / 已补过 / 未开严格模式不触发；引用但没检索要补', () => {
    const text = '<source>GB55038-2025-4.1.2</source>'
    expect(shouldNudgeRegulationEvidence({ strict: true, nudged: false, evidence: evidence(true, true), text })).toBe(false)
    expect(shouldNudgeRegulationEvidence({ strict: true, nudged: false, evidence: evidence(false, false), text })).toBe(true)
    expect(shouldNudgeRegulationEvidence({ strict: true, nudged: true, evidence: evidence(true, false), text })).toBe(false)
    expect(shouldNudgeRegulationEvidence({ strict: false, nudged: false, evidence: evidence(true, false), text })).toBe(false)
    expect(shouldNudgeRegulationEvidence({ strict: true, nudged: false, evidence: undefined, text })).toBe(false)
  })
})
