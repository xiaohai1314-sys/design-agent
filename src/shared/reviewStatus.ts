/**
 * 审图状态的统一口径：规范初查、人工审核、AI 效果图审查和汇报都按这一套状态说话。
 * 取值与文案和 report-pack/scripts/codecheck_view.py 保持一致（Python 侧不能直接 import 这里）。
 */

export type ReviewStatus = 'fail' | 'warn' | 'pass' | 'unverified'

export const REVIEW_STATUS_LABELS: Record<ReviewStatus, string> = {
  fail: '不满足',
  warn: '需注意',
  pass: '满足',
  unverified: '未判定'
}

/** 清单与汇报里的排序：先说不满足，再说需注意，满足放最后 */
export const REVIEW_STATUS_ORDER: ReviewStatus[] = ['fail', 'warn', 'pass', 'unverified']

export function normalizeReviewStatus(raw: unknown): ReviewStatus {
  const value = String(raw ?? '').trim().toLowerCase()
  if (value === 'fail' || value === '不满足') return 'fail'
  if (value === 'warn' || value === 'warning' || value === '需注意') return 'warn'
  if (value === 'pass' || value === 'ok' || value === '满足') return 'pass'
  return 'unverified'
}

export interface ReviewTarget {
  kind: string
  id: string
}

export interface ReviewClauseRef {
  standard: string
  article: string
}

export interface ReviewItem {
  id: string
  /** 人工审核等来源自带的稳定 key；规范初查 / 综合审查通常没有 */
  key?: string
  status: ReviewStatus
  title: string
  location: string
  detail: string
  clause: string
  clauseRef: ReviewClauseRef | null
  requirement: string
  level: string
  target: ReviewTarget | null
  point: [number, number] | null
  /** 多层审查时问题所在楼层；单层审查为 null */
  floor: number | null
}

/** 规范初查 / 综合审查结果文件（审图面板按文件名路由） */
export function isReviewResultPath(path: string): boolean {
  return /\.(codecheck|audit)\.json$/i.test(path.replace(/\\/g, '/'))
}

export interface CodecheckVerdict {
  /** false 表示这次没有做判定（规则库不适用 / 房间识别不全 / 没有检查项），items 一定为空 */
  judged: boolean
  reason: string
  summary: string
  rules: string
  counts: Record<ReviewStatus, number>
  items: ReviewItem[]
}

const BUILDING_TYPE_LABELS: Record<string, string> = {
  residential: '住宅',
  education: '教育（学校）',
  office: '办公',
  medical: '医疗',
  commercial: '商业',
  industrial: '工业'
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {}
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function findingsOf(data: Record<string, unknown>): Record<string, unknown>[] {
  for (const key of ['findings', 'items', 'checks']) {
    const value = data[key]
    if (Array.isArray(value)) return value.map(asRecord).filter((item) => Object.keys(item).length > 0)
  }
  return []
}

function targetOf(value: unknown): ReviewTarget | null {
  const rec = asRecord(value)
  const kind = text(rec.kind)
  const id = text(rec.id)
  return kind && id ? { kind, id } : null
}

function pointOf(value: unknown): [number, number] | null {
  if (!Array.isArray(value) || value.length < 2) return null
  const [x, y] = value
  return typeof x === 'number' && Number.isFinite(x) && typeof y === 'number' && Number.isFinite(y) ? [x, y] : null
}

function clauseRefOf(value: unknown): ReviewClauseRef | null {
  const rec = asRecord(value)
  const standard = text(rec.standard)
  const article = text(rec.article)
  return standard && article ? { standard, article } : null
}

export function rulesLabelOf(data: unknown): string {
  const record = asRecord(data)
  const name = text(record.rules)
  const version = text(record.rulesVersion)
  if (!version) return name
  return name ? `${name}（规则版本 ${version}）` : `规则版本 ${version}`
}

/**
 * 解读一份规范初查 JSON（plan_codecheck.py 的 <图名>.codecheck.json）。
 * 与 codecheck_view.judge 同一套判断：没有做判定时不能显示成「没有不满足项」。
 */
export function readCodecheckVerdict(data: unknown): CodecheckVerdict {
  const record = asRecord(data)
  const items: ReviewItem[] = findingsOf(record).map((f, index) => ({
    id: text(f.id) || `F${index + 1}`,
    ...(text(f.key) ? { key: text(f.key) } : {}),
    status: normalizeReviewStatus(f.status ?? f.result),
    title: text(f.item) || text(f.rule),
    location: text(f.location) || text(f.room),
    detail: text(f.detail) || text(f.reason),
    clause: text(f.clause),
    clauseRef: clauseRefOf(f.clause_ref),
    requirement: text(f.requirement),
    level: text(f.level),
    target: targetOf(f.target),
    point: pointOf(f.xy),
    floor: typeof f.floor === 'number' && Number.isFinite(f.floor) ? f.floor : null
  }))
  const counts: Record<ReviewStatus, number> = { fail: 0, warn: 0, pass: 0, unverified: 0 }
  for (const item of items) counts[item.status] += 1
  const rules = rulesLabelOf(record)

  if (items.length > 0) {
    let summary = `共 ${items.length} 项：不满足 ${counts.fail}，需注意 ${counts.warn}，满足 ${counts.pass}`
    if (counts.unverified > 0) summary += `，未判定 ${counts.unverified}`
    return { judged: true, reason: '', summary, rules, counts, items }
  }

  // 综合审查（plan_audit.py）跑完但没发现问题时，findings 为空是「0 项问题」，不是「没有判定」。
  // 规范初查（plan_codecheck.py）的空 findings 仍按下面的「未做判定」处理，两者不能混。
  const isAuditResult = text(record.schema).startsWith('design-agent/plan-audit')
  if ((isAuditResult || record.judged === true) && record.covered !== false) {
    return { judged: true, reason: '', summary: '共 0 项：不满足 0，需注意 0，满足 0', rules, counts, items }
  }

  if (record.covered === false) {
    const rawType = text(record.building_type)
    const kind = BUILDING_TYPE_LABELS[rawType] ?? (rawType || '未识别')
    return {
      judged: false,
      reason: `这份图被识别为「${kind}」，而规则库「${text(record.rules)}」只适用于住宅户内。拿住宅限值去判别的建筑类型，报出来的「不满足」基本都是误报，所以这次没有做判定。没有判定不等于满足规范。`,
      summary: `未做判定：规则库不适用于${kind}，没有逐条核对`,
      rules,
      counts,
      items
    }
  }

  const coverage = record.room_coverage
  if (typeof coverage === 'number' && Number.isFinite(coverage) && coverage < 0.5) {
    const pct = Math.round(coverage * 100)
    return {
      judged: false,
      reason: `识别到的房间合计只占外包面积 ${pct}%，房间没识别全或墙体不完整，面积、门窗、采光都挂在错的房间上，所以这次没有做判定。先核对房间（有房间轮廓线时用 --room-layer 重提）再出结论。`,
      summary: `未做判定：识别到的房间只占外包面积 ${pct}%`,
      rules,
      counts,
      items
    }
  }

  return {
    judged: false,
    reason: '规范初查没有产出任何检查项（findings 为空），这不代表图纸满足规范。',
    summary: '没有可判定的检查项',
    rules,
    counts,
    items
  }
}
