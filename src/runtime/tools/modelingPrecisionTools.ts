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
  isLevelCamera,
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
import { calibrateTwoPoint } from './twoPointCalib'
import { TOOL_NAMES } from './toolNames'
import type {
  AskPerspectiveCalibrationToolData,
  DimensionCorrectionToolData,
  PerspectiveCalibrationToolData
} from '@shared/modelingTypes'
import type { PerspectiveCalibrationAnswer } from '@shared/protocol'

/**
 * P1 闭环：把已实现但只测不用的两个纯函数封成正式工具。
 * - calibrate_perspective：确定性透视定标，结果连 assumptions 一起写回 evidence_pack.json；
 * - plan_dimension_correction：按宿主实测 + 映射表产出修正计划（含防震荡判定）。
 */
export function createModelingPrecisionTools(params: {
  rootDir: string
  /** 用户上传附件（桌面/下载目录）只读白名单：参考图可从这里读 */
  allowedReadPaths?: string[]
  recordToolData: (
    toolCallId: string,
    data: PerspectiveCalibrationToolData | DimensionCorrectionToolData | AskPerspectiveCalibrationToolData
  ) => void
  /** 人机中断：请用户在图上门拖标定线（未注入时不注册该工具） */
  waitForPerspectiveCalibration?: (
    callId: string,
    imagePath: string,
    hint: string
  ) => Promise<PerspectiveCalibrationAnswer>
}): DynamicStructuredTool[] {
  // 工作区写入/报告路径走严格根内校验，不静默改写越界路径
  const resolveInside = (rel: string): string => resolvePathWithinRoot(params.rootDir, rel)

  const calibrate = new DynamicStructuredTool({
    name: TOOL_NAMES.CALIBRATE_PERSPECTIVE,
    description:
      '单图透视定标（两点透视优先）：标 X/Y 方向各两条平行线求灭点 + 一条已知真实长度线段，闭式解相机焦距/姿态/机位，产出可直接执行的 Blender/SketchUp 验收相机脚本（机位锁死后叠图偏差即纯模型误差），并写回 evidence_pack.json（含 assumptions）。前提不满足（竖线汇聚/焦距出界/根号≤0）时自动退化为回退焦距并在 assumptions 标注。另支持一点透视盒体估算法（给正面宽高/背面高/退缩位移）——两种模式按入参自动选择。只做估算，关键尺寸仍须用户给定并用尺寸断言复核。',
    schema: z.object({
      reference_image: z.string().min(1).describe('参考图本机路径（工作区内或用户上传附件）'),
      evidence_pack: z.string().min(1).describe('evidence_pack.json 的工作区内路径'),
      image_width: z.number().positive().optional().describe('两点透视：图像宽（像素）'),
      image_height: z.number().positive().optional().describe('两点透视：图像高（像素）'),
      // 两点透视输入：X/Y 各两条平行线 + 竖直线段（可选，三点透视检测）
      line_y1a: z.object({ x: z.number(), y: z.number() }).optional().describe('两点透视：Y 方向（进深）平行线 1 起点'),
      line_y1b: z.object({ x: z.number(), y: z.number() }).optional().describe('两点透视：Y 方向平行线 1 终点'),
      line_y2a: z.object({ x: z.number(), y: z.number() }).optional().describe('两点透视：Y 方向平行线 2 起点'),
      line_y2b: z.object({ x: z.number(), y: z.number() }).optional().describe('两点透视：Y 方向平行线 2 终点'),
      vertical_segments: z.array(z.object({
        a: z.object({ x: z.number(), y: z.number() }),
        b: z.object({ x: z.number(), y: z.number() })
      })).optional().describe('两点透视：竖直方向线段（门窗边/墙角，≥2 条做俯仰拍检测）'),
      fallback_f35: z.number().positive().optional().describe('两点透视退化时的回退焦距（35mm 等效 mm），缺省 35'),
      line_a1: z.object({ x: z.number(), y: z.number() }).describe('X 方向平行线 1 起点（两种模式都必填）'),
      line_a2: z.object({ x: z.number(), y: z.number() }).describe('X 方向平行线 1 终点（两种模式都必填）'),
      line_b1: z.object({ x: z.number(), y: z.number() }).describe('X 方向平行线 2 起点（两种模式都必填）'),
      line_b2: z.object({ x: z.number(), y: z.number() }).describe('X 方向平行线 2 终点（两种模式都必填）'),
      front_width_px: z.number().positive().optional().describe('一点透视：主体正面宽（像素）'),
      front_height_px: z.number().positive().optional().describe('一点透视：主体正面高（像素）'),
      back_height_px: z.number().positive().optional().describe('一点透视：主体背面高（像素）'),
      receding_dx_px: z.number().min(0).optional().describe('一点透视：退缩方向的水平位移（像素）'),
      known_mm: z.number().positive().describe('已知真实长度（毫米），该线段须位于正立面平面上'),
      known_p1: z.object({ x: z.number(), y: z.number() }).describe('已知长度线段起点（像素）'),
      known_p2: z.object({ x: z.number(), y: z.number() }).describe('已知长度线段终点（像素）'),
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

      const existing: EvidencePack | null = existsSync(evidencePath)
        ? (JSON.parse(readFileSync(evidencePath, 'utf8')) as EvidencePack)
        : null
      const pack: EvidencePack = existing ?? {
        schema: EVIDENCE_PACK_SCHEMA,
        sourceImage: args.reference_image,
        supplementaryViews: [],
        createdAt: new Date().toISOString()
      }

      // 模式选择：给了 Y 方向平行线 + 图像宽高 → 两点透视闭式定标；否则一点透视盒体估计
      const twoPoint =
        args.image_width !== undefined &&
        args.image_height !== undefined &&
        args.line_y1a !== undefined &&
        args.line_y1b !== undefined &&
        args.line_y2a !== undefined &&
        args.line_y2b !== undefined
      // X 方向两条线两种模式都必须给，防调用方漏传直接 TypeError
      if (args.line_a1 === undefined || args.line_a2 === undefined || args.line_b1 === undefined || args.line_b2 === undefined) {
        throw new Error('入参不全：X 方向两条平行线（line_a1/a2/b1/b2）两种定标模式都必须给出')
      }

      const lines: string[] = []
      let calibration: EvidencePack['calibration']

      if (twoPoint) {
        const out = calibrateTwoPoint({
          imageWidth: args.image_width!,
          imageHeight: args.image_height!,
          lineA: { a: args.line_a1!, b: args.line_a2! },
          lineB: { a: args.line_b1!, b: args.line_b2! },
          lineC: { a: args.line_y1a!, b: args.line_y1b! },
          lineD: { a: args.line_y2a!, b: args.line_y2b! },
          verticalSegments: args.vertical_segments?.map((s) => ({ a: s.a, b: s.b })),
          knownMm: args.known_mm,
          knownP1: args.known_p1,
          knownP2: args.known_p2,
          fallbackF35: args.fallback_f35
        })
        calibration = {
          knownDimensions: [
            ...(pack.calibration?.knownDimensions ?? []).filter((d) => d.label !== '透视定标已知长度'),
            { label: '透视定标已知长度', mm: args.known_mm }
          ],
          // 落盘的是 calibrateTwoPoint 实际求出的灭点，不是标线中点
          vanishingPoints: out.vanishingPoints,
          levelCamera: isLevelCamera(out.vanishingPoints[0], out.vanishingPoints[1], args.image_width!, args.image_height!),
          twoPoint: {
            mode: out.mode,
            f35Mm: out.pose.f35Mm,
            positionMm: out.pose.positionMm,
            forward: out.pose.forward,
            up: out.pose.up,
            scaleMmPerPx: out.pose.scaleMmPerPx,
            assumptions: out.assumptions
          }
        }
        lines.push(
          `两点透视定标已写入：${evidencePath.replace(/\\/g, '/')}（${out.mode === 'closed-form' ? '闭式解' : '回退焦距'}）`,
          `焦距 f35=${out.pose.f35Mm.toFixed(1)}mm；正立面比例 ${out.pose.scaleMmPerPx.toFixed(3)} mm/px`,
          `机位（世界系 mm，X=横向/Y=进深/Z=竖直向上，原点在已知线段中点）：(${out.pose.positionMm.map((v) => v.toFixed(0)).join(', ')})`,
          `验收相机脚本（宿主重建后先执行它锁机位，再渲染叠图）：`,
          `--- Blender Python ---`,
          out.blenderScript,
          `--- SketchUp Ruby ---`,
          out.sketchupScript,
          ...out.assumptions.map((a) => `- 前提：${a}`)
        )
        params.recordToolData(callId, {
          kind: 'perspective_calibration',
          evidencePath,
          mode: out.mode,
          f35Mm: out.pose.f35Mm,
          scaleMmPerPx: out.pose.scaleMmPerPx
        })
      } else {
        // 一点透视盒体估计（原路径）
        if (
          args.front_width_px === undefined || args.front_height_px === undefined ||
          args.back_height_px === undefined || args.receding_dx_px === undefined
        ) {
          throw new Error('入参不全：两点透视需 image_width/height + Y 方向两条平行线；一点透视需 front_width_px/front_height_px/back_height_px/receding_dx_px')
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

        calibration = {
          knownDimensions: [
            ...(pack.calibration?.knownDimensions ?? []).filter((d) => d.label !== '透视定标已知长度'),
            { label: '透视定标已知长度', mm: args.known_mm }
          ],
          vanishingPoints: [vp1 as ImagePoint],
          box,
          // 一点透视只有单灭点，无法判地平线倾角，沿用依据包既有标注（或缺省），不伪造判定
          levelCamera: pack.calibration?.levelCamera
        }
        lines.push(
          `透视定标已写入：${evidencePath.replace(/\\/g, '/')}`,
          `局部比例：${localScale.toFixed(4)} mm/px；灭点 (${vp1.x.toFixed(1)}, ${vp1.y.toFixed(1)})`,
          `盒体估计：高 ${box.estHeightMm}mm、进深 ${box.estDepthMm}mm`,
          ...box.assumptions.map((a) => `- 前提：${a}`)
        )
        params.recordToolData(callId, {
          kind: 'perspective_calibration',
          evidencePath,
          ...box
        })
      }

      const updated: EvidencePack = { ...pack, calibration }
      mkdirSync(dirname(evidencePath), { recursive: true })
      writeFileSync(evidencePath, `${JSON.stringify(updated, null, 2)}\n`, 'utf8')
      return lines.join('\n')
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

  // ask_perspective_calibration：把人机标定接进闭环，避免模型凭感觉猜相机参数
  if (params.waitForPerspectiveCalibration) {
    const askCalibration = new DynamicStructuredTool({
      name: TOOL_NAMES.ASK_PERSPECTIVE_CALIBRATION,
      description:
        '透视标定交互：当只有单张参考图、需要精确还原比例但用户未给相机参数时，弹出四点标定器让用户在图上拖出 X/Y 方向各两条平行线、一条已知长度线段并填写毫米数。返回结果可直接作为 calibrate_perspective 的入参（已按参数名整理），不要自己臆造像素坐标。',
      schema: z.object({
        reference_image: z.string().min(1).describe('参考图本机路径（工作区内或用户上传附件）'),
        hint: z.string().min(1).describe('展示在标定器顶部的引导提示，如「请沿屋檐和窗台各拖一条 X 方向线」')
      }),
      func: async ({ reference_image, hint }, runManager, config) => {
        const callId = resolveToolCallId(runManager, config)
        const imagePath = resolveTarget(params.rootDir, reference_image, params.allowedReadPaths)
        if (!existsSync(imagePath)) throw new Error(`参考图不存在：${imagePath}`)
        const answer = await params.waitForPerspectiveCalibration!(callId, imagePath, hint)
        if (answer.action === 'cancel') {
          params.recordToolData(callId, {
            kind: 'ask_perspective_calibration',
            hint,
            imagePath,
            result: 'cancelled'
          })
          return '用户取消了透视标定。请改为向用户索取关键真实尺寸（开间/进深/层高），或明确告知只能做比例近似。'
        }
        params.recordToolData(callId, {
          kind: 'ask_perspective_calibration',
          hint,
          imagePath,
          result: 'confirmed',
          lines: answer.lines,
          knownMm: answer.knownMm,
          imageWidth: answer.imageWidth,
          imageHeight: answer.imageHeight
        })
        // 直接把线映射成 calibrate_perspective 的入参名，减少模型拼参出错的空间
        const l = answer.lines
        const args = {
          reference_image,
          image_width: answer.imageWidth,
          image_height: answer.imageHeight,
          line_a1: l.x1.a,
          line_a2: l.x1.b,
          line_b1: l.x2.a,
          line_b2: l.x2.b,
          line_y1a: l.y1.a,
          line_y1b: l.y1.b,
          line_y2a: l.y2.a,
          line_y2b: l.y2.b,
          known_mm: answer.knownMm,
          known_p1: l.known.a,
          known_p2: l.known.b,
          ...(l.verticalSegments?.length
            ? { vertical_segments: l.verticalSegments.map((v) => ({ a: v.a, b: v.b })) }
            : {})
        }
        return `用户已完成四点透视标定（原图 ${answer.imageWidth}×${answer.imageHeight}，已知长度 ${answer.knownMm}mm）。请直接用以下参数调用 calibrate_perspective（不要改动坐标，也不要另行估算）：${JSON.stringify(args)}`
      }
    })
    return [calibrate, correct, askCalibration]
  }
  return [calibrate, correct]
}
