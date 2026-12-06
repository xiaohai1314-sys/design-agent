import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { z } from 'zod'
import { DynamicStructuredTool } from '../modelAdapter'
import { resolvePathWithinRoot } from '@shared/workspacePaths'
import {
  EVIDENCE_PACK_SCHEMA,
  type EvidencePack
} from './evidencePack'
import {
  estimateBoxFromFrontFace,
  pixelDistance,
  scaleFromKnownLength,
  vanishingPoint,
  type ImageLine,
  type ImagePoint
} from './perspectiveCalib'
import {
  buildCorrectionReport,
  correctionTotalDeviation,
  normalizeDimensionResults,
  planDimensionCorrections,
  correctionNextStep
} from './modelingAcceptance'
import { resolveToolCallId } from './callId'
import { resolveTarget } from './workspaceTools'
import { TOOL_NAMES } from './toolNames'
import type { DimensionCorrectionToolData, PerspectiveCalibrationToolData } from '@shared/modelingTypes'

/**
 * P1 闭环：把已实现但只测不用的两个纯函数封成正式工具。
 * - calibrate_perspective：确定性透视定标，结果连 assumptions 一起写回 evidence_pack.json；
 * - plan_dimension_correction：按宿主实测 + 映射表产出修正计划（含防震荡判定）。
 */
export function createModelingPrecisionTools(params: {
  rootDir: string
  /** 用户上传附件（桌面/下载目录）只读白名单：参考图可从这里读 */
  allowedReadPaths?: string[]
  recordToolData: (toolCallId: string, data: PerspectiveCalibrationToolData | DimensionCorrectionToolData) => void
}): DynamicStructuredTool[] {
  // 工作区写入/报告路径走严格根内校验，不静默改写越界路径
  const resolveInside = (rel: string): string => resolvePathWithinRoot(params.rootDir, rel)

  const calibrate = new DynamicStructuredTool({
    name: TOOL_NAMES.CALIBRATE_PERSPECTIVE,
    description:
      '单图透视定标：从参考图上量出的两条平行线（求灭点）、已知真实长度的线段、正面宽高与背面高度，确定性反算比例与盒体估计，并把结果（含 assumptions）写回 evidence_pack.json。前提：已知长度线段必须位于正立面平面上（如立面分缝、正立面窗宽）；量门洞等退缩面会低估比例。只做估算，关键尺寸仍须用户给定并用尺寸断言复核。',
    schema: z.object({
      reference_image: z.string().min(1).describe('参考图本机路径（工作区内或用户上传附件）'),
      evidence_pack: z.string().min(1).describe('evidence_pack.json 的工作区内路径'),
      line_a1: z.object({ x: z.number(), y: z.number() }).describe('X 方向平行线 1 起点（像素）'),
      line_a2: z.object({ x: z.number(), y: z.number() }).describe('X 方向平行线 1 终点'),
      line_b1: z.object({ x: z.number(), y: z.number() }).describe('X 方向平行线 2 起点'),
      line_b2: z.object({ x: z.number(), y: z.number() }).describe('X 方向平行线 2 终点'),
      known_mm: z.number().positive().describe('已知真实长度（毫米），该线段须位于正立面平面上'),
      known_p1: z.object({ x: z.number(), y: z.number() }).describe('已知长度线段起点（像素）'),
      known_p2: z.object({ x: z.number(), y: z.number() }).describe('已知长度线段终点（像素）'),
      front_width_px: z.number().positive().describe('主体正面宽（像素）'),
      front_height_px: z.number().positive().describe('主体正面高（像素）'),
      back_height_px: z.number().positive().describe('主体背面高（像素）'),
      receding_dx_px: z.number().min(0).describe('退缩方向的水平位移（像素）'),
      create_if_missing: z.boolean().optional().describe('依据包不存在时是否创建')
    }),
    func: async (args, runManager, config) => {
      const callId = resolveToolCallId(runManager, config)
      // 参考图可能来自用户附件（桌面/下载目录白名单），读路径走 resolveTarget；
      // 依据包是工作区写入路径，走严格根内校验，越界直接报错不静默改写。
      const imagePath = resolveTarget(params.rootDir, args.reference_image, params.allowedReadPaths)
      const evidencePath = resolveInside(args.evidence_pack)
      if (!existsSync(imagePath)) throw new Error(`参考图不存在：${imagePath}`)
      if (!existsSync(evidencePath) && !args.create_if_missing) {
        throw new Error(`依据包不存在：${evidencePath}（确认后可用 create_if_missing 创建）`)
      }

      const l1: ImageLine = { a: args.line_a1, b: args.line_a2 }
      const l2: ImageLine = { a: args.line_b1, b: args.line_b2 }
      const vp1 = vanishingPoint(l1, l2)
      if (!vp1) throw new Error('两条 X 方向线近乎平行，无法求灭点；请重新标线')
      // 已知线段在该平面上的比例（mm/px）。注意它量的是哪块平面：
      // 盒体估计统一用「已知线段比例 × 正面像素宽」折算正面等效真实宽，
      // 保证 scaleFrontMmPerPx === localScale（若已知线段不在正立面平面，
      // 结果会偏 —— 该前提已写进 box.assumptions 一并落盘）。
      const pixelLen = pixelDistance(args.known_p1, args.known_p2)
      const localScale = scaleFromKnownLength(args.known_mm, pixelLen)
      if (!localScale) throw new Error('已知线段的像素长度为 0，无法定标')
      const box = estimateBoxFromFrontFace({
        frontWidthPx: args.front_width_px,
        frontHeightPx: args.front_height_px,
        backHeightPx: args.back_height_px,
        recedingDxPx: args.receding_dx_px,
        knownWidthMm: localScale * args.front_width_px
      })
      if (!box) throw new Error('盒体估计参数非法（宽/高/已知长度必须为正，退缩位移非负）')

      const existing: EvidencePack | null = existsSync(evidencePath)
        ? (JSON.parse(readFileSync(evidencePath, 'utf8')) as EvidencePack)
        : null
      const pack: EvidencePack = existing ?? {
        schema: EVIDENCE_PACK_SCHEMA,
        sourceImage: args.reference_image,
        supplementaryViews: [],
        createdAt: new Date().toISOString()
      }
      const calibration = {
        knownDimensions: [
          ...(pack.calibration?.knownDimensions ?? []).filter((d) => d.label !== '透视定标已知长度'),
          { label: '透视定标已知长度', mm: args.known_mm }
        ],
        vanishingPoints: [vp1 as ImagePoint],
        box,
        // 单灭点无法判定地平线倾角，是否水平拍摄沿用依据包既有标注（或缺省），
        // 不做伪造判定；两点透视接入后可用 isLevelCamera(vp1, vp2, w, h) 计算。
        levelCamera: pack.calibration?.levelCamera
      }
      const updated: EvidencePack = { ...pack, calibration }
      mkdirSync(dirname(evidencePath), { recursive: true })
      writeFileSync(evidencePath, `${JSON.stringify(updated, null, 2)}\n`, 'utf8')
      params.recordToolData(callId, {
        kind: 'perspective_calibration',
        evidencePath,
        ...box
      })
      return [
        `透视定标已写入：${evidencePath.replace(/\\/g, '/')}`,
        `局部比例：${localScale.toFixed(4)} mm/px；灭点 (${vp1.x.toFixed(1)}, ${vp1.y.toFixed(1)})`,
        `盒体估计：高 ${box.estHeightMm}mm、进深 ${box.estDepthMm}mm`,
        ...box.assumptions.map((a) => `- 前提：${a}`)
      ].join('\n')
    }
  })

  const correct = new DynamicStructuredTool({
    name: TOOL_NAMES.PLAN_DIMENSION_CORRECTION,
    description:
      '尺寸修正计划：读取宿主 dimension_assert 报告（dimensions.json，兼容 snake_case），由调用方提供尺寸 id → 组件参数映射（mapping）与当前参数（current_params），确定性产出修正计划、不可修项与防震荡 nextStep。不直接改文件，也不代读 dimension_source.json —— mapping 与 current_params 请从 dimension_source.json 与宿主参数里如实抄录，回写后重建模型并重跑断言。',
    schema: z.object({
      dimensions_json: z.string().min(1).describe('宿主实测报告 dimensions.json 的工作区内路径'),
      mapping: z.record(z.object({
        component: z.string().min(1),
        param: z.string().min(1),
        scale: z.number().optional()
      })).describe('尺寸 id → 组件参数映射'),
      current_params: z.record(z.record(z.number())).describe('组件名 → 参数名 → 当前值'),
      rounds_used: z.number().min(0).optional().describe('已用修正轮次（缺省 0）'),
      prev_total_deviation_mm: z.number().optional().describe('上一轮总偏差（毫米），用于防震荡判定')
    }),
    func: async (args, runManager, config) => {
      const callId = resolveToolCallId(runManager, config)
      const reportPath = resolveInside(args.dimensions_json)
      if (!existsSync(reportPath)) throw new Error(`实测报告不存在：${reportPath}`)
      const report = JSON.parse(readFileSync(reportPath, 'utf8')) as { results?: unknown }
      const results = normalizeDimensionResults(report.results)
      if (results.length === 0) throw new Error('报告里没有可用的 dimension 结果（全部缺测或格式非法）')

      const plan = planDimensionCorrections(results, args.mapping, args.current_params)
      // 与 correctionNextStep 同一口径：只汇总 fail 项，pass 项的容差内抖动不计入
      const total = correctionTotalDeviation(results)
      const step = correctionNextStep(args.rounds_used ?? 0, results, plan, args.prev_total_deviation_mm)
      params.recordToolData(callId, {
        kind: 'dimension_correction',
        correctionCount: plan.corrections.length,
        uncorrectableCount: plan.uncorrectable.length,
        nextStep: step.action,
        reason: step.reason
      })
      return [
        `修正计划：${plan.corrections.length} 项可自动修正，${plan.uncorrectable.length} 项不可修正`,
        buildCorrectionReport(plan),
        `总偏差：${total.toFixed(1)}mm`,
        `nextStep：${step.action} —— ${step.reason}`,
        '按计划回写参数后重建模型并重跑 dimension_assert，禁止直接宣称完成。'
      ].join('\n')
    }
  })

  return [calibrate, correct]
}
