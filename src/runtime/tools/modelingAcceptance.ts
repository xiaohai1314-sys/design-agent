/**
* 建模验收闭环纯逻辑（建模真实度第 1 项）：
* 把 visual-acceptance 从「看一眼」升级为可收敛的闭环——同机位比对后产出
* 结构化差异清单，按清单逐项修正、重新比对，直到清单收敛或达到轮次上限；
* 尺寸断言把关键硬数（墙长 / 层高 / 洞口位置与尺寸）与任务给定值比对，超差报错。
*
* 本文件只有纯函数（差异清单汇总、收敛判定、尺寸断言、断言自动修正、
* 报告拼装、叠图像素数学），宿主侧脚本（blender/scripts/dimension_assert.py、
* sketchup/scripts/dimension_assert.rb）实现同一套比对语义，口径以本文件为准。
*/

/** 验收闭环轮次上限：超过即停并如实报告未收敛，不无限改下去 */
export const MAX_ACCEPTANCE_ROUNDS = 3

/** 尺寸断言默认容差（毫米）：期望未写 toleranceMm 时用它 */
export const DEFAULT_DIMENSION_TOLERANCE_MM = 10

// ---------- 差异清单 ----------

export type AcceptanceDiffKind =
| 'missing' // 参考图有、模型缺
| 'extra' // 模型多出参考图没有的
| 'misaligned' // 位置 / 朝向错位
| 'size' // 尺寸偏差（能估量时填 deviationMm）
| 'proportion' // 比例失调（局部尺寸对、整体比例不对）
| 'occlusion' // 穿插 / 悬空 / 遮挡关系错误
| 'material' // 材质分配明显错误（仅影响验收判定，不替代渲染验收）
| 'other'

export type AcceptanceDiffSeverity = 'high' | 'medium' | 'low'
export type AcceptanceDiffStatus = 'open' | 'fixed' | 'accepted'

export interface AcceptanceDiff {
/** 稳定编号（如 D1、D2），跨轮次不变，修正后只改 status 不删条目 */
id: string
/** 部位（如「南立面二层窗」「主楼梯梯段」） */
part: string
kind: AcceptanceDiffKind
severity: AcceptanceDiffSeverity
/** 估计偏差量（毫米），能量化时填，如窗台高差 120 */
deviationMm?: number
note: string
status: AcceptanceDiffStatus
}

export interface AcceptanceSummary {
total: number
open: number
openHigh: number
openMedium: number
openLow: number
fixed: number
accepted: number
/** 收敛 = 没有未处理的高 / 中严重度差异（低严重度可留档接受） */
converged: boolean
}

export function summarizeAcceptance(diffs: AcceptanceDiff[]): AcceptanceSummary {
const open = diffs.filter((d) => d.status === 'open')
const openHigh = open.filter((d) => d.severity === 'high').length
const openMedium = open.filter((d) => d.severity === 'medium').length
return {
total: diffs.length,
open: open.length,
openHigh,
openMedium,
openLow: open.length - openHigh - openMedium,
fixed: diffs.filter((d) => d.status === 'fixed').length,
accepted: diffs.filter((d) => d.status === 'accepted').length,
converged: openHigh === 0 && openMedium === 0
}
}

const DIFF_KINDS: ReadonlySet<string> = new Set([
  'missing',
  'extra',
  'misaligned',
  'size',
  'proportion',
  'occlusion',
  'material',
  'other'
])
const DIFF_SEVERITIES: ReadonlySet<string> = new Set(['high', 'medium', 'low'])
const DIFF_STATUSES: ReadonlySet<string> = new Set(['open', 'fixed', 'accepted'])

/**
 * 归一化宿主/模型写入的差异条目：缺少合法 status/severity/kind 的条目一律判非法，
 * 不能让 [{}] 这类空对象被 summarizeAcceptance 统计成「无未处理高/中风险」。
 */
export function normalizeAcceptanceDiff(raw: unknown): AcceptanceDiff | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const d = raw as Record<string, unknown>
  if (typeof d.id !== 'string' || !d.id.trim()) return null
  if (typeof d.kind !== 'string' || !DIFF_KINDS.has(d.kind)) return null
  if (typeof d.severity !== 'string' || !DIFF_SEVERITIES.has(d.severity)) return null
  if (typeof d.status !== 'string' || !DIFF_STATUSES.has(d.status)) return null
  if (d.part !== undefined && typeof d.part !== 'string') return null
  if (d.note !== undefined && typeof d.note !== 'string') return null
  const rawDeviation = d.deviationMm ?? d.deviation_mm
  if (
    rawDeviation !== undefined &&
    (typeof rawDeviation !== 'number' || !Number.isFinite(rawDeviation))
  ) {
    return null
  }
  return {
    id: d.id,
    part: typeof d.part === 'string' ? d.part : '',
    kind: d.kind as AcceptanceDiffKind,
    severity: d.severity as AcceptanceDiffSeverity,
    ...(typeof rawDeviation === 'number' ? { deviationMm: rawDeviation } : {}),
    note: typeof d.note === 'string' ? d.note : '',
    status: d.status as AcceptanceDiffStatus
  }
}

/** 整份差异清单校验：非数组或任意条目非法时返回 null（闸门按缺清单阻断） */
export function normalizeAcceptanceDiffs(raw: unknown): AcceptanceDiff[] | null {
  if (!Array.isArray(raw)) return null
  const out: AcceptanceDiff[] = []
  for (const item of raw) {
    const diff = normalizeAcceptanceDiff(item)
    if (!diff) return null
    out.push(diff)
  }
  return out
}

export type AcceptanceNextStep =
| { action: 'fix'; reason: string}
| { action: 'done'; reason: string}
| { action: 'stop'; reason: string}

/**
* 闭环下一步判定：
* - 已收敛 → done（可以出最终报告并交付）；
* - 未收敛但轮次用满 → stop（如实报告剩余差异，不宣称通过）；
* - 其余 → fix（按清单修最高严重度在前，再比对一轮）。
*/
export function acceptanceNextStep(
roundsUsed: number,
diffs: AcceptanceDiff[],
maxRounds: number = MAX_ACCEPTANCE_ROUNDS
): AcceptanceNextStep {
const s = summarizeAcceptance(diffs)
if (s.converged) {
return { action: 'done', reason: '差异清单已收敛（无未处理的高/中严重度差异）'}
}
if (roundsUsed >= maxRounds) {
return {
action: 'stop',
reason: `已达轮次上限 ${maxRounds} 轮仍未收敛：剩余高严重度 ${s.openHigh} 项、中严重度 ${s.openMedium} 项，须如实写入已知问题`
}
}
return {
action: 'fix',
reason: `未收敛（高 ${s.openHigh} / 中 ${s.openMedium} / 低 ${s.openLow} 项未处理），按严重度从高到低逐项修正后重新比对`
}
}

/** 修正顺序：open 在前，高严重度在前，同级按编号 */
export function sortDiffsForFix(diffs: AcceptanceDiff[]): AcceptanceDiff[] {
const sevRank: Record<AcceptanceDiffSeverity, number> = { high: 0, medium: 1, low: 2}
const statusRank: Record<AcceptanceDiffStatus, number> = { open: 0, fixed: 1, accepted: 2}
return [...diffs].sort(
(a, b) =>
statusRank[a.status] - statusRank[b.status] ||
sevRank[a.severity] - sevRank[b.severity] ||
a.id.localeCompare(b.id, 'en', { numeric: true})
)
}

// ---------- 尺寸断言 ----------

export interface DimensionExpectation {
/** 稳定编号（如 wall_south_len、storey_h、win_s2_w），与宿主测量字典的键一致 */
id: string
label: string
expectedMm: number
/** 容差（毫米），缺省用 DEFAULT_DIMENSION_TOLERANCE_MM */
toleranceMm?: number
}

export interface DimensionCheckResult {
id: string
label: string
expectedMm: number
/** 宿主没测到该项时为 null，状态 missing —— 断言缺数据不算通过 */
measuredMm: number | null
deviationMm: number | null
toleranceMm: number
status: 'pass' | 'fail' | 'missing'
}

/**
* 尺寸断言：measured 是宿主测得的 { id: 毫米值}。
* |实测 − 期望| ≤ 容差为 pass；超差 fail（报错项）；没测到为 missing。
*/
export function checkDimensions(
measured: Record<string, number>,
expectations: DimensionExpectation[],
defaultToleranceMm: number = DEFAULT_DIMENSION_TOLERANCE_MM
): DimensionCheckResult[] {
return expectations.map((exp) => {
const toleranceMm = exp.toleranceMm?? defaultToleranceMm
const raw = measured[exp.id]
if (typeof raw!== 'number' ||!Number.isFinite(raw)) {
return {
id: exp.id,
label: exp.label,
expectedMm: exp.expectedMm,
measuredMm: null,
deviationMm: null,
toleranceMm,
status: 'missing' as const
}
}
const deviationMm = Math.round((raw - exp.expectedMm) * 10) / 10
return {
id: exp.id,
label: exp.label,
expectedMm: exp.expectedMm,
measuredMm: raw,
deviationMm,
toleranceMm,
status: Math.abs(deviationMm) <= toleranceMm? ('pass' as const): ('fail' as const)
}
})
}

export function dimensionAssertPassed(results: DimensionCheckResult[]): boolean {
return results.length > 0 && results.every((r) => r.status === 'pass')
}

// ---------- 报告 ----------

export interface AcceptanceReportInput {
roundsUsed: number
maxRounds?: number
diffs: AcceptanceDiff[]
dimensionResults?: DimensionCheckResult[]
/** 同机位比对图 / 叠图路径，写进视觉证据 */
evidencePaths?: string[]
}

const KIND_LABEL: Record<AcceptanceDiffKind, string> = {
missing: '缺失',
extra: '多出',
misaligned: '错位',
size: '尺寸偏差',
proportion: '比例失调',
occlusion: '穿插/悬空',
material: '材质错分',
other: '其他'
}
const SEV_LABEL: Record<AcceptanceDiffSeverity, string> = { high: '高', medium: '中', low: '低'}

/** 最终差异报告（Markdown）：与各技能 visual-acceptance 的回执格式对齐并扩展。 */
export function buildAcceptanceReport(input: AcceptanceReportInput): string {
const maxRounds = input.maxRounds?? MAX_ACCEPTANCE_ROUNDS
const s = summarizeAcceptance(input.diffs)
const step = acceptanceNextStep(input.roundsUsed, input.diffs, maxRounds)
const lines: string[] = []
lines.push('')
lines.push(`轮次：${input.roundsUsed} / ${maxRounds}`)
if (input.evidencePaths && input.evidencePaths.length > 0) {
lines.push(`比对证据：${input.evidencePaths.join('；')}`)
}
if (input.dimensionResults && input.dimensionResults.length > 0) {
const passed = input.dimensionResults.filter((r) => r.status === 'pass').length
lines.push(`${passed}/${input.dimensionResults.length} 通过`)
for (const r of input.dimensionResults) {
if (r.status === 'pass') continue
lines.push(
r.status === 'missing'
? `- [缺测] ${r.label}（${r.id}）：期望 ${r.expectedMm}mm，宿主未测到`
: `- [超差] ${r.label}（${r.id}）：期望 ${r.expectedMm}mm，实测 ${r.measuredMm}mm，偏差 ${r.deviationMm}mm（容差 ±${r.toleranceMm}mm）`
)
}
}
lines.push(
`共 ${s.total} 项：已修 ${s.fixed}、接受 ${s.accepted}、未处理 ${s.open}（高 ${s.openHigh} / 中 ${s.openMedium} / 低 ${s.openLow}）`
)
for (const d of sortDiffsForFix(input.diffs)) {
const dev = typeof d.deviationMm === 'number'? `，估计偏差 ${d.deviationMm}mm`: ''
lines.push(
`- [${d.status}] ${d.id} ${d.part}｜${KIND_LABEL[d.kind]}｜严重度 ${SEV_LABEL[d.severity]}${dev}｜${d.note}`
)
}
const dimsOk =
!input.dimensionResults ||
input.dimensionResults.length === 0 ||
dimensionAssertPassed(input.dimensionResults)
lines.push(
`${s.converged && dimsOk? '已收敛': '未收敛'}——${step.reason}${dimsOk? '': '；且尺寸断言存在未通过项'}`
)
return lines.join('\n')
}

// ---------- 叠图像素数学（纯函数，IO 在 imageOverlay.ts） ----------

export interface RgbaImage {
data: Uint8Array
width: number
height: number
}

function clampByte(v: number): number {
return v < 0? 0: v > 255? 255: Math.round(v)
}

/** 等尺寸 RGBA 逐像素混合：out = top*alpha + bottom*(1-alpha)，alpha 通道取两者较大值 */
export function blendRgba(top: RgbaImage, bottom: RgbaImage, alpha: number): RgbaImage {
if (top.width!== bottom.width || top.height!== bottom.height) {
throw new Error(`叠图尺寸不一致：${top.width}x${top.height} vs ${bottom.width}x${bottom.height}`)
}
const a = Math.min(1, Math.max(0, alpha))
const out = new Uint8Array(top.data.length)
for (let i = 0; i < out.length; i += 4) {
out[i] = clampByte(top.data[i] * a + bottom.data[i] * (1 - a))
out[i + 1] = clampByte(top.data[i + 1] * a + bottom.data[i + 1] * (1 - a))
out[i + 2] = clampByte(top.data[i + 2] * a + bottom.data[i + 2] * (1 - a))
out[i + 3] = Math.max(top.data[i + 3], bottom.data[i + 3])
}
return { data: out, width: top.width, height: top.height}
}

/** 最近邻缩放（叠图前把两张图拉到同一画布用） */
export function resizeNearestRgba(src: RgbaImage, dstW: number, dstH: number): RgbaImage {
if (dstW <= 0 || dstH <= 0) throw new Error('目标尺寸必须为正')
if (src.width === dstW && src.height === dstH) {
return { data: new Uint8Array(src.data), width: dstW, height: dstH}
}
const out = new Uint8Array(dstW * dstH * 4)
for (let y = 0; y < dstH; y++) {
const sy = Math.min(src.height - 1, Math.floor((y * src.height) / dstH))
for (let x = 0; x < dstW; x++) {
const sx = Math.min(src.width - 1, Math.floor((x * src.width) / dstW))
const si = (sy * src.width + sx) * 4
const di = (y * dstW + x) * 4
out[di] = src.data[si]
out[di + 1] = src.data[si + 1]
out[di + 2] = src.data[si + 2]
out[di + 3] = src.data[si + 3]
}
}
return { data: out, width: dstW, height: dstH}
}

/** 并排拼图：两张图等高（以较高者为准，矮的等比放大），中间留 gapPx 白缝 */
export function sideBySideRgba(a: RgbaImage, b: RgbaImage, gapPx: number = 8): RgbaImage {
const h = Math.max(a.height, b.height)
const scaleA = h / a.height
const scaleB = h / b.height
const ra = resizeNearestRgba(a, Math.max(1, Math.round(a.width * scaleA)), h)
const rb = resizeNearestRgba(b, Math.max(1, Math.round(b.width * scaleB)), h)
const w = ra.width + gapPx + rb.width
const out = new Uint8Array(w * h * 4).fill(255)
const blit = (img: RgbaImage, ox: number): void => {
for (let y = 0; y < h; y++) {
const srcOff = y * img.width * 4
const dstOff = (y * w + ox) * 4
out.set(img.data.subarray(srcOff, srcOff + img.width * 4), dstOff)
}
}
blit(ra, 0)
blit(rb, ra.width + gapPx)
return { data: out, width: w, height: h}
}

// ---------- 断言自动修正（精度三缺口第 3 项） ----------

/** 自动修正轮次上限：两轮修不好就停，如实报告剩余偏差，不无限重建 */
export const MAX_CORRECTION_ROUNDS = 2

/**
 * 修正映射：尺寸 id → 决定它的组件参数。
 * 只登记「线性直改」关系：实测尺寸随该参数 1:1（或按 scale）增减，
 * 修正量 =（期望 − 实测）× scale。非线性关系不要登记，宁可列为不可修正。
 */
export interface DimensionCorrectionMapping {
  /** 数据文件里的组件条目名 */
  component: string
  /** 组件参数名（如 floor_h、opening_w） */
  param: string
  /** 尺寸随参数变化的比例，缺省 1 */
  scale?: number
}

export type CorrectionMapping = Record<string, DimensionCorrectionMapping>

export interface PlannedCorrection {
  dimId: string
  label: string
  component: string
  param: string
  /** 修正前参数值（同一参数被多项修正时为逐项累加后的中间值口径见 applyCorrectionPlan） */
  fromValue: number
  deltaMm: number
  toValue: number
}

export interface UncorrectableDim {
  dimId: string
  label: string
  reason: string
}

export interface CorrectionPlan {
  corrections: PlannedCorrection[]
  uncorrectable: UncorrectableDim[]
}

/**
 * 由断言结果 + 修正映射 + 当前参数集（{组件条目名: {参数名: 值}}）算修正计划。
 * pass 项跳过；missing（没测到）、映射缺失、当前值缺失、非线性（scale 非有限）、
 * 修正后参数 ≤ 0 的一律列入 uncorrectable 并写明原因，不硬凑。
 * 多个尺寸映射到同一参数时按结果顺序逐项累加（后一项基于前一项修正后的值）。
 */
export function planDimensionCorrections(
  results: DimensionCheckResult[],
  mapping: CorrectionMapping,
  currentParams: Record<string, Record<string, number>>
): CorrectionPlan {
  const corrections: PlannedCorrection[] = []
  const uncorrectable: UncorrectableDim[] = []
  const working: Record<string, Record<string, number>> = {}
  for (const [name, params] of Object.entries(currentParams)) {
    working[name] = { ...params }
  }
  for (const r of results) {
    if (r.status === 'pass') continue
    if (r.status === 'missing' || r.measuredMm === null || r.deviationMm === null) {
      uncorrectable.push({
        dimId: r.id,
        label: r.label,
        reason: '宿主未测到该项，没有实测值可算修正量（先补测点，不是改参数能解决的）'
      })
      continue
    }
    const map = mapping[r.id]
    if (!map) {
      uncorrectable.push({
        dimId: r.id,
        label: r.label,
        reason: '修正映射缺失：未登记该尺寸由哪个组件参数决定，不自动改'
      })
      continue
    }
    const scale = map.scale ?? 1
    if (!Number.isFinite(scale) || scale === 0) {
      uncorrectable.push({
        dimId: r.id,
        label: r.label,
        reason: `映射 scale=${map.scale} 不是有限非零数，关系非线性或未定，不自动改`
      })
      continue
    }
    const current = working[map.component]?.[map.param]
    if (typeof current !== 'number' || !Number.isFinite(current)) {
      uncorrectable.push({
        dimId: r.id,
        label: r.label,
        reason: `当前参数集里没有 ${map.component}.${map.param} 的数值，无从修正`
      })
      continue
    }
    const deltaMm = Math.round((r.expectedMm - r.measuredMm) * scale * 10) / 10
    const toValue = Math.round((current + deltaMm) * 10) / 10
    if (toValue <= 0) {
      uncorrectable.push({
        dimId: r.id,
        label: r.label,
        reason: `按偏差修正后 ${map.component}.${map.param} = ${toValue} ≤ 0，不合法`
      })
      continue
    }
    corrections.push({
      dimId: r.id,
      label: r.label,
      component: map.component,
      param: map.param,
      fromValue: current,
      deltaMm,
      toValue
    })
    working[map.component][map.param] = toValue
  }
  return { corrections, uncorrectable }
}

/** 把修正计划应用到参数集（返回新对象）：结果回写数据文件后按新参数重建 */
export function applyCorrectionPlan(
  currentParams: Record<string, Record<string, number>>,
  plan: CorrectionPlan
): Record<string, Record<string, number>> {
  const out: Record<string, Record<string, number>> = {}
  for (const [name, params] of Object.entries(currentParams)) {
    out[name] = { ...params }
  }
  for (const c of plan.corrections) {
    if (!out[c.component]) out[c.component] = {}
    out[c.component][c.param] = c.toValue
  }
  return out
}

/** 未通过项的总偏差（fail 项 |偏差| 之和；missing 不计入，它不是偏差问题） */
export function correctionTotalDeviation(results: DimensionCheckResult[]): number {
  return results
    .filter((r) => r.status === 'fail' && r.deviationMm !== null)
    .reduce((sum, r) => sum + Math.abs(r.deviationMm as number), 0)
}

export type CorrectionNextStep =
  | { action: 'fix'; reason: string }
  | { action: 'done'; reason: string }
  | { action: 'stop'; reason: string }

/**
 * 自动修正下一步判定：
 * - 断言全过 → done；
 * - 轮次用满（2 轮）→ stop，如实报告剩余偏差；
 * - 没有任何可执行修正（剩余全是不可修正项）→ stop，逐项说明原因；
 * - 本轮总偏差不小于上一轮（无改善）→ stop，继续改只会来回震荡；
 * - 其余 → fix（回写数据文件 → 改参数重建 → 复断言）。
 */
export function correctionNextStep(
  roundsUsed: number,
  results: DimensionCheckResult[],
  plan: CorrectionPlan,
  prevTotalDeviationMm?: number,
  maxRounds: number = MAX_CORRECTION_ROUNDS
): CorrectionNextStep {
  if (dimensionAssertPassed(results)) {
    return { action: 'done', reason: '尺寸断言全部通过，自动修正结束' }
  }
  const failing = results.filter((r) => r.status !== 'pass').length
  if (roundsUsed >= maxRounds) {
    return {
      action: 'stop',
      reason: `已达自动修正上限 ${maxRounds} 轮仍有 ${failing} 项未通过，须如实报告剩余偏差清单，禁止宣称通过`
    }
  }
  if (plan.corrections.length === 0) {
    return {
      action: 'stop',
      reason: `剩余 ${failing} 项未通过且均不可自动修正（原因见修正报告），须如实报告`
    }
  }
  const total = correctionTotalDeviation(results)
  if (prevTotalDeviationMm !== undefined && total >= prevTotalDeviationMm) {
    return {
      action: 'stop',
      reason: `总偏差未改善（${prevTotalDeviationMm}mm → ${total}mm），停止自动修正，须如实报告剩余偏差`
    }
  }
  return {
    action: 'fix',
    reason: `可自动修正 ${plan.corrections.length} 项（另 ${plan.uncorrectable.length} 项不可修正），回写数据文件后重建并复断言`
  }
}

/** 修正报告（Markdown 片段）：改了哪些参数、哪些改不了及原因，写进验收回执 */
export function buildCorrectionReport(plan: CorrectionPlan): string {
  const lines: string[] = []
  for (const c of plan.corrections) {
    lines.push(
      `- [修正] ${c.label}（${c.dimId}）：${c.component}.${c.param} ${c.fromValue} → ${c.toValue}（修正量 ${c.deltaMm > 0 ? '+' : ''}${c.deltaMm}mm）`
    )
  }
  for (const u of plan.uncorrectable) {
    lines.push(`- [不可修正] ${u.label}（${u.dimId}）：${u.reason}`)
  }
  if (lines.length === 0) lines.push('（无修正项）')
  return lines.join('\n')
}

/**
 * 归一化宿主 dimension_assert 报告里的单条结果。
 * Python / Ruby 脚本输出 snake_case，本模块的 DimensionCheckResult 是 camelCase；
 * 闸门过去直接强转导致 measuredMm 全为 undefined、误判为 missing。
 * 同时接受两种命名，缺字段按 missing 处理而不是伪造通过。
 */
export function normalizeDimensionResult(raw: unknown): DimensionCheckResult | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const pick = (snake: string, camel: string): unknown => r[camel] ?? r[snake]
  const id = pick('id', 'id')
  if (typeof id !== 'string' || !id.trim()) return null
  const expectedMm = pick('expected_mm', 'expectedMm')
  const measuredMm = pick('measured_mm', 'measuredMm')
  const toleranceMm = pick('tolerance_mm', 'toleranceMm')
  const num = (v: unknown): number | null =>
    typeof v === 'number' && Number.isFinite(v) ? v : null
  const measured = num(measuredMm)
  const expected = num(expectedMm)
  const tolerance = num(toleranceMm) ?? DEFAULT_DIMENSION_TOLERANCE_MM
  // 不信任宿主写的 status：缺测/超差项若原始 JSON 标为 'pass' 会直接放过闸门。
  // 一律按 measured/expected/tolerance 重算 deviation 与 status。
  const deviation = measured === null || expected === null ? null : Math.round((measured - expected) * 10) / 10
  const status =
    measured === null || expected === null
      ? 'missing'
      : Math.abs(measured - expected) <= tolerance
        ? 'pass'
        : 'fail'
  return {
    id,
    label: typeof r.label === 'string' ? r.label : id,
    expectedMm: expected ?? 0,
    measuredMm: measured,
    deviationMm: deviation,
    toleranceMm: tolerance,
    status
  }
}

/** 把整份宿主报告 results 数组归一化，过滤掉格式非法的条目 */
export function normalizeDimensionResults(raw: unknown): DimensionCheckResult[] {
  if (!Array.isArray(raw)) return []
  return raw
    .map(normalizeDimensionResult)
    .filter((r): r is DimensionCheckResult => r !== null)
}
