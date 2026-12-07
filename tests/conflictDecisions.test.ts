import { describe, expect, it as test } from 'vitest'
import { applyConflictDecisions } from '../src/renderer/src/components/calibration/conflictDecisions'
import type { CalibrationConflictItem, CalibrationDecisionPayload } from '../src/shared/ipc'

function conflict(partial: Partial<CalibrationConflictItem>): CalibrationConflictItem {
  return {
    id: 'c1',
    severity: 'warn',
    category: 'window_sill',
    level: 1,
    title: 't',
    detail: 'd',
    current_choice: 'plan',
    ...partial
  }
}

function emptyDecisions(): CalibrationDecisionPayload {
  return { floor_heights: {}, floor_offsets: {}, opening_overrides: [] }
}

describe('applyConflictDecisions（采纳平面值）', () => {
  test('窗台用真实 plan_value，而不是写死 900', () => {
    const decisions = emptyDecisions()
    applyConflictDecisions(
      { conflicts: [conflict({ plan_value: '1050mm' })] },
      { c1: 'plan' },
      decisions
    )
    expect(decisions.opening_overrides).toEqual([
      { level: 1, only_calibrated: true, sill: 1050 }
    ])
  })

  test('女儿墙用真实 plan_value', () => {
    const decisions = emptyDecisions()
    applyConflictDecisions(
      { conflicts: [conflict({ category: 'parapet', level: null, plan_value: '1200' })] },
      { c1: 'plan' },
      decisions
    )
    expect(decisions.parapet_height).toBe(1200)
  })

  test('选择立面值或 plan_value 缺失时不覆盖', () => {
    const decisions = emptyDecisions()
    applyConflictDecisions(
      { conflicts: [conflict({ plan_value: '900' })] },
      { c1: 'elev' },
      decisions
    )
    applyConflictDecisions(
      { conflicts: [conflict({ plan_value: null })] },
      { c1: 'plan' },
      decisions
    )
    expect(decisions.opening_overrides).toEqual([])
  })
})
