// 审图工作台的数据层：扫描工作区结果文件、把四类结果统一成 ReviewSource、
// 整改标记写回。界面在 ReviewWorkbenchPanel.tsx，子组件在 ReviewWorkbenchParts.tsx。
import type { WorkspaceEntry } from '@shared/ipc'
import { readCodecheckVerdict, type ReviewItem } from '@shared/reviewStatus'
import {
  REVIEW_SOURCE_LABELS,
  basenameOf,
  buildImageReviewSidecar,
  migrateRectificationMarks,
  readHumanReviewItems,
  readImageReviewRecord,
  readRectificationMarks,
  reviewResultKindOf,
  versionLabelOf,
  writeRectificationMarks,
  type ImageReviewRecord,
  type RectificationMark,
  type ReviewResultKind
} from '@shared/reviewWorkbench'
import type { PlanDoc } from './planReviewModel'

export interface ReviewSource {
  path: string
  kind: ReviewResultKind
  label: string
  data: Record<string, unknown>
  items: ReviewItem[]
  judged: boolean
  summary: string
  reason: string
  rules: string
  marks: Record<string, RectificationMark>
  planPath: string | null
  buildingPath: string | null
  imagePath: string | null
}

export interface FloorDoc {
  level: number | null
  name: string
  plan: PlanDoc
}

export type WorkbenchView = 'issues' | 'compare'
export type StateFilter = 'all' | 'open' | 'fixed' | 'ignored'

export interface SelectedReviewRef {
  sourcePath: string
  key: string
  index: number
  floor: number | null
}

export const GROUPS: Array<{ key: ReviewResultKind; label: string }> = [
  { key: 'codecheck', label: '规范初查' },
  { key: 'audit', label: '综合审查' },
  { key: 'imagereview', label: 'AI 效果图审查' },
  { key: 'review', label: '人工审核' }
]

const KIND_ORDER: Record<ReviewResultKind, number> = {
  codecheck: 0,
  audit: 1,
  imagereview: 2,
  review: 3
}

const SKIP_DIRS = new Set([
  'node_modules',
  '.git',
  '.svn',
  '.hg',
  'out',
  'dist',
  'build',
  '.vite',
  '.cache',
  '__pycache__',
  '.idea',
  '.vscode'
])

export function normalizePathKey(path: string): string {
  return path.replace(/\\/g, '/').toLowerCase()
}

function compact(value: string): string {
  return value.replace(/\s+/g, ' ').trim().toLowerCase()
}

export function compareSources(a: ReviewSource, b: ReviewSource): number {
  const kind = KIND_ORDER[a.kind] - KIND_ORDER[b.kind]
  return kind !== 0 ? kind : a.path.localeCompare(b.path)
}

export function imageReviewSummary(record: ImageReviewRecord): string {
  if (!record.reviewed) return `未能自动审查${record.reason ? `：${record.reason}` : ''}`
  const score = record.score !== undefined ? `（${record.score} 分）` : ''
  if (record.pass) {
    return `审查通过${score}${record.issues.length > 0 ? `，${record.issues.length} 条轻微问题` : ''}`
  }
  return `审查未通过${score}，${record.issues.length} 条问题${record.promptFix ? '；已给出提示词修改建议' : ''}`
}

/** AI 效果图审查结果 → 统一 ReviewItem；问题文字作为标题，图片名作为位置 */
export function imageReviewItems(record: ImageReviewRecord): ReviewItem[] {
  const imageName = basenameOf(record.imagePath)
  const base = {
    clause: '',
    clauseRef: null,
    requirement: '',
    level: '',
    target: null,
    point: null,
    floor: null
  } as const
  if (!record.reviewed) {
    return [
      {
        id: 'IMG-1',
        key: 'image:unreviewed',
        status: 'unverified',
        title: '效果图未能自动审查',
        location: imageName,
        detail: record.reason ?? '',
        ...base
      }
    ]
  }
  if (record.issues.length === 0) {
    return [
      {
        id: 'IMG-1',
        key: record.pass ? 'image:pass' : 'image:fail-no-detail',
        status: record.pass ? 'pass' : 'fail',
        title: record.pass ? '效果图审查通过' : '效果图审查未通过（未给出具体问题）',
        location: imageName,
        detail: record.score !== undefined ? `评分 ${record.score}` : '',
        ...base
      }
    ]
  }
  const seen = new Map<string, number>()
  return record.issues.map((issue, index) => {
    const compactIssue = compact(issue)
    const occurrence = (seen.get(compactIssue) ?? 0) + 1
    seen.set(compactIssue, occurrence)
    return {
      id: `IMG-${index + 1}`,
      key: `image:${compactIssue}#${occurrence}`,
      status: record.pass ? 'warn' : 'fail',
      title: issue,
      location: imageName,
      detail: record.promptFix ? `修改提示词：${record.promptFix}` : '',
      ...base
    }
  })
}

async function readJsonFile(path: string): Promise<Record<string, unknown> | null> {
  try {
    const res = await window.designAgent.files.readPreview(path)
    if (res.kind !== 'text' || !res.content) return null
    const parsed: unknown = JSON.parse(res.content)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null
  } catch {
    return null
  }
}

interface ReviewScanResult {
  files: string[]
  /** 扫描到的文件 mtime（规范路径 → 毫秒），用来判断图片是否在审查后被覆盖 */
  mtimes: Record<string, number>
}

export async function collectReviewResultFiles(root: string): Promise<ReviewScanResult> {
  const files: string[] = []
  const mtimes: Record<string, number> = {}
  const queue: Array<{ dir: string; depth: number }> = [{ dir: root, depth: 0 }]
  const seen = new Set<string>()
  while (queue.length > 0 && files.length < 400) {
    const next = queue.shift()
    if (!next) break
    const key = normalizePathKey(next.dir)
    if (seen.has(key) || next.depth > 5) continue
    seen.add(key)
    let entries: WorkspaceEntry[]
    try {
      entries = await window.designAgent.files.listWorkspace(next.dir, root)
    } catch {
      continue
    }
    for (const entry of entries) {
      if (entry.isDirectory) {
        if (!SKIP_DIRS.has(entry.name.toLowerCase())) {
          queue.push({ dir: entry.path, depth: next.depth + 1 })
        }
        continue
      }
      mtimes[normalizePathKey(entry.path)] = entry.updatedAt
      if (reviewResultKindOf(entry.path)) files.push(entry.path)
    }
  }
  return { files: files.sort((a, b) => a.localeCompare(b)), mtimes }
}

export async function loadPlanDocs(source: ReviewSource): Promise<FloorDoc[]> {
  if (source.buildingPath) {
    const building = await readJsonFile(source.buildingPath)
    const floors = Array.isArray(building?.floors) ? building!.floors : []
    const docs: FloorDoc[] = []
    for (const raw of floors) {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue
      const record = raw as Record<string, unknown>
      const plan = record.plan
      if (!plan || typeof plan !== 'object' || Array.isArray(plan)) continue
      const doc = plan as unknown as PlanDoc
      if (!Array.isArray(doc.walls) || !Array.isArray(doc.rooms)) continue
      docs.push({
        level: typeof record.level === 'number' && Number.isFinite(record.level) ? record.level : null,
        name: typeof record.name === 'string' ? record.name : '',
        plan: doc
      })
    }
    if (docs.length > 0) return docs
  }
  if (source.planPath) {
    const plan = await readJsonFile(source.planPath)
    if (plan && Array.isArray(plan.walls) && Array.isArray(plan.rooms)) {
      return [{ level: null, name: '本层', plan: plan as unknown as PlanDoc }]
    }
  }
  return []
}

export async function loadReviewSource(path: string): Promise<ReviewSource | null> {
  const kind = reviewResultKindOf(path)
  if (!kind) return null
  const data = await readJsonFile(path)
  if (!data) return null
  const label = `${REVIEW_SOURCE_LABELS[kind]} · ${versionLabelOf(path)}`

  if (kind === 'imagereview') {
    const record = readImageReviewRecord(data)
    if (!record) return null
    const items = imageReviewItems(record)
    return {
      path,
      kind,
      label,
      data,
      items,
      judged: record.reviewed,
      summary: imageReviewSummary(record),
      reason: record.reason ?? '',
      rules: '',
      marks: migrateRectificationMarks(items, readRectificationMarks(data)),
      planPath: null,
      buildingPath: null,
      imagePath: record.imagePath
    }
  }

  if (kind === 'review') {
    const items = readHumanReviewItems(data)
    const planPath = typeof data.plan === 'string' && data.plan ? data.plan : null
    let marks = readRectificationMarks(data)
    if (planPath) {
      const plan = await readJsonFile(planPath)
      // 人工审核框只写 plan.json；它比准备文件新时以 plan.json 为准
      if (plan) marks = { ...marks, ...readRectificationMarks(plan) }
    }
    marks = migrateRectificationMarks(items, marks)
    return {
      path,
      kind,
      label,
      data,
      items,
      judged: Array.isArray(data.issues),
      summary: items.length > 0 ? `待核 ${items.length} 项` : '没有待核项',
      reason: typeof data.note === 'string' ? data.note : '',
      rules: '',
      marks,
      planPath,
      buildingPath: null,
      imagePath: typeof data.image === 'string' && data.image ? data.image : null
    }
  }

  const verdict = readCodecheckVerdict(data)
  const planPath =
    typeof data.plan === 'string' && data.plan
      ? data.plan
      : path.replace(/\.(codecheck|audit)\.json$/i, '.plan.json')
  return {
    path,
    kind,
    label,
    data,
    items: verdict.items,
    judged: verdict.judged,
    summary: verdict.summary,
    reason: verdict.reason,
    rules: verdict.rules,
    marks: migrateRectificationMarks(verdict.items, readRectificationMarks(data)),
    planPath,
    buildingPath: typeof data.building === 'string' && data.building ? data.building : null,
    imagePath: typeof data.image === 'string' && data.image ? data.image : null
  }
}

export async function writeSourceMarks(
  source: ReviewSource,
  marks: Record<string, RectificationMark>,
  rootDir?: string
): Promise<void> {
  if (source.kind === 'imagereview') {
    const record = readImageReviewRecord(source.data)
    if (!record) throw new Error('AI 审查结果不完整，无法保存处理状态')
    const sidecar = buildImageReviewSidecar(record, marks)
    const res = await window.designAgent.files.saveText(source.path, `${JSON.stringify(sidecar, null, 1)}\n`, rootDir)
    if (!res.ok) throw new Error(res.error ?? '写入失败')
    return
  }

  const data = await readJsonFile(source.path)
  if (!data) throw new Error('读不到结果文件')
  const next = writeRectificationMarks(data, marks)
  const res = await window.designAgent.files.saveText(source.path, `${JSON.stringify(next, null, 1)}\n`, rootDir)
  if (!res.ok) throw new Error(res.error ?? '写入失败')

  // 人工审核的 key 原本就存在 plan.json 的 review.issues；镜像一份，重新打开审核框还能对上。
  // 审核框读的是 plan.json，同步失败时不能只写一半还报成功。
  if (source.kind === 'review' && source.planPath) {
    const plan = await readJsonFile(source.planPath)
    if (!plan) {
      throw new Error('审核结果已写入，但读不到 plan.json，未能同步整改状态')
    }
    const planNext = writeRectificationMarks(plan, marks)
    const planRes = await window.designAgent.files.saveText(
      source.planPath,
      `${JSON.stringify(planNext, null, 1)}\n`,
      rootDir
    )
    if (!planRes.ok) {
      throw new Error(`审核结果已写入，但 plan.json 同步失败：${planRes.error ?? '写入失败'}`)
    }
  }
}

/**
 * 审图工作台：把规范初查、综合审查、AI 效果图审查、人工审核四类结果按统一状态汇总，
 * 在平面上定位条目、逐条记录整改状态（写回结果 JSON 的 review.issues），并对比两版图纸的问题增减。
 */
