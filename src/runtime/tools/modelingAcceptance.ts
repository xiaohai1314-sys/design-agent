/**
* 建模验收闭环纯逻辑（建模真实度第 1 项）：
* 把 visual-acceptance 从「看一眼」升级为可收敛的闭环——同机位比对后产出
* 结构化差异清单，按清单逐项修正、重新比对，直到清单收敛或达到轮次上限；
* 尺寸断言把关键硬数（墙长 / 层高 / 洞口位置与尺寸）与任务给定值比对，超差报错。
*
* 本文件只有纯函数（差异清单汇总、收敛判定、尺寸断言、报告拼装、叠图像素
* 数学），宿主侧脚本（blender/scripts/dimension_assert.py、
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
return results.every((r) => r.status === 'pass')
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
