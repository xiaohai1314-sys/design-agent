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
import { expectationsFromSource, parseDimensionSource } from './dimensionSource'
import {
  normalizeAcceptanceDiffs,
  normalizeDimensionResults,
  summarizeAcceptance
} from './modelingAcceptance'
import { normalizeGeometryLintReport } from './modelingGate'
import { resolveToolCallId } from './callId'
import { TOOL_NAMES } from './toolNames'
import { registerModelingArtifacts } from './modelingArtifacts'

const GATE_PATH = 'modeling/gate.json'
const SOURCE_PATH = 'dimension_source.json'
const EVIDENCE_PATH = 'evidence_pack.json'
const DIFFS_PATH = 'acceptance/diffs.json'
const DIMENSIONS_PATH = 'acceptance/dimensions.json'
const GEOMETRY_LINT_PATH = 'geometry/geometry_lint.json'

function readJsonIfExists(path: string): unknown | typeof FAILED_JSON {
  if (!existsSync(path)) return null
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as unknown
  } catch {
    return FAILED_JSON
  }
}

/** JSON 损坏标记：与「文件不存在」（null）区分，让闸门按 blocker 处理而非静默跳过 */
const FAILED_JSON = Symbol('failed-json')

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
      '建模交付闸门：读取 modeling/gate.json 任务包状态（或按需刷新 dimension_source/evidence_pack/acceptance/geometry_lint 报告），输出 readyToDeliver 与 blockers。未通过前不得宣称模型完成或交付。geometry/geometry_lint.json 存在时会校验几何体检（穿插/悬空/法线）结果，有 high 级问题会阻断交付。',
    schema: z.object({
      job_dir: z.string().min(1).describe('建模任务包目录（工作区内相对路径或绝对路径）'),
      init: z.boolean().optional().describe('不存在时是否创建空 gate.json'),
      refresh: z.boolean().optional().describe('是否从任务包文件重新计算闸门状态'),
      model_paths: z.array(z.string().min(1)).min(1).optional().describe('验收通过后绑定的实际模型路径（相对工作区根目录或绝对路径）；交付前必须登记，改模型后需重新实测登记'),
      visual_round: z.boolean().optional().describe('记一次视觉比对轮次（compose_image_compare 后调用）'),
      correction_round: z
        .boolean()
        .optional()
        .describe('记一次尺寸修正轮次（回写修正参数后调用）')
    }),
    func: async ({ job_dir, init, refresh, visual_round, correction_round, model_paths }, runManager, config) => {
      const callId = resolveToolCallId(runManager, config)
      const jobDir = resolveInside(params.rootDir, params.rootDir, job_dir)
      const gatePath = join(jobDir, GATE_PATH)
      let state = loadState(params.rootDir, jobDir)

      const sourcePath = join(jobDir, SOURCE_PATH)
      const evidencePath = join(jobDir, EVIDENCE_PATH)
      const diffsPath = join(jobDir, DIFFS_PATH)
      const dimensionsPath = join(jobDir, DIMENSIONS_PATH)
      const lintPath = join(jobDir, GEOMETRY_LINT_PATH)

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
            visualSummary: undefined,
            dimensionResults: []
          }
        }
        if (existsSync(evidencePath)) {
          const pack = readJsonIfExists(evidencePath)
          // 损坏 JSON 不崩工具，也不能清路径绕过校验：保留登记路径但不传内容，
          // 让 evaluateModelingGate 报「依据包已登记但未在本轮校验内容」blocker
          if (pack === FAILED_JSON) {
            state = { ...state, evidencePackPath: evidencePath }
          } else {
            evidencePack = pack as EvidencePack
            state = { ...state, evidencePackPath: evidencePath }
          }
        }
        if (existsSync(lintPath)) {
          // P3-2：宿主跑了 geometry_lint 就登记路径；内容在 evaluateModelingGate 里校验
          state = { ...state, geometryLintPath: lintPath }
        }
      } else if (state.evidencePackPath && existsSync(state.evidencePackPath)) {
        // 未强制刷新时仍从登记路径重读，避免用旧状态蒙混过关；
        // 损坏 JSON 同样保留路径不传内容，按「已登记但未在本轮校验」报 blocker
        const pack = readJsonIfExists(state.evidencePackPath)
        if (pack === FAILED_JSON) {
          state = { ...state, evidencePackPath: state.evidencePackPath }
        } else {
          evidencePack = pack as EvidencePack
        }
      }

      // 尺寸数据源 / 差异清单 / 尺寸断言报告每次都从磁盘重读：
      // 刷新后这些文件再被改坏、清空或删除，普通检查也必须立即报 blocker，
      // 不能沿用 gate.json 里上一轮的收敛/pass 状态。
      let expectations: ReturnType<typeof expectationsFromSource> = []
      if (existsSync(sourcePath)) {
        const source = readJsonIfExists(sourcePath)
        if (source === FAILED_JSON) {
          state = { ...state, dimensionSourcePath: undefined }
        } else {
          try {
            expectations = expectationsFromSource(parseDimensionSource(source))
            state = { ...state, dimensionSourcePath: sourcePath }
          } catch {
            state = { ...state, dimensionSourcePath: undefined }
          }
        }
      } else {
        state = { ...state, dimensionSourcePath: undefined }
      }

      if (existsSync(diffsPath)) {
        const rawDiffs = readJsonIfExists(diffsPath)
        // 损坏 JSON / 非数组 / 任一条目缺字段同样不能喂 summarizeAcceptance：
        // 逐条校验，任一非法就清空 visualSummary，让闸门按「缺视觉验收差异清单」如实报 blocker
        const diffs = rawDiffs === FAILED_JSON ? null : normalizeAcceptanceDiffs(rawDiffs)
        state = { ...state, visualSummary: diffs ? summarizeAcceptance(diffs) : undefined }
      } else {
        state = { ...state, visualSummary: undefined }
      }

      if (existsSync(dimensionsPath)) {
        const report = readJsonIfExists(dimensionsPath)
        // 存在报告但内容非法/空时也应清空旧结果，让闸门如实报缺测而非残留上一轮 pass
        const results =
          report === FAILED_JSON
            ? []
            : normalizeDimensionResults((report as { results?: unknown } | null)?.results)
        state = { ...state, dimensionResults: results }
      } else {
        state = { ...state, dimensionResults: [] }
      }

      // geometry_lint 内容每次都从登记路径重读：文件被删/损坏都必须如实报 blocker
      let geometryLint: ReturnType<typeof normalizeGeometryLintReport>
      let lintContentFailed = false
      const lintReadPath = state.geometryLintPath ?? (existsSync(lintPath) ? lintPath : undefined)
      if (lintReadPath && existsSync(lintReadPath)) {
        const raw = readJsonIfExists(lintReadPath)
        if (raw === FAILED_JSON) {
          lintContentFailed = true
        } else {
          geometryLint = normalizeGeometryLintReport(raw)
        }
      }

      const next = evaluateModelingGate({
        state,
        expectations,
        requireExpectations: !!model_paths || existsSync(join(jobDir, 'modeling', 'artifacts.json')),
        dimensionSourcePath: state.dimensionSourcePath,
        evidencePack,
        evidencePackPath: state.evidencePackPath,
        visualRounds: state.visualRounds,
        correctionRounds: state.correctionRounds,
        visualSummary: state.visualSummary,
        dimensionResults: state.dimensionResults,
        // 损坏 JSON 视作「登记了路径但内容非法」：不传内容即触发 blocker
        geometryLint: lintContentFailed ? undefined : geometryLint,
        geometryLintPath: state.geometryLintPath ?? (geometryLint || lintContentFailed ? lintPath : undefined)
      })

      mkdirSync(dirname(gatePath), { recursive: true })
      if (model_paths && next.readyToDeliver) {
        try {
          registerModelingArtifacts(jobDir, model_paths.map((path: string) => resolveInside(params.rootDir, jobDir, path)))
        } catch (error) {
          next.readyToDeliver = false
          next.blockers.push(error instanceof Error ? error.message : String(error))
        }
      }
      if (init || refresh || visual_round || correction_round || model_paths || existsSync(gatePath)) {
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
