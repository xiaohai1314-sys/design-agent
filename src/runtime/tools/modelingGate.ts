import type { AcceptanceSummary, DimensionCheckResult } from './modelingAcceptance'
import type { EvidencePack } from './evidencePack'
import { evidenceReadiness } from './evidencePack'

export type ModelingGateName =
  | 'dimensionSource'
  | 'evidence'
  | 'visualAcceptance'
  | 'dimensionAssert'
  | 'correctionRounds'
  | 'delivery'

export interface ModelingGateState {
  schema: 'design-agent/modeling-gate@1'
  dimensionSourcePath?: string
  evidencePackPath?: string
  visualRounds: number
  correctionRounds: number
  visualSummary?: AcceptanceSummary
  dimensionResults?: DimensionCheckResult[]
  blockers: string[]
  warnings: string[]
  readyToDeliver: boolean
}

export function emptyModelingGateState(): ModelingGateState {
  return {
    schema: 'design-agent/modeling-gate@1',
    visualRounds: 0,
    correctionRounds: 0,
    blockers: ['缺 dimension_source.json：带尺寸建模任务必须先确定唯一尺寸数据源'],
    warnings: [],
    readyToDeliver: false
  }
}

/** 统一闸门：所有“不许宣称完成”的规则在这里收敛成 readyToDeliver。 */
export function evaluateModelingGate(input: {
  state: ModelingGateState
  dimensionSourcePath?: string
  evidencePack?: EvidencePack
  evidencePackPath?: string
  visualRounds?: number
  correctionRounds?: number
  visualSummary?: AcceptanceSummary
  dimensionResults?: DimensionCheckResult[]
  maxVisualRounds?: number
  maxCorrectionRounds?: number
}): ModelingGateState {
  const blockers: string[] = []
  const warnings: string[] = []
  const dimensionSourcePath = input.dimensionSourcePath ?? input.state.dimensionSourcePath
  const evidencePackPath = input.evidencePackPath ?? input.state.evidencePackPath
  const visualRounds = input.visualRounds ?? input.state.visualRounds
  const correctionRounds = input.correctionRounds ?? input.state.correctionRounds
  const visualSummary = input.visualSummary ?? input.state.visualSummary
  const dimensionResults = input.dimensionResults ?? input.state.dimensionResults

  if (!dimensionSourcePath) {
    blockers.push('缺 dimension_source.json：带尺寸建模任务必须先确定唯一尺寸数据源')
  }
  if (input.evidencePack) {
    const ready = evidenceReadiness(input.evidencePack)
    blockers.push(...ready.blockers)
    warnings.push(...ready.warnings)
  } else if (input.evidencePackPath || evidencePackPath) {
    // 已登记路径但本轮未载入内容：文件不存在或无法校验都按 blocker 处理，不能只警告放行
    blockers.push('依据包已登记但未在本轮校验内容（或文件已不存在），请重新载入 evidence_pack.json 做就绪检查')
  }

  if (!visualSummary) {
    blockers.push('缺视觉验收差异清单：有参考图时必须同机位比对并写入 acceptance/diffs.json')
  } else if (!visualSummary.converged) {
    blockers.push(
      `视觉验收未收敛：高 ${visualSummary.openHigh} 项、中 ${visualSummary.openMedium} 项未处理`
    )
  }
  const maxVisual = input.maxVisualRounds ?? 3
  if (visualRounds > maxVisual) {
    blockers.push(`视觉比对轮次 ${visualRounds} 超过上限 ${maxVisual}`)
  } else if (visualRounds === maxVisual && visualSummary?.converged !== true) {
    blockers.push(`视觉比对已满 ${maxVisual} 轮仍未收敛，须如实报告未收敛`)
  }

  if (!dimensionResults || dimensionResults.length === 0) {
    blockers.push('缺尺寸断言结果：至少跑一次 dimension_assert 并保存报告')
  } else {
    const failed = dimensionResults.filter((r) => r.status !== 'pass')
    if (failed.length > 0) {
      const missing = failed.filter((r) => r.status === 'missing').length
      blockers.push(
        `尺寸断言未通过：${failed.length} 项（缺测 ${missing} 项，超差 ${failed.length - missing} 项）`
      )
    }
  }
  const maxCorrection = input.maxCorrectionRounds ?? 2
  if (correctionRounds > maxCorrection) {
    blockers.push(`尺寸自动修正轮次 ${correctionRounds} 超过上限 ${maxCorrection}`)
  }

  return {
    schema: 'design-agent/modeling-gate@1',
    dimensionSourcePath,
    evidencePackPath,
    visualRounds,
    correctionRounds,
    visualSummary,
    dimensionResults,
    blockers,
    warnings,
    readyToDeliver: blockers.length === 0
  }
}
