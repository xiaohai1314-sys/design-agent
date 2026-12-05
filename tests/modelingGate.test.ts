import { describe, expect, it } from 'vitest'
import {
  emptyModelingGateState,
  evaluateModelingGate
} from '../src/runtime/tools/modelingGate'
import { summarizeAcceptance, type AcceptanceDiff } from '../src/runtime/tools/modelingAcceptance'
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
