/**
 * 审图工作台的纯逻辑：统一四类审图结果、整改记录（review.issues）与版本对比。
 *
 * - 四类结果都落到同一套 ReviewItem / ReviewStatus（见 reviewStatus.ts）；
 * - 整改状态沿用人工审核的 { key, status, reason } 机制，写回各自结果 JSON 的 review.issues；
 * - 版本对比只按真实结果做匹配，匹配不上的就如实算「新增 / 已消除」，不猜。
 */
import type { ReviewItem, ReviewStatus } from './reviewStatus'
import { REVIEW_STATUS_LABELS } from './reviewStatus'

export type ReviewResultKind = 'codecheck' | 'audit' | 'review' | 'imagereview'

export const REVIEW_SOURCE_LABELS: Record<ReviewResultKind, string> = {
  codecheck: '规范初查',
  audit: '综合审查',
  review: '人工审核',
  imagereview: 'AI 效果图审查'
}

/** 整改处理状态：open 不写盘，等价于 review.issues 里没有这一条 */
export type RectificationState = 'open' | 'fixed' | 'ignored'
export type RectificationStatus = Exclude<RectificationState, 'open'>

export const RECTIFICATION_LABELS: Record<RectificationState, string> = {
  open: '待处理',
  fixed: '已处理',
  ignored: '已忽略'
}

export interface RectificationMark {
  key: string
  status: RectificationStatus
  reason?: string
  /** 标记时间（毫秒），导出时用于追溯；旧记录可能没有 */
  at?: number
}

export interface RectificationRow {
  sourceLabel: string
  sourcePath: string
  item: ReviewItem
  state: RectificationState
  reason?: string
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function finiteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function compact(value: string): string {
  return value.replace(/\s+/g, ' ').trim().toLowerCase()
}

/** 规范初查 / 综合审查 / 人工审核 / AI 效果图审查的结果文件识别 */
export function reviewResultKindOf(path: string): ReviewResultKind | null {
  const normalized = path.replace(/\\/g, '/')
  if (/\.imagereview\.json$/i.test(normalized)) return 'imagereview'
  if (/\.codecheck\.json$/i.test(normalized)) return 'codecheck'
  if (/\.audit\.json$/i.test(normalized)) return 'audit'
  if (/\.review\.json$/i.test(normalized)) return 'review'
  return null
}

/** 路径末段文件名（兼容 Windows 反斜杠）；审图工作台界面与数据层共用这一份 */
export function basenameOf(path: string): string {
  const normalized = path.replace(/\\/g, '/')
  const index = normalized.lastIndexOf('/')
  return index >= 0 ? normalized.slice(index + 1) : normalized
}

/**
 * 版本后缀只认显式写法（v1 / rev2 / 第2版）和日期戳（2026-12-13）。
 * 普通图号末尾的数字（A-101、A-102）是图号本身，不能当成版本，否则两张不同的图会被归成同一张。
 */
const VERSION_SUFFIX =
  /(?:[._-](?:v|rev|version)\s*\d+(?:[._-]\d+)*|第\s*\d+\s*版|[._-]\d{4}[._-]\d{1,2}[._-]\d{1,2})$/i

function versionSuffixOf(base: string): string | null {
  const match = VERSION_SUFFIX.exec(base)
  return match ? match[0] : null
}

/** 同一图纸的基准名：去掉结果后缀与末尾版本号，用来把多个版本归到一起 */
export function drawingBaseOf(path: string): string {
  const name = basenameOf(path)
  let base = name.replace(/\.(codecheck|audit|review|imagereview)\.json$/i, '')
  for (;;) {
    const suffix = versionSuffixOf(base)
    if (!suffix) return base
    base = base.slice(0, base.length - suffix.length)
  }
}

/** 版本标签：优先取文件名末尾的版本号，没有就用基准名 */
export function versionLabelOf(path: string): string {
  const name = basenameOf(path)
  const base = name.replace(/\.(codecheck|audit|review|imagereview)\.json$/i, '')
  const suffix = versionSuffixOf(base)
  return suffix ? suffix.replace(/^[._-]/, '') : base
}

/** 多层图纸里同一构件编号会重复出现，问题键必须带上楼层，否则两层会共用整改标记 */
function floorKeySuffix(item: ReviewItem): string {
  return item.floor === null ? '' : `|floor:${item.floor}`
}

/** 跨版本 / 跨来源稳定的问题标识：显式 key > 构件 + 项目 + 楼层 > 文字语义 */
export function reviewItemKey(item: ReviewItem): string {
  if (item.key) {
    // 人工审核的 key 由 plan_review_prep 生成并写进 plan.json，楼层未知时保持原样；
    // 楼层已知时仍要带上楼层，避免外部结果里不同楼层共用同一个显式 key 时整改 / 对比串联
    return item.floor === null ? item.key : `${item.key}|floor:${item.floor}`
  }
  if (item.target) {
    return `${item.target.kind}:${item.target.id}|${compact(item.title)}${floorKeySuffix(item)}`
  }
  return `item:${reviewItemSemanticKey(item)}`
}

/** 从清单里精确取回点击的条目：同编号多层时按下标 + key + 楼层核对，不取第一条 */
export function reviewItemAt(
  items: ReviewItem[],
  ref: { key: string; index: number; floor: number | null }
): ReviewItem | null {
  const atIndex = items[ref.index]
  if (atIndex && reviewItemKey(atIndex) === ref.key && atIndex.floor === ref.floor) return atIndex
  return items.find((item) => reviewItemKey(item) === ref.key && item.floor === ref.floor) ?? null
}

/** 构件 id 在不同版本里可能被重排；版本对比的兜底匹配用「项目 + 位置 + 条文 + 楼层」 */
export function reviewItemSemanticKey(item: ReviewItem): string {
  const clause = item.clauseRef
    ? `${item.clauseRef.standard} 第 ${item.clauseRef.article} 条`
    : item.clause
  const parts = [compact(item.title), normalizeMatchText(item.location), compact(clause)]
  if (item.floor !== null) parts.push(`floor:${item.floor}`)
  return parts.join('|')
}

/** 升级前的旧键：显式 key 原样，派生 key 不带楼层。只用于迁移历史整改记录 */
function legacyReviewItemKey(item: ReviewItem): string {
  if (item.key) return item.key
  if (item.target) return `${item.target.kind}:${item.target.id}|${compact(item.title)}`
  const clause = item.clauseRef
    ? `${item.clauseRef.standard} 第 ${item.clauseRef.article} 条`
    : item.clause
  return `item:${[compact(item.title), normalizeMatchText(item.location), compact(clause)].join('|')}`
}

/**
 * 把升级前按旧键保存的整改记录迁移到带楼层的新键。
 * 旧键能唯一对应一个条目时才迁移；对应多个楼层时无法判断属于哪一层，宁可不动也不跨楼层套用。
 */
export function migrateRectificationMarks(
  items: ReviewItem[],
  marks: Record<string, RectificationMark>
): Record<string, RectificationMark> {
  const currentKeys = new Set(items.map(reviewItemKey))
  const legacyCandidates = new Map<string, ReviewItem[]>()
  for (const item of items) {
    const legacy = legacyReviewItemKey(item)
    if (legacy === reviewItemKey(item)) continue
    const list = legacyCandidates.get(legacy)
    if (list) list.push(item)
    else legacyCandidates.set(legacy, [item])
  }
  let migrated = false
  const next = { ...marks }
  for (const [key, mark] of Object.entries(marks)) {
    if (currentKeys.has(key)) continue
    const candidates = legacyCandidates.get(key)
    if (!candidates || candidates.length !== 1) continue
    const targetKey = reviewItemKey(candidates[0])
    if (next[targetKey]) continue
    next[targetKey] = { ...mark, key: targetKey }
    delete next[key]
    migrated = true
  }
  return migrated ? next : marks
}

/**
 * 匹配用的位置文本：去掉 D1 / C2 / W3 这类构件编号与括号。
 * 重新提取后 id 会变，但「户门，主卧」这类位置描述不变；同一位置有多个同类问题时
 * 由 diff 的「唯一匹配」规则拒绝配对，不会张冠李戴。
 */
function normalizeMatchText(value: string): string {
  return compact(
    value
      .replace(/\b[A-Za-z]{1,4}\d+\b/g, ' ')
      .replace(/[（）()]/g, ' ')
  )
}

export function isProblemStatus(status: ReviewStatus): boolean {
  return status === 'fail' || status === 'warn'
}

/** 整改记录需要处理的项：不满足 / 需注意 / 未判定；满足项不占整改清单 */
export function isActionableStatus(status: ReviewStatus): boolean {
  return status !== 'pass'
}

export function problemItemsOf(items: ReviewItem[]): ReviewItem[] {
  return items.filter((item) => isProblemStatus(item.status))
}

export function countReviewStatuses(items: ReviewItem[]): Record<ReviewStatus, number> {
  const counts: Record<ReviewStatus, number> = { fail: 0, warn: 0, pass: 0, unverified: 0 }
  for (const item of items) counts[item.status] += 1
  return counts
}

function issueListOf(data: unknown): unknown[] {
  const record = asRecord(data)
  const review = record ? asRecord(record.review) : null
  const issues = review?.issues
  return Array.isArray(issues) ? issues : []
}

/** 从结果 JSON 的 review.issues 读回逐条处理状态（非法项忽略） */
export function readRectificationMarks(data: unknown): Record<string, RectificationMark> {
  const marks: Record<string, RectificationMark> = {}
  for (const raw of issueListOf(data)) {
    const record = asRecord(raw)
    if (!record) continue
    const key = text(record.key).trim()
    if (!key) continue
    if (record.status !== 'fixed' && record.status !== 'ignored') continue
    const reason = text(record.reason).trim()
    const at = finiteNumber(record.at)
    marks[key] = {
      key,
      status: record.status,
      ...(reason ? { reason } : {}),
      ...(at !== null ? { at } : {})
    }
  }
  return marks
}

export function rectificationStateOf(
  item: ReviewItem,
  marks: Record<string, RectificationMark>
): RectificationState {
  return marks[reviewItemKey(item)]?.status ?? 'open'
}

/** 把处理状态写回结果 JSON：保留 review 下其他字段，只替换 issues */
export function writeRectificationMarks(
  data: Record<string, unknown>,
  marks: Record<string, RectificationMark>,
  now: number = Date.now()
): Record<string, unknown> {
  const review = asRecord(data.review) ?? {}
  const issues = Object.values(marks)
    .filter((mark) => mark.key)
    .map((mark) => ({
      key: mark.key,
      status: mark.status,
      ...(mark.reason ? { reason: mark.reason } : {}),
      ...(mark.at !== undefined ? { at: mark.at } : {})
    }))
  return {
    ...data,
    review: { ...review, issues, updatedAt: new Date(now).toISOString() }
  }
}

/** 人工审核准备文件（<图名>.review.json）里的待核项 → 统一 ReviewItem */
export function readHumanReviewItems(data: unknown): ReviewItem[] {
  const record = asRecord(data)
  const issues = record?.issues
  if (!Array.isArray(issues)) return []
  const items: ReviewItem[] = []
  issues.forEach((raw, index) => {
    const issue = asRecord(raw)
    if (!issue) return
    const id = text(issue.id) || `I${index + 1}`
    const key = text(issue.key).trim()
    const level = text(issue.level)
    const targetRecord = asRecord(issue.target)
    const targetKind = targetRecord ? text(targetRecord.kind) : ''
    const targetId = targetRecord ? text(targetRecord.id) : ''
    const point = Array.isArray(issue.point) && issue.point.length >= 2 ? issue.point : null
    const x = point ? finiteNumber(point[0]) : null
    const y = point ? finiteNumber(point[1]) : null
    items.push({
      id,
      ...(key ? { key } : {}),
      // 人工审核的待核项是「提示核对」，warn 是提醒、info 是补充信息，都不能冒充已满足
      status: level === 'warn' ? 'warn' : 'unverified',
      title: text(issue.text) || '待核项',
      location: '',
      detail: '',
      clause: '',
      clauseRef: null,
      requirement: '',
      level,
      target: targetKind && targetId ? { kind: targetKind, id: targetId } : null,
      point: x !== null && y !== null ? [x, y] : null,
      // 审核准备文件是单张平面的清单，key 直接对应 plan.json 的 review.issues；
      // floor 保持 null，reviewItemKey 才不会给这些 key 追加楼层，审核框仍能对上
      floor: null
    })
  })
  return items
}

export interface ImageReviewRecord {
  imagePath: string
  referenceImagePath?: string
  /** 审查时图片的 mtime；图片被覆盖后据此判断旧结论已过期 */
  imageMtimeMs?: number
  reviewed: boolean
  pass: boolean | null
  score?: number
  issues: string[]
  promptFix?: string
  reason?: string
}

/** 解读 AI 效果图审查结果（对话 toolData 与 <图名>.imagereview.json 共用） */
export function readImageReviewRecord(data: unknown): ImageReviewRecord | null {
  const record = asRecord(data)
  if (!record) return null
  if (record.kind !== undefined && record.kind !== 'image_review') return null
  const imagePath = text(record.imagePath) || text(record.image)
  if (!imagePath) return null
  const reference = text(record.referenceImagePath) || text(record.reference)
  const reviewed = record.reviewed === true
  const pass = record.pass === true ? true : record.pass === false ? false : null
  const score = finiteNumber(record.score)
  const imageMtimeMs = finiteNumber(record.imageMtimeMs)
  const issues = Array.isArray(record.issues)
    ? record.issues.filter((item): item is string => typeof item === 'string' && item.trim() !== '')
    : []
  const promptFix = text(record.promptFix)
  const reason = text(record.reason)
  return {
    imagePath,
    ...(reference ? { referenceImagePath: reference } : {}),
    ...(imageMtimeMs !== null ? { imageMtimeMs } : {}),
    reviewed,
    pass,
    ...(score !== null && score >= 0 && score <= 100 ? { score } : {}),
    issues,
    ...(promptFix ? { promptFix } : {}),
    ...(reason ? { reason } : {})
  }
}

/** AI 审查结果 → 可落盘的 JSON（只写真实拿到过的判定，不补默认值） */
export function imageReviewToJson(record: ImageReviewRecord): Record<string, unknown> {
  return {
    schema: 'design-agent/image-review@1',
    kind: 'image_review',
    image: record.imagePath,
    ...(record.referenceImagePath ? { reference: record.referenceImagePath } : {}),
    ...(record.imageMtimeMs !== undefined ? { imageMtimeMs: record.imageMtimeMs } : {}),
    reviewed: record.reviewed,
    pass: record.pass,
    ...(record.score !== undefined ? { score: record.score } : {}),
    issues: record.issues,
    ...(record.promptFix ? { promptFix: record.promptFix } : {}),
    ...(record.reason ? { reason: record.reason } : {})
  }
}

/**
 * 图片被覆盖后，旧审查记录不能再挂在新图上。
 * 优先比审查时记录的图片 mtime；旧记录没有 mtime 时退回审查时间（图片比审查还新即为过期）。
 * 当前 mtime 未知（不在扫描范围内）时不判过期，避免误删真实结果。
 */
export function isImageReviewStale(
  record: ImageReviewRecord,
  currentMtimeMs: number | undefined,
  reviewedAt: number
): boolean {
  if (currentMtimeMs === undefined) return false
  if (record.imageMtimeMs !== undefined) return currentMtimeMs !== record.imageMtimeMs
  return reviewedAt > 0 && currentMtimeMs > reviewedAt
}

/** 为 AI 审查结果生成 sidecar 路径：<图名>.imagereview.json */
export function imageReviewSidecarPath(imagePath: string): string {
  const normalized = imagePath.replace(/\\/g, '/')
  const dot = normalized.lastIndexOf('.')
  const slash = normalized.lastIndexOf('/')
  return dot > slash ? `${normalized.slice(0, dot)}.imagereview.json` : `${normalized}.imagereview.json`
}

export function buildImageReviewSidecar(
  record: ImageReviewRecord,
  marks: Record<string, RectificationMark>,
  now: number = Date.now()
): Record<string, unknown> {
  return writeRectificationMarks(imageReviewToJson(record), marks, now)
}

export type ReviewDiffChange = 'added' | 'resolved' | 'persisting'

export interface ReviewDiffEntry {
  key: string
  change: ReviewDiffChange
  before: ReviewItem | null
  after: ReviewItem | null
  beforeStatus: ReviewStatus | null
  afterStatus: ReviewStatus | null
  /** key=按稳定标识匹配；item=构件 id 变了，按「项目 + 条文」唯一匹配 */
  matchedBy: 'key' | 'item' | null
  statusChanged: boolean
}

export interface ReviewDiff {
  entries: ReviewDiffEntry[]
  added: ReviewDiffEntry[]
  resolved: ReviewDiffEntry[]
  persisting: ReviewDiffEntry[]
  beforeProblems: number
  afterProblems: number
}

function diffEntry(
  change: ReviewDiffChange,
  before: ReviewItem | null,
  after: ReviewItem | null,
  matchedBy: 'key' | 'item' | null
): ReviewDiffEntry {
  return {
    key: after ? reviewItemKey(after) : before ? reviewItemKey(before) : '',
    change,
    before,
    after,
    beforeStatus: before?.status ?? null,
    afterStatus: after?.status ?? null,
    matchedBy,
    statusChanged: Boolean(before && after && before.status !== after.status)
  }
}

/**
 * 两个版本的问题增减：
 * 1. 先按稳定 key 精确匹配；
 * 2. 剩下的按「项目 + 条文」匹配，但只接受两边都恰好一条的，避免张冠李戴；
 * 3. 其余如实算新增 / 已消除。
 */
export interface ReviewDiffOptions {
  /** false 表示该版本没有做判定（规则不适用 / 覆盖率不足 / 没有检查项），不能拿它算增减 */
  beforeJudged?: boolean
  afterJudged?: boolean
}

export function diffReviewProblems(
  beforeItems: ReviewItem[],
  afterItems: ReviewItem[],
  options: ReviewDiffOptions = {}
): ReviewDiff | null {
  // 有一版没判定时，旧问题只是「没被检查」，不能算作已消除
  if (options.beforeJudged === false || options.afterJudged === false) return null
  const before = problemItemsOf(beforeItems)
  const after = problemItemsOf(afterItems)
  const beforeUsed = new Set<number>()
  const afterUsed = new Set<number>()
  const entries: ReviewDiffEntry[] = []

  const afterByKey = new Map<string, number[]>()
  after.forEach((item, index) => {
    const key = reviewItemKey(item)
    const list = afterByKey.get(key)
    if (list) list.push(index)
    else afterByKey.set(key, [index])
  })

  before.forEach((item, index) => {
    const candidates = afterByKey.get(reviewItemKey(item))
    const match = candidates?.find((candidate) => !afterUsed.has(candidate))
    if (match === undefined) return
    beforeUsed.add(index)
    afterUsed.add(match)
    entries.push(diffEntry('persisting', item, after[match], 'key'))
  })

  const beforeRest = before
    .map((item, index) => ({ item, index }))
    .filter((entry) => !beforeUsed.has(entry.index))
  const afterRest = after
    .map((item, index) => ({ item, index }))
    .filter((entry) => !afterUsed.has(entry.index))

  const groupBySemantic = (list: Array<{ item: ReviewItem; index: number }>): Map<string, Array<{ item: ReviewItem; index: number }>> => {
    const groups = new Map<string, Array<{ item: ReviewItem; index: number }>>()
    for (const entry of list) {
      const key = reviewItemSemanticKey(entry.item)
      const group = groups.get(key)
      if (group) group.push(entry)
      else groups.set(key, [entry])
    }
    return groups
  }

  const beforeGroups = groupBySemantic(beforeRest)
  const afterGroups = groupBySemantic(afterRest)
  for (const [semantic, beforeGroup] of beforeGroups) {
    if (beforeGroup.length !== 1) continue
    const afterGroup = afterGroups.get(semantic)
    if (!afterGroup || afterGroup.length !== 1) continue
    const beforeEntry = beforeGroup[0]
    const afterEntry = afterGroup[0]
    beforeUsed.add(beforeEntry.index)
    afterUsed.add(afterEntry.index)
    entries.push(diffEntry('persisting', beforeEntry.item, afterEntry.item, 'item'))
  }

  before.forEach((item, index) => {
    if (!beforeUsed.has(index)) entries.push(diffEntry('resolved', item, null, null))
  })
  after.forEach((item, index) => {
    if (!afterUsed.has(index)) entries.push(diffEntry('added', null, item, null))
  })

  const added = entries.filter((entry) => entry.change === 'added')
  const resolved = entries.filter((entry) => entry.change === 'resolved')
  const persisting = entries.filter((entry) => entry.change === 'persisting')
  return {
    entries,
    added,
    resolved,
    persisting,
    beforeProblems: before.length,
    afterProblems: after.length
  }
}

function clauseTextOf(item: ReviewItem): string {
  return item.clauseRef
    ? `${item.clauseRef.standard} 第 ${item.clauseRef.article} 条`
    : item.clause
}

function csvCell(value: unknown): string {
  const textValue = String(value ?? '')
  return /[",\r\n]/.test(textValue) ? `"${textValue.replace(/"/g, '""')}"` : textValue
}

/** 整改记录 CSV（带 BOM，Excel 直接打开中文不乱码） */
export function buildRectificationCsv(rows: RectificationRow[]): string {
  const header = ['序号', '来源', '来源文件', '楼层', '项目', '位置', '审查结论', '说明', '依据', '处理状态', '处理原因']
  const lines = [header.join(',')]
  rows.forEach((row, index) => {
    lines.push(
      [
        index + 1,
        row.sourceLabel,
        row.sourcePath,
        row.item.floor === null ? '' : row.item.floor,
        row.item.title,
        row.item.location,
        REVIEW_STATUS_LABELS[row.item.status],
        row.item.detail,
        clauseTextOf(row.item),
        RECTIFICATION_LABELS[row.state],
        row.reason ?? ''
      ]
        .map(csvCell)
        .join(',')
    )
  })
  return `﻿${lines.join('\r\n')}\r\n`
}
