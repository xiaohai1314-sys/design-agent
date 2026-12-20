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

import { collectHeightDecisions } from '../src/renderer/src/components/calibration/calibrationShared'

describe('collectHeightDecisions（层高输入校验）', () => {
  const rep = { floors: [{ name: '1F', level: 1, height: 2800 }] } as never

  test('空串跳过，不误报 0mm', () => {
    const decisions = { floor_heights: {}, floor_offsets: {}, opening_overrides: [] }
    expect(collectHeightDecisions(rep, { '1': '' }, decisions)).toEqual([])
    expect(decisions.floor_heights).toEqual({})
  })

  test('1000~1799mm 夹层高度正常写入', () => {
    const decisions = { floor_heights: {}, floor_offsets: {}, opening_overrides: [] }
    expect(collectHeightDecisions(rep, { '1': '1500' }, decisions)).toEqual([])
    expect(decisions.floor_heights).toEqual({ '1': 1500 })
  })

  test('<1000mm 记为忽略并返回原因', () => {
    const decisions = { floor_heights: {}, floor_offsets: {}, opening_overrides: [] }
    expect(collectHeightDecisions(rep, { '1': '800' }, decisions)).toEqual(['1F（800mm）'])
    expect(decisions.floor_heights).toEqual({})
  })

  test('同值确认：未改动的预填值不自动确认，明确修改后提交同值', () => {
    const untouched = { floor_heights: {}, floor_offsets: {}, opening_overrides: [] }
    expect(collectHeightDecisions(rep, { '1': '2800' }, untouched, {})).toEqual([])
    expect(untouched.floor_heights).toEqual({})

    const touched = { floor_heights: {}, floor_offsets: {}, opening_overrides: [] }
    expect(collectHeightDecisions(rep, { '1': '2800' }, touched, { '1': true })).toEqual([])
    expect(touched.floor_heights).toEqual({ '1': 2800 })

    const explicit = { floor_heights: {}, floor_offsets: {}, opening_overrides: [] }
    expect(collectHeightDecisions(rep, { '1': '2800' }, explicit)).toEqual([])
    expect(explicit.floor_heights).toEqual({ '1': 2800 })
  })
})
