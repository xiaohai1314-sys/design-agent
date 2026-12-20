import type {
  CalibrationBuildResult,
  CalibrationBuildingReport,
  CalibrationDecisionPayload,
  CalibrationFrameInfo,
  CalibrationInspectResult,
  CalibrationLayerTemplate
} from '@shared/ipc'
import React from 'react'

/** 四步向导的步号 */
export type WizardStep = 1 | 2 | 3 | 4

export const STEPS: Array<{ id: WizardStep; title: string; subtitle: string }> = [
  { id: 1, title: '1. 体检分幅', subtitle: '导图排雷与选定平立剖' },
  { id: 2, title: '2. 图层映射', subtitle: '悬停红线高亮与模板复用' },
  { id: 3, title: '3. 平立剖校准', subtitle: '冲突裁决与多层 2D 叠图' },
  { id: 4, title: '4. 异常精修', subtitle: '定位修正与场地屋顶补全' }
]

export const BUILDING_TYPES = [
  { value: '', label: '自动识别' },
  { value: 'residential', label: '住宅 / 家装' },
  { value: 'education', label: '教育建筑' },
  { value: 'office', label: '办公建筑' },
  { value: 'commercial', label: '商业建筑' },
  { value: 'medical', label: '医疗建筑' }
]

/** 2D 叠图配色：基准层 / 对比层。图例色块与 SVG 描边共用，避免两处各写一个色值后漂移。 */
export const OVERLAY_BASE_COLOR = '#2563eb'
export const OVERLAY_CMP_COLOR = '#f97316'

export interface FrameSelectionItem {
  key: string
  file: string
  fileName: string
  info: CalibrationFrameInfo
  selected: boolean
  kind: 'plan' | 'elevation' | 'section' | 'ignore'
  level: number | 'roof'
}

export interface GlbPreviewState {
  path: string
  name: string
  triangles: number
  bytes: number
}

/** Step 2 的预览视口状态 */
export interface PreviewViewState {
  x: number
  y: number
  w: number
  h: number
}

/** CalibrationWorkbench 四步向导各步视图组件的公共 props 形状（各视图按需取用） */
export interface CalibrationStepProps {
  rootDir?: string
  busyText: string | null
  error: string | null
  setError: (v: string | null) => void
  flashToast: (msg: string) => void
  templates: CalibrationLayerTemplate[]
}

export type { CalibrationInspectResult }

/** 「发送到 AI 建模」的载荷：楼层摘要与交付路径在此统一拼装 */
export function buildModelingSendPayload(
  report: CalibrationBuildingReport,
  buildResult: CalibrationBuildResult
): { outputPath: string; isBuilding: boolean; summary: string } {
  const floorDesc = report.floors
    .map((f) => `${f.name}(标高${f.elevation}mm/层高${f.height}mm)`)
    .join('、')
  const summary = buildResult.isBuilding
    ? `已完成 ${report.floors.length} 层整楼校准（${floorDesc}），请直接基于校准好的 building.json 调用 SketchUp 建模并执行 plan_verify 核对。`
    : `已完成单层平面校准（${floorDesc}），请直接基于校准好的 plan.json 调用 SketchUp 建模并执行 plan_verify 核对。`
  return { outputPath: buildResult.outputPath, isBuilding: buildResult.isBuilding, summary }
}

/** 校准后白模底图 PNG 的发送载荷：画布落图与结构出图共用（必须用 backdropPath，不能用 .review.json） */
export function buildStructureAssetPayload(
  floor: { name: string; backdropPath: string },
  buildResult: CalibrationBuildResult | null
): { imagePath: string; name: string; summary: string } {
  return {
    imagePath: floor.backdropPath,
    name: `${floor.name}_白模线稿.png`,
    summary: `请以附件这张校准后的「${floor.name}」白模/平面线稿为结构参考，优先调用 render_with_structure 出效果图（若仅单图或未配多图渠道，改用 edit_image_with_ref）；严格保持墙体、门窗洞口与透视关系不变。${buildResult ? `\n已校准数据文件：${buildResult.outputPath}` : ''}`
  }
}

/** 校准台三个「发送」动作：建模 / AI 画布 / 结构出图，载荷拼装集中在此 */
export function createCalibrationSendActions(opts: {
  report: CalibrationBuildingReport | null
  buildResult: CalibrationBuildResult | null
  activeReviewFloor: { name: string; backdropPath: string | null } | null
  onSendToModeling: (p: { outputPath: string; isBuilding: boolean; summary: string }) => void
  onSendToCanvas?: (p: { path: string; name: string }) => void
  onSendToStructureRender?: (p: { imagePath: string; name: string; summary: string }) => void
}): { toModeling: () => void; toCanvas?: () => void; toStructureRender?: () => void } {
  const toModeling = (): void => {
    if (opts.report && opts.buildResult) {
      opts.onSendToModeling(buildModelingSendPayload(opts.report, opts.buildResult))
    }
  }
  const backdropPath = opts.activeReviewFloor?.backdropPath
  const asset =
    opts.activeReviewFloor && backdropPath
      ? buildStructureAssetPayload({ name: opts.activeReviewFloor.name, backdropPath }, opts.buildResult)
      : null
  const toCanvas =
    opts.onSendToCanvas && asset
      ? (): void => opts.onSendToCanvas!({ path: asset.imagePath, name: asset.name })
      : undefined
  const toStructureRender =
    opts.onSendToStructureRender && asset
      ? (): void => opts.onSendToStructureRender!(asset)
      : undefined
  return { toModeling, toCanvas, toStructureRender }
}

/** 层高校验：空串跳过（避免 Number('') === 0 误报「0mm」），<1000mm 记为已忽略并返回原因。
 * 传入 touchedHeights 时，未改动且与当前值相同的预填层高不提交，避免仅打开页面就确认默认值；
 * 用户明确改过（含改回同值）才提交同值确认。未传 touchedHeights 时，非空有效输入都视为显式提交。
 */
export function collectHeightDecisions(
  report: CalibrationBuildingReport,
  draftHeights: Record<string, string>,
  decisions: CalibrationDecisionPayload,
  touchedHeights?: Record<string, boolean>
): string[] {
  const ignored: string[] = []
  for (const fl of report.floors) {
    const lk = String(fl.level)
    const raw = (draftHeights[lk] ?? '').trim()
    if (!raw) continue
    const nh = Number(raw)
    if (!Number.isFinite(nh)) continue
    if (nh < 1000) ignored.push(`${fl.name}（${nh}mm）`)
    else if (touchedHeights && !touchedHeights[lk] && Math.abs(nh - fl.height) <= 0.5) continue
    else decisions.floor_heights![lk] = nh
  }
  return ignored
}
