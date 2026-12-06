import { describe, expect, it } from 'vitest'
import {
  emptyModelingGateState,
  evaluateModelingGate,
  normalizeGeometryLintReport
} from '../src/runtime/tools/modelingGate'
import { normalizeDimensionResults, summarizeAcceptance, type AcceptanceDiff } from '../src/runtime/tools/modelingAcceptance'
import type { EvidencePack } from '../src/runtime/tools/evidencePack'

const goodEvidence: EvidencePack = {
  schema: 'design-agent/evidence-pack@1',
  sourceImage: 'ref/source.png',
  calibration: { knownDimensions: [{ label: '门高', mm: 2100 }] },
  depthSkippedReason: '未配置深度渠道',
  supplementaryViews: [],
  createdAt: '2026-01-01T00:00:00.000Z'
}

const diffs = (status: AcceptanceDiff['status'] = 'fixed'): AcceptanceDiff[] => [
  { id: 'D1', part: '南立面', kind: 'misaligned', severity: 'high', note: '已修正', status }
]

const dims = [{ id: 'h', label: '层高', expectedMm: 3000, measuredMm: 3002, deviationMm: 2, toleranceMm: 10, status: 'pass' as const }]

describe('modelingGate 交付闸门', () => {
  it('初始状态阻断交付', () => {
    const state = evaluateModelingGate({ state: emptyModelingGateState() })
    expect(state.readyToDeliver).toBe(false)
    expect(state.blockers.join('\n')).toContain('dimension_source.json')
  })

  it('数据源、依据包、视觉闭环、尺寸断言齐全时通过', () => {
    const state = evaluateModelingGate({
      state: emptyModelingGateState(),
      dimensionSourcePath: 'job/dimension_source.json',
      evidencePack: goodEvidence,
      visualRounds: 1,
      visualSummary: summarizeAcceptance(diffs()),
      dimensionResults: dims
    })
    expect(state.readyToDeliver).toBe(true)
    expect(state.blockers).toEqual([])
  })

  it('高严重度差异未修时阻断交付', () => {
    const state = evaluateModelingGate({
      state: emptyModelingGateState(),
      dimensionSourcePath: 'job/dimension_source.json',
      evidencePack: goodEvidence,
      visualRounds: 1,
      visualSummary: summarizeAcceptance(diffs('open')),
      dimensionResults: dims
    })
    expect(state.readyToDeliver).toBe(false)
    expect(state.blockers.join('\n')).toContain('视觉验收未收敛')
  })

  it('尺寸断言缺测也算阻断', () => {
    const state = evaluateModelingGate({
      state: emptyModelingGateState(),
      dimensionSourcePath: 'job/dimension_source.json',
      evidencePack: goodEvidence,
      visualRounds: 1,
      visualSummary: summarizeAcceptance(diffs()),
      dimensionResults: [{ ...dims[0], status: 'missing', measuredMm: null, deviationMm: null }]
    })
    expect(state.readyToDeliver).toBe(false)
    expect(state.blockers.join('\n')).toContain('缺测 1 项')
  })
})

describe('宿主 snake_case 尺寸结果归一化', () => {
  const snake = (expectedMm: number, measuredMm: number, status: string): Record<string, unknown> => ({
    id: 'storey_h',
    label: '层高',
    expected_mm: expectedMm,
    measured_mm: measuredMm,
    deviation_mm: measuredMm - expectedMm,
    tolerance_mm: 10,
    status
  })

  it('snake_case 结果能正确解析数值与状态', () => {
    const results = normalizeDimensionResults([
      snake(3000, 3002, 'pass'),
      snake(3000, 3200, 'fail')
    ])
    expect(results).toHaveLength(2)
    expect(results[0].expectedMm).toBe(3000)
    expect(results[0].measuredMm).toBe(3002)
    expect(results[0].deviationMm).toBe(2)
    expect(results[0].toleranceMm).toBe(10)
    expect(results[0].status).toBe('pass')
    expect(results[1].status).toBe('fail')
  })

  it('camelCase 结果原样接受，非法条目被丢弃', () => {
    const results = normalizeDimensionResults([
      { id: 'h', label: '层高', expectedMm: 3000, measuredMm: 3000, deviationMm: 0, toleranceMm: 5, status: 'pass' },
      { id: '', expected_mm: 1 },
      null
    ])
    expect(results).toHaveLength(1)
    expect(results[0].measuredMm).toBe(3000)
  })

  it('归一化后的结果能驱动闸门通过', () => {
    const results = normalizeDimensionResults([snake(3000, 3000, 'pass')])
    const state = evaluateModelingGate({
      state: emptyModelingGateState(),
      dimensionSourcePath: 'job/dimension_source.json',
      evidencePack: goodEvidence,
      visualRounds: 1,
      visualSummary: summarizeAcceptance(diffs()),
      dimensionResults: results
    })
    expect(state.readyToDeliver).toBe(true)
  })

  it('不信任原始 status：缺测标 pass 仍判 missing，超差标 pass 仍判 fail', () => {
    const results = normalizeDimensionResults([
      { id: 'missing_one', label: '缺测', expected_mm: 3000, measured_mm: null, status: 'pass' },
      { id: 'over_tol', label: '超差', expected_mm: 3000, measured_mm: 3500, tolerance_mm: 10, status: 'pass' }
    ])
    expect(results[0].status).toBe('missing')
    expect(results[1].status).toBe('fail')
    expect(results[1].deviationMm).toBe(500)
  })

  it('连续 3 轮视觉未收敛时准确阻断', () => {
    const state = evaluateModelingGate({
      state: emptyModelingGateState(),
      dimensionSourcePath: 'job/dimension_source.json',
      evidencePack: goodEvidence,
      visualRounds: 3,
      visualSummary: summarizeAcceptance(diffs('open')),
      dimensionResults: normalizeDimensionResults([snake(3000, 3000, 'pass')])
    })
    expect(state.readyToDeliver).toBe(false)
    expect(state.blockers.join('\n')).toContain('视觉比对已满 3 轮仍未收敛')
  })

  it('修正轮次超过 2 次时阻断', () => {
    const state = evaluateModelingGate({
      state: emptyModelingGateState(),
      dimensionSourcePath: 'job/dimension_source.json',
      evidencePack: goodEvidence,
      visualRounds: 1,
      visualSummary: summarizeAcceptance(diffs()),
      dimensionResults: normalizeDimensionResults([snake(3000, 3000, 'pass')]),
      correctionRounds: 3
    })
    expect(state.readyToDeliver).toBe(false)
    expect(state.blockers.join('\n')).toContain('尺寸自动修正轮次 3 超过上限 2')
  })
})

describe('geometry_lint 几何体检接入闸门', () => {
  const base = () => ({
    state: emptyModelingGateState(),
    dimensionSourcePath: 'job/dimension_source.json',
    evidencePack: goodEvidence,
    visualRounds: 1,
    visualSummary: summarizeAcceptance(diffs()),
    dimensionResults: dims
  })

  it('有 high 级 issue（snake_case 报告）时阻断交付，不信任宿主自报 passed', () => {
    const state = evaluateModelingGate({
      ...base(),
      geometryLint: normalizeGeometryLintReport({
        schema: 'design-agent/geometry-lint@1',
        passed: true, // 宿主自报通过，但 issues 里有 high —— 必须不信
        issues: [{ kind: 'clash', severity: 'high', pair: 'stair/wall', overlap_mm3: 120000000 }],
        issue_count: 1
      })
    })
    expect(state.readyToDeliver).toBe(false)
    expect(state.blockers.join('\n')).toContain('几何体检未通过')
    expect(state.geometryLintPath).toBeUndefined()
  })

  it('干净报告（0 issue）不阻断，且路径登记进状态', () => {
    const state = evaluateModelingGate({
      ...base(),
      geometryLint: normalizeGeometryLintReport({ passed: true, issues: [], issue_count: 0 }),
      geometryLintPath: 'job/geometry/geometry_lint.json'
    })
    expect(state.readyToDeliver).toBe(true)
    expect(state.geometryLintPath).toBe('job/geometry/geometry_lint.json')
  })

  it('登记了路径但本轮没载入内容（文件被删/损坏）时阻断', () => {
    const state = evaluateModelingGate({
      ...base(),
      geometryLintPath: 'job/geometry/geometry_lint.json'
    })
    expect(state.readyToDeliver).toBe(false)
    expect(state.blockers.join('\n')).toContain('geometry_lint 已登记但未在本轮校验内容')
  })

  it('medium 级 issue 不阻断交付', () => {
    const state = evaluateModelingGate({
      ...base(),
      geometryLint: normalizeGeometryLintReport({
        issues: [{ kind: 'column_offset', severity: 'medium', offset_mm: 30 }],
        issue_count: 1
      })
    })
    expect(state.readyToDeliver).toBe(true)
  })

  it('normalizeGeometryLintReport 对损坏输入返回 undefined（后续按缺内容阻断）', () => {
    expect(normalizeGeometryLintReport(null)).toBeUndefined()
    expect(normalizeGeometryLintReport('junk')).toBeUndefined()
  })
})
