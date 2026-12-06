import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { DynamicStructuredTool } from '../modelAdapter'
import { z } from 'zod'
import { resolvePathWithinRoot } from '@shared/workspacePaths'
import type { ModelingGateToolData } from '@shared/modelingTypes'
import type { EvidencePack } from './evidencePack'
import {
  emptyModelingGateState,
  evaluateModelingGate,
  type ModelingGateState
} from './modelingGate'
import { parseDimensionSource } from './dimensionSource'
import { normalizeDimensionResults, summarizeAcceptance, type AcceptanceDiff } from './modelingAcceptance'
import { resolveToolCallId } from './callId'
import { TOOL_NAMES } from './toolNames'

const GATE_PATH = 'modeling/gate.json'
const SOURCE_PATH = 'dimension_source.json'
const EVIDENCE_PATH = 'evidence_pack.json'
const DIFFS_PATH = 'acceptance/diffs.json'
const DIMENSIONS_PATH = 'acceptance/dimensions.json'

function readJsonIfExists(path: string): unknown {
  if (!existsSync(path)) return null
  return JSON.parse(readFileSync(path, 'utf8')) as unknown
}

function loadState(rootDir: string, jobDir: string): ModelingGateState {
  const gatePath = join(jobDir, GATE_PATH)
  const raw = readJsonIfExists(gatePath)
  if (!raw || typeof raw !== 'object') return emptyModelingGateState()
  return { ...emptyModelingGateState(), ...(raw as ModelingGateState) }
}

function resolveInside(rootDir: string, jobDir: string, rel: string): string {
  try {
    return resolvePathWithinRoot(rootDir, rel)
  } catch {
    return resolvePathWithinRoot(jobDir, rel)
  }
}

export function createModelingGateTool(params: {
  rootDir: string
  recordToolData: (toolCallId: string, data: ModelingGateToolData) => void
}): DynamicStructuredTool {
  return new DynamicStructuredTool({
    name: TOOL_NAMES.CHECK_MODELING_GATE,
    description:
      '建模交付闸门：读取 modeling/gate.json 任务包状态（或按需刷新 dimension_source/evidence_pack/acceptance 报告），输出 readyToDeliver 与 blockers。未通过前不得宣称模型完成或交付。',
    schema: z.object({
      job_dir: z.string().min(1).describe('建模任务包目录（工作区内相对路径或绝对路径）'),
      init: z.boolean().optional().describe('不存在时是否创建空 gate.json'),
      refresh: z.boolean().optional().describe('是否从任务包文件重新计算闸门状态'),
      visual_round: z.boolean().optional().describe('记一次视觉比对轮次（compose_image_compare 后调用）'),
      correction_round: z
        .boolean()
        .optional()
        .describe('记一次尺寸修正轮次（回写修正参数后调用）')
    }),
    func: async ({ job_dir, init, refresh, visual_round, correction_round }, runManager, config) => {
      const callId = resolveToolCallId(runManager, config)
      const jobDir = resolveInside(params.rootDir, params.rootDir, job_dir)
      const gatePath = join(jobDir, GATE_PATH)
      let state = loadState(params.rootDir, jobDir)

      const sourcePath = join(jobDir, SOURCE_PATH)
      const evidencePath = join(jobDir, EVIDENCE_PATH)
      const diffsPath = join(jobDir, DIFFS_PATH)
      const dimensionsPath = join(jobDir, DIMENSIONS_PATH)

      if (visual_round) state = { ...state, visualRounds: state.visualRounds + 1 }
      if (correction_round) state = { ...state, correctionRounds: state.correctionRounds + 1 }

      // 依据包只要登记过就强制重读内容，杜绝仅靠 warnings 放行的漏洞
      let evidencePack: EvidencePack | undefined
      if (refresh || !state.evidencePackPath || visual_round || correction_round) {
        // refresh 时先清掉依赖文件的旧状态：文件被删/损坏必须如实报缺，
        // 不能继续拿上一轮 gate.json 里的 pass/收敛状态蒙混过关。
        if (refresh) {
          state = {
            ...state,
            dimensionSourcePath: undefined,
            evidencePackPath: undefined,
            visualSummary: undefined,
            dimensionResults: []
          }
        }
        if (existsSync(sourcePath)) {
          parseDimensionSource(readJsonIfExists(sourcePath))
          state = { ...state, dimensionSourcePath: sourcePath }
        }
        if (existsSync(evidencePath)) {
          evidencePack = readJsonIfExists(evidencePath) as EvidencePack
          state = { ...state, evidencePackPath: evidencePath }
        }
        if (existsSync(diffsPath)) {
          const diffs = readJsonIfExists(diffsPath) as AcceptanceDiff[]
          state = { ...state, visualSummary: summarizeAcceptance(diffs) }
        }
        if (existsSync(dimensionsPath)) {
          const report = readJsonIfExists(dimensionsPath) as { results?: unknown }
          // 存在报告但内容非法/空时也应清空旧结果，让闸门如实报缺测而非残留上一轮 pass
          const results = normalizeDimensionResults(report?.results)
          state = { ...state, dimensionResults: results }
        }
      } else if (state.evidencePackPath && existsSync(state.evidencePackPath)) {
        // 未强制刷新时仍从登记路径重读，避免用旧状态蒙混过关
        evidencePack = readJsonIfExists(state.evidencePackPath) as EvidencePack
      }

      const next = evaluateModelingGate({
        state,
        dimensionSourcePath: state.dimensionSourcePath,
        evidencePack,
        evidencePackPath: state.evidencePackPath,
        visualRounds: state.visualRounds,
        correctionRounds: state.correctionRounds,
        visualSummary: state.visualSummary,
        dimensionResults: state.dimensionResults
      })

      mkdirSync(dirname(gatePath), { recursive: true })
      if (init || refresh || visual_round || correction_round || existsSync(gatePath)) {
        writeFileSync(gatePath, `${JSON.stringify(next, null, 2)}\n`, 'utf8')
      }
      params.recordToolData(callId, { ...next, kind: 'modeling_gate' })
      const lines = [
        `建模闸门：${next.readyToDeliver ? '通过，可交付' : '未通过，禁止宣称完成'}`,
        `任务包：${jobDir.replace(/\\/g, '/')}`,
        `视觉轮次：${next.visualRounds}；修正轮次：${next.correctionRounds}`,
        '阻断项：',
        ...(next.blockers.length
          ? next.blockers.map((b) => `- ${b}`)
          : ['- 无']),
        ...(next.warnings.length ? ['提醒：', ...next.warnings.map((w) => `- ${w}`)] : [])
      ]
      return lines.join('\n')
    }
  })
}
