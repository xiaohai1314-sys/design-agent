import { execFile } from 'node:child_process'
import { buildChildEnv, redactSecrets } from '@shared/childEnv'
import { promisify } from 'node:util'
import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { basename, dirname, join, relative } from 'node:path'
import { z } from 'zod'
import { DynamicStructuredTool } from '../modelAdapter'
import { resolveTarget } from './workspaceTools'
import { resolveToolCallId } from './callId'
import { TOOL_NAMES } from './toolNames'

const execFileAsync = promisify(execFile)

export interface AutomaticModelReport {
  schema?: string
  readyToDeliver: boolean
  /** 硬错误（几何/尺寸/原图核对）是否已通过；层高待确认时可为 true 但 readyToDeliver=false */
  previewReady?: boolean
  /** 仅可预览：模型已生成但关键尺寸待确认，禁止正式交付 */
  previewOnly?: boolean
  pendingConfirmations?: string[]
  deliveryBlockers?: string[]
  blockers: string[]
  modelPath?: string
  inputPath?: string
  sourcePath?: string
  repairs?: string[]
  assumptions?: string[]
  checks?: number
  scope?: string
  nextStep?: string
}

export interface AutomaticModelingParams {
  rootDir: string
  skillsRoot: string
  pythonExe: string
  signal?: AbortSignal
  allowedReadPaths?: string[]
  recordToolData: (id: string, data: unknown) => void
}

/** Fixed entry point, argv without a shell; no arbitrary executable or user-supplied script. */
export async function runAutomaticModeling(
  params: AutomaticModelingParams,
  inputPath: string,
  jobDir: string,
  verifyOnly = false
): Promise<AutomaticModelReport> {
  for (const path of [jobDir, join(jobDir, 'source.plan.json'), join(jobDir, 'model.glb'),
    join(jobDir, 'modeling', 'automatic.json'), join(jobDir, 'acceptance', 'dimensions.json'),
    join(jobDir, 'measure.json'), join(jobDir, 'dimension_source.json')]) resolveTarget(params.rootDir, path)
  const script = join(params.skillsRoot, 'cad', 'scripts', 'plan_model_pipeline.py')
  const args = [script, '--input', inputPath, '--job-dir', jobDir, ...(verifyOnly ? ['--verify-only'] : [])]
  let stdout: string
  try {
    const result = await execFileAsync(params.pythonExe, args, {
      cwd: params.rootDir, windowsHide: true, encoding: 'utf8', signal: params.signal,
      timeout: 300_000, maxBuffer: 4 * 1024 * 1024,
      env: buildChildEnv(process.env, { PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' })
    })
    stdout = result.stdout
  } catch (error) {
    if (params.signal?.aborted) throw error
    const failure = error as { code?: number; stdout?: string; message?: string }
    if (failure.code !== 1 || !failure.stdout) throw new Error(`自动建模未执行完成：${failure.message ?? error}`)
    stdout = failure.stdout
  }
  const report = JSON.parse(stdout.trim()) as AutomaticModelReport
  if (typeof report.readyToDeliver !== 'boolean' || !Array.isArray(report.blockers)) {
    throw new Error('自动建模报告格式无效，不能判定为完成')
  }
  return report
}

export function createAutomaticModelingTool(params: AutomaticModelingParams): DynamicStructuredTool {
  return new DynamicStructuredTool({
    name: TOOL_NAMES.AUTO_MODEL_PLAN,
    description: '自动图纸建模：输入已提取的 plan.json / building.json，一次完成派生数据修复、GLB 构建、读取实际顶点测量墙/洞口/柱/地面、尺寸与体积核对，返回 readyToDeliver、问题和成品路径。不依赖 SketchUp/Blender。只交付图纸结构白模；需要原生宿主格式、照片还原或楼梯楼板开洞时走对应宿主。原始图纸和硬尺寸不改。失败时按 blockers 修源数据或切宿主后继续，不要停在计划。',
    schema: z.object({
      plan_path: z.string().min(1).describe('plan.json 或 building.json 的工作区路径或已上传附件路径')
    }),
    func: async ({ plan_path }, runManager, config) => {
      const input = resolveTarget(params.rootDir, plan_path, params.allowedReadPaths)
      const key = randomUUID().slice(0, 12)
      const stem = basename(input).replace(/(?:\.plan|\.building)?\.json$/i, '').replace(/[^\p{L}\p{N}_-]/gu, '_').slice(0, 50)
      const jobDir = resolveTarget(params.rootDir, join(params.rootDir, 'models', 'generated', `${stem}_${key}`))
      const report = await runAutomaticModeling(params, input, jobDir)
      params.recordToolData(resolveToolCallId(runManager, config), {
        ...report, kind: 'modeling_gate', jobDir, inputPath: input,
        warnings: [...(report.scope ? [report.scope] : []), ...(report.assumptions ?? [])]
      })
      return JSON.stringify({ ...report, jobDir,
        instruction: report.readyToDeliver
          ? '网格数值验收通过。立即调用 deliver 交付 modelPath，并如实说明 scope 和 assumptions。'
          : report.previewOnly
            ? report.nextStep === 'restore_original_source'
              ? `模型已生成但原图独立核对未完成，当前仅可预览，不得调用 deliver 正式交付：${(report.deliveryBlockers ?? report.blockers ?? []).join('；')}。请恢复原图或提供可验证的同版基线后重新复验。`
              : `模型已生成但关键尺寸待确认，当前仅可预览，不得调用 deliver 正式交付：${(report.pendingConfirmations ?? []).join('；')}。请先确认层高并重跑 auto_model_plan。`
            : report.nextStep === 'review_tangent_source'
              ? '先核对图框、图层映射和现有附件，若有同一图纸的天正 T3 普通 DWG 副本，优先用它重新提取并复验。不得自动排除未核实的图层。仍缺源数据时列出具体图层和所需副本，禁止把当前模型当成成品。'
              : '自动流程尚未通过。根据 blockers 修复源数据后重调本工具，或改用宿主建模验收，交付时用 replaces_plan_path 指明本次 plan_path。不得交付旧模型冒充完成。'
      })
    }
  })
}

/** A ready flag on disk is insufficient: rerun the actual exported mesh measurements at delivery. */
export async function checkAutomaticModelDelivery(
  params: AutomaticModelingParams, modelPath: string
): Promise<string[] | null> {
  const reportPath = join(dirname(modelPath), 'modeling', 'automatic.json')
  if (!existsSync(reportPath)) return null
  try {
    const previous = JSON.parse(readFileSync(reportPath, 'utf8')) as AutomaticModelReport
    if (previous.schema !== 'design-agent/automatic-model@1' || !previous.modelPath || !previous.inputPath) {
      return ['自动建模报告缺少模型或源数据绑定，请重新调用 auto_model_plan']
    }
    const dir = dirname(modelPath)
    if (relative(previous.modelPath, modelPath) || relative(modelPath, join(dir, 'model.glb'))
      || !previous.sourcePath || relative(previous.sourcePath, join(dir, 'source.plan.json'))) {
      return ['待交付模型或源数据与自动验收模型不一致']
    }
    if (previous.previewOnly) {
      if (previous.nextStep === 'restore_original_source') {
        return [`模型仅可预览：${(previous.deliveryBlockers ?? previous.blockers ?? ['原图独立核对未完成']).join('；')}。恢复原图或提供可验证的同版基线后重新复验`]
      }
      return [`模型仅可预览：${(previous.pendingConfirmations ?? ['关键尺寸待确认']).join('；')}。确认后重新调用 auto_model_plan 再交付`]
    }
    if (previous.readyToDeliver !== true || previous.blockers?.length !== 0) return ['上次自动验收未通过，请重新构建']
    const input = resolveTarget(params.rootDir, previous.inputPath, params.allowedReadPaths)
    const report = await runAutomaticModeling(params, input, dirname(previous.modelPath), true)
    if (report.blockers.length) return report.blockers
    return report.readyToDeliver && report.modelPath && !relative(report.modelPath, modelPath)
      ? [] : ['待交付模型未通过复验']
  } catch (error) {
    if (params.signal?.aborted) throw error
    return [`自动建模验收无法复验：${error instanceof Error ? error.message : error}`]
  }
}
