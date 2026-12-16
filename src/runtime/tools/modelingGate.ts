import { DEFAULT_DIMENSION_TOLERANCE_MM, type AcceptanceSummary, type DimensionCheckResult, type DimensionExpectation } from './modelingAcceptance'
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
  /** geometry_lint 报告路径（P3-2 几何体检）；登记过就必须本轮校验内容 */
  geometryLintPath?: string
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

/** geometry_lint.json（宿主 Python/Ruby 产出）的宽松形状：camel/snake 双口径 */
export interface GeometryLintSummary {
  passed?: boolean
  issue_count?: number
  issueCount?: number
  high_count?: number
  highCount?: number
  /** medium 级 issue 摘要，进闸门 warnings */
  mediumIssues?: string[]
}

export function normalizeGeometryLintReport(raw: unknown): GeometryLintSummary | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const report = raw as GeometryLintSummary & { issues?: unknown }
  // issues 必须是数组才算合法报告：{} / {"issues":null} 的损坏报告兜底成空数组
  // 会 high=0 假通过；不合法一律 undefined 让闸门按「缺内容」阻断。
  if (!Array.isArray(report.issues)) return undefined
  const issues = report.issues as Array<{ kind?: string; severity?: string; id?: string; pair?: string }>
  const high = issues.filter((i) => i && i.severity === 'high').length
  const medium = issues.filter((i) => i && i.severity !== 'high')
  return {
    passed: high === 0,
    issue_count: typeof report.issue_count === 'number' ? report.issue_count : report.issueCount,
    high_count: high,
    mediumIssues: medium.map((i) =>
      `${i?.kind ?? 'issue'}${i?.id ? ` ${i.id}` : i?.pair ? ` ${i.pair}` : ''}`
    )
  }
}

/** 统一闸门：所有“不许宣称完成”的规则在这里收敛成 readyToDeliver。 */
export function evaluateModelingGate(input: {
  state: ModelingGateState
  expectations?: DimensionExpectation[]
  requireExpectations?: boolean
  dimensionSourcePath?: string
  evidencePack?: EvidencePack
  evidencePackPath?: string
  visualRounds?: number
  correctionRounds?: number
  visualSummary?: AcceptanceSummary
  dimensionResults?: DimensionCheckResult[]
  geometryLint?: GeometryLintSummary
  geometryLintPath?: string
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

  if (input.requireExpectations && !input.expectations?.length) {
    blockers.push('登记模型前须在 dimension_source.json 中列出待测尺寸 dimensions')
  }
  if (!dimensionResults || dimensionResults.length === 0) {
    blockers.push('缺尺寸断言结果：至少跑一次 dimension_assert 并保存报告')
  } else {
    const byId = new Map(dimensionResults.map((r) => [r.id, r]))
    if (byId.size !== dimensionResults.length) blockers.push('尺寸断言报告存在重复编号')
    for (const exp of input.expectations ?? []) {
      const result = byId.get(exp.id)
      const tolerance = exp.toleranceMm ?? DEFAULT_DIMENSION_TOLERANCE_MM
      if (!result) blockers.push('尺寸断言缺测：' + exp.id)
      else if (result.expectedMm !== exp.expectedMm) blockers.push('尺寸断言与源数据期望值不符：' + exp.id)
      else if (result.measuredMm !== null && Math.abs(result.measuredMm - exp.expectedMm) > tolerance) {
        blockers.push('尺寸断言未通过，超过源数据容差：' + exp.id)
      }
    }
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

  // P3-2 几何体检：登记过 geometry_lint 路径就必须本轮校验内容（文件缺失/损坏都算 blocker）；
  // 报告存在但有 high 级问题（穿插/悬空/翻转/反转）同样禁止宣称交付。
  const geometryLintPath = input.geometryLintPath ?? input.state.geometryLintPath
  const geometryLint = input.geometryLint
  if (geometryLintPath || geometryLint) {
    if (!geometryLint) {
      blockers.push('geometry_lint 已登记但未在本轮校验内容（或文件已不存在），请重跑宿主 geometry_lint 并登记报告')
    } else if (geometryLint.passed !== true) {
      blockers.push(
        `几何体检未通过：high 级问题 ${geometryLint.high_count ?? '?'} 项（穿插/悬空/法线翻转/整体反转），须定点修复后重跑`
      )
    } else if (geometryLint.mediumIssues?.length) {
      // medium 级（多层对齐告警等）不阻断，进提醒
      warnings.push(`几何体检提醒：${geometryLint.mediumIssues.slice(0, 5).join('；')}`)
    }
  }

  return {
    schema: 'design-agent/modeling-gate@1',
    dimensionSourcePath,
    evidencePackPath,
    visualRounds,
    correctionRounds,
    visualSummary,
    dimensionResults,
    geometryLintPath,
    blockers,
    warnings,
    readyToDeliver: blockers.length === 0
  }
}
