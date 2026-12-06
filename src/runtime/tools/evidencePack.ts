/**
 * 反推建模依据包（建模真实度第 3 项）：单图反推三步产物（原图 + 透视定标 +
 * 深度图 + 多视图补图）的统一结构与就绪检查，落盘为 evidence_pack.json，
 * 技能流程按依据包建模（见 sketchup/blender 技能的 reverse-modeling-evidence.md）。
 *
 * 就绪规则（硬约束，不许绕）：
 * - 没有透视定标结果 → 不能当硬依据（blocker）：单图没有比例就是猜。
 * - 没有深度图且没有写明跳过原因 → blocker：深度步不许静默缺席，
 *   未配深度通道时必须显式记录 depthSkippedReason。
 * - 一致性存疑（suspect）的补图只是 warning：可用但不得作为硬依据。
 */
import type { BoxEstimate } from './perspectiveCalib'

export const EVIDENCE_PACK_SCHEMA = 'design-agent/evidence-pack@1'

export interface EvidenceCalibration {
  /** 用户给的已知尺寸（毫米），定标的锚 */
  knownDimensions: Array<{ label: string; mm: number }>
  /** 灭点（像素坐标，可缺：只做了正面比例定标时没有灭点） */
  vanishingPoints?: Array<{ x: number; y: number }>
  /** 相机近似水平（地平线过画面中线附近） */
  levelCamera?: boolean
  /** 盒体估计（含 assumptions，原文保留） */
  box?: BoxEstimate
  /**
   * 两点透视闭式定标（P2-1）：焦距/机位/比例与前提。机位单位毫米，
   * 世界系 X=横向、Y=进深、Z=竖直向上（Z-up），原点在已知线段中点。
   */
  twoPoint?: {
    mode: 'closed-form' | 'fallback-focal'
    f35Mm: number
    positionMm: [number, number, number]
    forward: [number, number, number]
    up: [number, number, number]
    scaleMmPerPx: number
    assumptions: string[]
  }
}

export interface SupplementaryView {
  path: string
  /** 视角：side / back / top / other */
  view: string
  /** 视觉通道一致性校验结论：consistent 一致 / suspect 存疑 / unchecked 未校验 */
  consistency: 'consistent' | 'suspect' | 'unchecked'
  note?: string
}

export interface EvidencePack {
  schema: typeof EVIDENCE_PACK_SCHEMA
  sourceImage: string
  calibration?: EvidenceCalibration
  depthImage?: string
  /** 未配深度通道/服务不可用时必须写明，深度步才算「明示跳过」 */
  depthSkippedReason?: string
  supplementaryViews: SupplementaryView[]
  createdAt: string
}

export function createEvidencePack(input: {
  sourceImage: string
  calibration?: EvidenceCalibration
  depthImage?: string
  depthSkippedReason?: string
  supplementaryViews?: SupplementaryView[]
  createdAt?: string
}): EvidencePack {
  return {
    schema: EVIDENCE_PACK_SCHEMA,
    sourceImage: input.sourceImage,
    ...(input.calibration ? { calibration: input.calibration } : {}),
    ...(input.depthImage ? { depthImage: input.depthImage } : {}),
    ...(input.depthSkippedReason ? { depthSkippedReason: input.depthSkippedReason } : {}),
    supplementaryViews: input.supplementaryViews ?? [],
    createdAt: input.createdAt ?? new Date().toISOString()
  }
}

export interface EvidenceReadiness {
  ready: boolean
  blockers: string[]
  warnings: string[]
}

/** 依据包就绪检查：ready=false 时技能流程必须先补齐 blocker，不许直接建模 */
export function evidenceReadiness(pack: EvidencePack): EvidenceReadiness {
  const blockers: string[] = []
  const warnings: string[] = []
  if (!pack.sourceImage) blockers.push('依据包缺原图路径')
  if (!pack.calibration) {
    blockers.push('缺透视定标结果：先用已知尺寸做定标，没有比例的单图反推只是猜形状')
  } else if (pack.calibration.knownDimensions.length === 0) {
    blockers.push('定标没有锚点：至少需要用户给 1 个真实尺寸')
  }
  if (!pack.depthImage && !pack.depthSkippedReason) {
    blockers.push('深度图缺席且未写明跳过原因：配深度通道跑 estimate_depth，或显式记录跳过原因')
  }
  for (const view of pack.supplementaryViews) {
    if (view.consistency === 'suspect') {
      warnings.push(`补图 ${view.path}（${view.view}）一致性存疑：只能参考，不得作为硬依据`)
    }
    if (view.consistency === 'unchecked') {
      warnings.push(`补图 ${view.path}（${view.view}）尚未做一致性校验`)
    }
  }
  // 只有一点透视盒体估计才需要警告进深未知；两点透视定标已闭式解出进深比例
  if (pack.calibration && !pack.calibration.box && !pack.calibration.twoPoint) {
    warnings.push('定标只有比例、没有盒体估计：进深方向仍是未知量，建模时逐项向用户确认')
  }
  return { ready: blockers.length === 0, blockers, warnings }
}

/** 可作为硬依据的补图（一致性通过的才算） */
export function hardBasisViews(pack: EvidencePack): SupplementaryView[] {
  return pack.supplementaryViews.filter((v) => v.consistency === 'consistent')
}
