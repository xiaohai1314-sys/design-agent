import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import clsx from 'clsx'
import {
  AlertTriangle,
  CheckCircle2,
  ClipboardCheck,
  Download,
  FileSearch,
  GitCompare,
  Image as ImageIcon,
  ListChecks,
  RefreshCw,
  XCircle
} from 'lucide-react'
import type { WorkspaceEntry } from '@shared/ipc'
import { REVIEW_STATUS_LABELS, REVIEW_STATUS_ORDER, readCodecheckVerdict, type ReviewItem, type ReviewStatus } from '@shared/reviewStatus'
import {
  RECTIFICATION_LABELS,
  REVIEW_SOURCE_LABELS,
  buildImageReviewSidecar,
  buildRectificationCsv,
  countReviewStatuses,
  diffReviewProblems,
  drawingBaseOf,
  imageReviewSidecarPath,
  imageReviewToJson,
  isActionableStatus,
  isImageReviewStale,
  isProblemStatus,
  migrateRectificationMarks,
  readHumanReviewItems,
  readImageReviewRecord,
  readRectificationMarks,
  rectificationStateOf,
  reviewItemAt,
  reviewItemKey,
  reviewResultKindOf,
  versionLabelOf,
  writeRectificationMarks,
  type ImageReviewRecord,
  type RectificationMark,
  type RectificationRow,
  type RectificationState,
  type ReviewDiff,
  type ReviewResultKind
} from '@shared/reviewWorkbench'
import { useWorkspaceStore } from '../store/useWorkspaceStore'
import { RegulationReaderModal } from './RegulationReaderModal'
import { ReviewPlanMap } from './ReviewPlanMap'
import type { PlanDoc } from './planReviewModel'

interface ReviewWorkbenchPanelProps {
  rootDir?: string
  activeTaskId?: string | null
  onOpenPreview: (path: string, title: string) => void
}

interface ReviewSource {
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

interface FloorDoc {
  level: number | null
  name: string
  plan: PlanDoc
}

type WorkbenchView = 'issues' | 'compare'
type StateFilter = 'all' | 'open' | 'fixed' | 'ignored'

const GROUPS: Array<{ key: ReviewResultKind; label: string }> = [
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

const STATUS_BADGE: Record<ReviewStatus, string> = {
  fail: 'bg-rose-100 text-rose-700',
  warn: 'bg-amber-100 text-amber-700',
  pass: 'bg-emerald-100 text-emerald-700',
  unverified: 'bg-slate-200 text-slate-700'
}

const STATUS_DOT: Record<ReviewStatus, string> = {
  fail: 'bg-rose-500',
  warn: 'bg-amber-500',
  pass: 'bg-emerald-500',
  unverified: 'bg-slate-400'
}

const STATE_BADGE: Record<RectificationState, string> = {
  open: 'bg-slate-100 text-slate-600',
  fixed: 'bg-emerald-100 text-emerald-700',
  ignored: 'bg-amber-100 text-amber-700'
}

function normalizePathKey(path: string): string {
  return path.replace(/\\/g, '/').toLowerCase()
}

function basenameOf(path: string): string {
  const normalized = path.replace(/\\/g, '/')
  const index = normalized.lastIndexOf('/')
  return index >= 0 ? normalized.slice(index + 1) : normalized
}

function compact(value: string): string {
  return value.replace(/\s+/g, ' ').trim().toLowerCase()
}

function compareSources(a: ReviewSource, b: ReviewSource): number {
  const kind = KIND_ORDER[a.kind] - KIND_ORDER[b.kind]
  return kind !== 0 ? kind : a.path.localeCompare(b.path)
}

function StatusBadge({ status }: { status: ReviewStatus }): React.JSX.Element {
  return (
    <span className={clsx('px-1.5 py-0.5 rounded text-[10px] font-semibold whitespace-nowrap', STATUS_BADGE[status])}>
      {REVIEW_STATUS_LABELS[status]}
    </span>
  )
}

function StateBadge({ state }: { state: RectificationState }): React.JSX.Element {
  return (
    <span className={clsx('px-1.5 py-0.5 rounded text-[10px] font-semibold whitespace-nowrap', STATE_BADGE[state])}>
      {RECTIFICATION_LABELS[state]}
    </span>
  )
}

function imageReviewSummary(record: ImageReviewRecord): string {
  if (!record.reviewed) return `未能自动审查${record.reason ? `：${record.reason}` : ''}`
  const score = record.score !== undefined ? `（${record.score} 分）` : ''
  if (record.pass) {
    return `审查通过${score}${record.issues.length > 0 ? `，${record.issues.length} 条轻微问题` : ''}`
  }
  return `审查未通过${score}，${record.issues.length} 条问题${record.promptFix ? '；已给出提示词修改建议' : ''}`
}

/** AI 效果图审查结果 → 统一 ReviewItem；问题文字作为标题，图片名作为位置 */
function imageReviewItems(record: ImageReviewRecord): ReviewItem[] {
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

async function collectReviewResultFiles(root: string): Promise<ReviewScanResult> {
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

async function loadPlanDocs(source: ReviewSource): Promise<FloorDoc[]> {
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

async function loadReviewSource(path: string): Promise<ReviewSource | null> {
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

async function writeSourceMarks(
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
export function ReviewWorkbenchPanel({
  rootDir,
  activeTaskId,
  onOpenPreview
}: ReviewWorkbenchPanelProps): React.JSX.Element {
  const [sources, setSources] = useState<ReviewSource[]>([])
  const [scan, setScan] = useState<{ loading: boolean; error: string | null; files: number; skipped: number }>({
    loading: true,
    error: null,
    files: 0,
    skipped: 0
  })
  const [reloadTick, setReloadTick] = useState(0)
  // 重扫时保留已有列表，只有首次加载（还没有结果）才用“扫描中”占位，避免界面闪一下
  const scanningInitial = scan.loading && sources.length === 0
  const showResults = !scanningInitial && (!scan.error || sources.length > 0)
  const [fileMtimes, setFileMtimes] = useState<Record<string, number>>({})
  const [marksBySource, setMarksBySource] = useState<Record<string, Record<string, RectificationMark>>>({})
  const [view, setView] = useState<WorkbenchView>('issues')
  const [stateFilter, setStateFilter] = useState<StateFilter>('all')
  const [groupFilter, setGroupFilter] = useState<ReviewResultKind | 'all'>('all')
  const [selectedRef, setSelectedRef] = useState<{
    sourcePath: string
    key: string
    index: number
    floor: number | null
  } | null>(null)
  const [floors, setFloors] = useState<FloorDoc[]>([])
  const [activeFloor, setActiveFloor] = useState<number | null>(null)
  const [planError, setPlanError] = useState<string | null>(null)
  const [imageDataUrl, setImageDataUrl] = useState<string | null>(null)
  const [showPass, setShowPass] = useState(false)
  const [cite, setCite] = useState<string | null>(null)
  const [ignoreReason, setIgnoreReason] = useState('')
  const [ignoringKey, setIgnoringKey] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [toast, setToast] = useState<string | null>(null)
  const [compareBeforePath, setCompareBeforePath] = useState('')
  const [compareAfterPath, setCompareAfterPath] = useState('')
  const floorHintRef = useRef<number | null>(null)
  const detailRef = useRef<HTMLDivElement | null>(null)
  const lastScanRootRef = useRef<string | undefined>(undefined)

  const turns = useWorkspaceStore((state) =>
    activeTaskId ? state.slices[activeTaskId]?.turns : undefined
  )

  // 同名图片重写完成后，出图工具会把 generate_image 结果写入当前任务的 toolData。
  // 用稳定签名监听新增出图记录，触发工作区重扫以更新图片 mtime 和 sidecar 状态。
  const imageWriteSignature = useMemo(() => {
    if (!turns) return ''
    const writes: Array<[string, string, string[]]> = []
    for (const turn of turns) {
      if (turn.role !== 'assistant') continue
      for (const call of turn.toolCalls) {
        const data = call.toolData
        if (!data || typeof data !== 'object' || (data as { kind?: string }).kind !== 'generate_image') continue
        const record = data as { imagePath?: unknown; imagePaths?: unknown }
        const paths = Array.isArray(record.imagePaths)
          ? record.imagePaths.filter((path): path is string => typeof path === 'string' && path.length > 0)
          : typeof record.imagePath === 'string' && record.imagePath
            ? [record.imagePath]
            : []
        if (paths.length > 0) writes.push([turn.id, call.id, paths])
      }
    }
    return JSON.stringify(writes)
  }, [turns])
  const previousImageWriteRef = useRef<{ taskId: string | null | undefined; signature: string } | null>(null)

  useEffect(() => {
    const previous = previousImageWriteRef.current
    previousImageWriteRef.current = { taskId: activeTaskId, signature: imageWriteSignature }
    if (previous && previous.taskId === activeTaskId && previous.signature !== imageWriteSignature) {
      setReloadTick((tick) => tick + 1)
    }
  }, [activeTaskId, imageWriteSignature])

  const liveToolData = useMemo(() => {
    const found: Array<{ data: unknown; reviewedAt: number }> = []
    if (!turns) return found
    for (const turn of turns) {
      if (turn.role !== 'assistant') continue
      for (const call of turn.toolCalls) {
        const data = call.toolData
        if (data && typeof data === 'object' && (data as { kind?: string }).kind === 'image_review') {
          // 图片审查记录没有单独时间戳；用所属轮次的结束时间判断图片是否在审查后被覆盖。
          // 还在流式输出的轮次尚未结束，不能用开始时间误判成过期。
          const reviewedAt =
            turn.finishedAt ?? (turn.status === 'streaming' ? Number.MAX_SAFE_INTEGER : turn.createdAt)
          found.push({ data, reviewedAt })
        }
      }
    }
    return found
  }, [turns])

  const liveReviews = useMemo(() => {
    const byImage = new Map<string, { record: ImageReviewRecord; reviewedAt: number }>()
    for (const { data, reviewedAt } of liveToolData) {
      const record = readImageReviewRecord(data)
      if (record) byImage.set(normalizePathKey(record.imagePath), { record, reviewedAt })
    }
    return [...byImage.values()]
  }, [liveToolData])

  useEffect(() => {
    let alive = true
    const run = async (): Promise<void> => {
      if (!rootDir) {
        lastScanRootRef.current = undefined
        setSources([])
        setMarksBySource({})
        setFileMtimes({})
        setScan({ loading: false, error: null, files: 0, skipped: 0 })
        return
      }
      // 只有工作区变了才清空旧结果；同一工作区重扫时保留列表，避免界面先空一下再回填
      if (lastScanRootRef.current !== rootDir) {
        lastScanRootRef.current = rootDir
        setSources([])
        setMarksBySource({})
        setFileMtimes({})
      }
      setScan((prev) => ({ ...prev, loading: true, error: null }))
      try {
        const { files, mtimes } = await collectReviewResultFiles(rootDir)
        const loaded: ReviewSource[] = []
        let skipped = 0
        for (const file of files) {
          const source = await loadReviewSource(file)
          if (!source) {
            skipped += 1
            continue
          }
          // 同名图片被覆盖后，旧 sidecar 不能继续挂在新图上
          if (source.kind === 'imagereview') {
            const record = readImageReviewRecord(source.data)
            if (record) {
              const current = mtimes[normalizePathKey(record.imagePath)]
              const sidecarMtime = mtimes[normalizePathKey(file)] ?? 0
              if (isImageReviewStale(record, current, sidecarMtime)) {
                skipped += 1
                continue
              }
            }
          }
          loaded.push(source)
        }
        if (!alive) return
        loaded.sort(compareSources)
        // 结果、mtime 与整改记录一起换上新值，中间不出现“新 mtime + 旧结果”的半更新状态
        setFileMtimes(mtimes)
        setSources(loaded)
        setMarksBySource(Object.fromEntries(loaded.map((source) => [source.path, source.marks])))
        setScan({ loading: false, error: null, files: files.length, skipped })
      } catch (err) {
        if (!alive) return
        // 刷新失败时保留上一次的结果列表，只提示错误
        setScan((prev) => ({
          ...prev,
          loading: false,
          error: err instanceof Error ? err.message : String(err)
        }))
      }
    }
    void run()
    return () => {
      alive = false
    }
  }, [rootDir, reloadTick])

  const mergedSources = useMemo(() => {
    const list = sources.map((source) => ({ ...source }))
    const byImage = new Map<string, number>()
    list.forEach((source, index) => {
      if (source.kind === 'imagereview' && source.imagePath) byImage.set(normalizePathKey(source.imagePath), index)
    })
    for (const { record, reviewedAt } of liveReviews) {
      const key = normalizePathKey(record.imagePath)
      // 图片在审查后被覆盖时，历史 toolData 里的结论已经过期，不能再挂在新图旁边
      if (isImageReviewStale(record, fileMtimes[key], reviewedAt)) continue
      const index = byImage.get(key)
      if (index !== undefined) {
        const existing = list[index]
        list[index] = {
          ...existing,
          data: { ...existing.data, ...imageReviewToJson(record) },
          items: imageReviewItems(record),
          judged: record.reviewed,
          summary: imageReviewSummary(record),
          reason: record.reason ?? ''
        }
      } else {
        const path = imageReviewSidecarPath(record.imagePath)
        list.push({
          path,
          kind: 'imagereview',
          label: `${REVIEW_SOURCE_LABELS.imagereview} · ${basenameOf(record.imagePath)}`,
          data: imageReviewToJson(record),
          items: imageReviewItems(record),
          judged: record.reviewed,
          summary: imageReviewSummary(record),
          reason: record.reason ?? '',
          rules: '',
          marks: {},
          planPath: null,
          buildingPath: null,
          imagePath: record.imagePath
        })
        byImage.set(key, list.length - 1)
      }
    }
    return list.sort(compareSources)
  }, [sources, liveReviews, fileMtimes])

  const selectedSource = useMemo(() => {
    if (!selectedRef) return null
    return mergedSources.find((source) => source.path === selectedRef.sourcePath) ?? null
  }, [mergedSources, selectedRef])

  const selectedItem = useMemo(() => {
    if (!selectedSource || !selectedRef) return null
    // 同一构件编号可能在多层重复；按点击时的下标 + key + 楼层取，避免选到另一层
    return reviewItemAt(selectedSource.items, selectedRef)
  }, [selectedSource, selectedRef])

  useEffect(() => {
    let alive = true
    setFloors([])
    setActiveFloor(null)
    setPlanError(null)
    if (!selectedSource || selectedSource.kind === 'imagereview') return () => { alive = false }
    const load = async (): Promise<void> => {
      const docs = await loadPlanDocs(selectedSource)
      if (!alive) return
      setFloors(docs)
      if (docs.length === 0) {
        setPlanError('没有找到对应的 plan.json / building.json，无法在平面上定位；可打开结果面板查看标注图。')
        return
      }
      const hint = floorHintRef.current
      const preferred = hint !== null && docs.some((doc) => doc.level === hint) ? hint : docs[0]?.level ?? null
      setActiveFloor(preferred)
    }
    void load()
    return () => {
      alive = false
    }
  }, [selectedSource?.path, selectedSource?.planPath, selectedSource?.buildingPath])

  useEffect(() => {
    let alive = true
    setImageDataUrl(null)
    const path = selectedSource?.imagePath
    if (!path) return () => { alive = false }
    window.designAgent.files
      .readPreview(path)
      .then((res) => {
        if (alive && res.kind === 'image' && res.content) setImageDataUrl(res.content)
      })
      .catch(() => {
        /* 标注图 / 效果图读不到就不显示 */
      })
    return () => {
      alive = false
    }
  }, [selectedSource?.path, selectedSource?.imagePath])

  useEffect(() => {
    if (!toast) return
    const timer = setTimeout(() => setToast(null), 2800)
    return () => clearTimeout(timer)
  }, [toast])

  useEffect(() => {
    if (!selectedRef) return
    detailRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  }, [selectedRef])

  const marksFor = useCallback(
    (source: ReviewSource): Record<string, RectificationMark> =>
      marksBySource[source.path] ?? source.marks,
    [marksBySource]
  )

  // 列表里只展示当前筛选状态下的条目；满足项默认收起，避免把清单撑长
  const visibleItemsOf = (source: ReviewSource): ReviewItem[] => {
    const marks = marksFor(source)
    return source.items.filter((item) => {
      if (item.status === 'pass') return showPass && stateFilter === 'all'
      const state = rectificationStateOf(item, marks)
      return stateFilter === 'all' || state === stateFilter
    })
  }

  const selectItem = (source: ReviewSource, item: ReviewItem): void => {
    const index = source.items.indexOf(item)
    setSelectedRef({
      sourcePath: source.path,
      key: reviewItemKey(item),
      index: index >= 0 ? index : 0,
      floor: item.floor
    })
    floorHintRef.current = item.floor
    if (item.floor !== null) setActiveFloor(item.floor)
  }

  const persistMark = async (
    source: ReviewSource,
    item: ReviewItem,
    status: 'fixed' | 'ignored' | null,
    reason?: string
  ): Promise<void> => {
    const key = reviewItemKey(item)
    const next = { ...marksFor(source) }
    if (status === null) delete next[key]
    else {
      const trimmed = (reason ?? '').trim()
      next[key] = { key, status, ...(trimmed ? { reason: trimmed } : {}), at: Date.now() }
    }
    setSaving(true)
    try {
      await writeSourceMarks(source, next, rootDir)
      setMarksBySource((prev) => ({ ...prev, [source.path]: next }))
      setIgnoringKey(null)
      setIgnoreReason('')
      setToast(status === null ? '已恢复为待处理' : status === 'fixed' ? '已标记为已处理' : '已标记为忽略')
    } catch (err) {
      setToast(`保存失败：${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setSaving(false)
    }
  }

  const rectificationRows = useMemo(() => {
    const rows: RectificationRow[] = []
    for (const source of mergedSources) {
      const marks = marksBySource[source.path] ?? source.marks
      for (const item of source.items) {
        if (!isActionableStatus(item.status)) continue
        const mark = marks[reviewItemKey(item)]
        rows.push({
          sourceLabel: source.label,
          sourcePath: source.path,
          item,
          state: mark?.status ?? 'open',
          ...(mark?.reason ? { reason: mark.reason } : {})
        })
      }
    }
    return rows.sort((a, b) => {
      const status = REVIEW_STATUS_ORDER.indexOf(a.item.status) - REVIEW_STATUS_ORDER.indexOf(b.item.status)
      if (status !== 0) return status
      return a.item.title.localeCompare(b.item.title)
    })
  }, [mergedSources, marksBySource])

  const compareCandidates = useMemo(
    () => mergedSources.filter((source) => source.kind !== 'imagereview'),
    [mergedSources]
  )

  // 版本对比只在同一类结果之间做：拿规范初查和综合审查互相减，口径不同，数字没有意义
  const compareKindGroups = useMemo(() => {
    const groups = new Map<ReviewResultKind, ReviewSource[]>()
    for (const source of compareCandidates) {
      const group = groups.get(source.kind)
      if (group) group.push(source)
      else groups.set(source.kind, [source])
    }
    return [...groups.values()].filter((group) => group.length >= 2)
  }, [compareCandidates])

  const comparableCandidates = useMemo(() => compareKindGroups.flat(), [compareKindGroups])

  useEffect(() => {
    const valid = (path: string): ReviewSource | null =>
      comparableCandidates.find((source) => source.path === path) ?? null
    const before = valid(compareBeforePath)
    const after = valid(compareAfterPath)
    if (comparableCandidates.length < 2) {
      setCompareBeforePath('')
      setCompareAfterPath('')
      return
    }
    if (before && after && before.path !== after.path && before.kind === after.kind) return
    const groups = new Map<string, ReviewSource[]>()
    for (const source of comparableCandidates) {
      const base = drawingBaseOf(source.path)
      const group = groups.get(base)
      if (group) group.push(source)
      else groups.set(base, [source])
    }
    const pair =
      [...groups.values()]
        .filter((group) => group.length >= 2)
        .sort((a, b) => b.length - a.length)[0] ??
      compareKindGroups[0] ??
      comparableCandidates
    const sorted = [...pair].sort((a, b) => a.path.localeCompare(b.path))
    const afterSource = sorted[sorted.length - 1]
    const beforeSource = sorted[sorted.length - 2] ?? sorted[0]
    setCompareBeforePath(beforeSource.path)
    setCompareAfterPath(afterSource.path)
  }, [comparableCandidates, compareKindGroups, compareBeforePath, compareAfterPath])

  const beforeSource = comparableCandidates.find((source) => source.path === compareBeforePath) ?? null
  const afterOptions = comparableCandidates.filter(
    (source) => source.path !== compareBeforePath && (!beforeSource || source.kind === beforeSource.kind)
  )
  const afterSource = afterOptions.find((source) => source.path === compareAfterPath) ?? afterOptions[0] ?? null
  const diff: ReviewDiff | null = useMemo(() => {
    if (!beforeSource || !afterSource || beforeSource.path === afterSource.path) return null
    return diffReviewProblems(beforeSource.items, afterSource.items, {
      beforeJudged: beforeSource.judged,
      afterJudged: afterSource.judged
    })
  }, [beforeSource, afterSource])

  const exportCsv = async (): Promise<void> => {
    if (!rootDir) {
      setToast('先打开一个带工作区的任务再导出')
      return
    }
    if (rectificationRows.length === 0) {
      setToast('没有需要整改的条目')
      return
    }
    const stamp = new Date().toISOString().replace(/\D/g, '').slice(0, 14)
    const path = `${rootDir.replace(/[\\/]+$/, '')}/审图整改记录-${stamp}.csv`
    const res = await window.designAgent.files.saveText(path, buildRectificationCsv(rectificationRows), rootDir)
    if (res.ok) {
      setToast(`已导出 ${path}`)
      void window.designAgent.shell.showItemInFolder(path)
    } else {
      setToast(`导出失败：${res.error ?? '未知错误'}`)
    }
  }

  const selectedPlan = floors.find((floor) => floor.level === activeFloor)?.plan ?? floors[0]?.plan ?? null
  const markers = useMemo(() => {
    if (!selectedSource) return []
    const problemOrder = selectedSource.items.filter((item) => isProblemStatus(item.status))
    const numbers = new Map(problemOrder.map((item, index) => [reviewItemKey(item), index + 1]))
    return selectedSource.items
      .filter((item) => item.point && (item.floor === null || item.floor === activeFloor))
      .map((item) => ({ item, number: numbers.get(reviewItemKey(item)) }))
  }, [selectedSource, activeFloor])

  const renderRectifyControls = (source: ReviewSource, item: ReviewItem): React.JSX.Element => {
    const key = reviewItemKey(item)
    const state = rectificationStateOf(item, marksFor(source))
    const mark = marksFor(source)[key]
    const ignoring = ignoringKey === `${source.path}::${key}`
    return (
      <div className="space-y-1.5">
        <div className="flex items-center gap-1.5 flex-wrap">
          <StateBadge state={state} />
          <button
            type="button"
            disabled={saving}
            onClick={() => void persistMark(source, item, 'fixed')}
            className="px-2 py-0.5 rounded border border-line text-[11px] text-emerald-700 hover:bg-emerald-50 disabled:opacity-40 cursor-pointer"
          >
            标记已处理
          </button>
          <button
            type="button"
            disabled={saving}
            onClick={() => {
              setIgnoringKey(ignoring ? null : `${source.path}::${key}`)
              setIgnoreReason(mark?.reason ?? '')
            }}
            className="px-2 py-0.5 rounded border border-line text-[11px] text-amber-700 hover:bg-amber-50 disabled:opacity-40 cursor-pointer"
          >
            忽略…
          </button>
          {state !== 'open' && (
            <button
              type="button"
              disabled={saving}
              onClick={() => void persistMark(source, item, null)}
              className="px-2 py-0.5 rounded border border-line text-[11px] text-muted-ink hover:bg-surface-hover disabled:opacity-40 cursor-pointer"
            >
              恢复待处理
            </button>
          )}
        </div>
        {ignoring && (
          <div className="flex items-center gap-1">
            <input
              value={ignoreReason}
              onChange={(event) => setIgnoreReason(event.target.value)}
              placeholder="忽略原因（可留空）"
              className="flex-1 min-w-0 rounded border border-line bg-surface px-1.5 py-0.5 text-[11px] outline-none focus:border-brand"
            />
            <button
              type="button"
              disabled={saving}
              onClick={() => void persistMark(source, item, 'ignored', ignoreReason)}
              className="px-2 py-0.5 rounded bg-shade-strong text-white text-[11px] disabled:opacity-40 cursor-pointer"
            >
              确定
            </button>
            <button
              type="button"
              onClick={() => {
                setIgnoringKey(null)
                setIgnoreReason('')
              }}
              className="px-2 py-0.5 rounded border border-line text-[11px] cursor-pointer"
            >
              取消
            </button>
          </div>
        )}
        {mark?.reason && <div className="text-[11px] text-subtle-ink">原因：{mark.reason}</div>}
      </div>
    )
  }

  return (
    <div className="p-3 space-y-2.5 text-xs">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="text-sm font-semibold text-ink flex items-center gap-1.5">
            <ClipboardCheck className="w-4 h-4 text-brand" />
            审图工作台
          </div>
          <div className="text-[11px] text-subtle-ink truncate" title={rootDir}>
            {rootDir ? `工作区：${rootDir}` : '当前任务没有工作区'}
            {showResults ? ` · ${scan.files} 份结果` : ''}
            {showResults && scan.skipped > 0 ? ` · ${scan.skipped} 份已跳过` : ''}
          </div>
        </div>
        <button
          type="button"
          onClick={() => setReloadTick((tick) => tick + 1)}
          disabled={scan.loading}
          title="重新扫描工作区里的审图结果"
          className="p-1.5 rounded-lg text-muted-ink hover:bg-surface-hover disabled:opacity-40 cursor-pointer shrink-0"
        >
          <RefreshCw className={clsx('w-3.5 h-3.5', scan.loading && 'animate-spin')} />
        </button>
      </div>

      <div className="flex flex-wrap items-center gap-1">
        {GROUPS.map((group) => {
          const groupSources = mergedSources.filter((source) => source.kind === group.key)
          const items = groupSources.flatMap((source) => source.items)
          const counts = countReviewStatuses(items)
          const problems = counts.fail + counts.warn
          const pending = groupSources.reduce((sum, source) => {
            const marks = marksFor(source)
            return (
              sum +
              source.items.filter(
                (item) => isActionableStatus(item.status) && rectificationStateOf(item, marks) === 'open'
              ).length
            )
          }, 0)
          const active = groupFilter === group.key
          return (
            <button
              key={group.key}
              type="button"
              onClick={() => setGroupFilter(active ? 'all' : group.key)}
              title={`${group.label}：${groupSources.length} 份结果，${problems} 项问题，待处理 ${pending}`}
              className={clsx(
                'inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] transition-colors cursor-pointer',
                active ? 'border-brand bg-brand-soft text-brand' : 'border-line text-secondary-ink hover:bg-surface-hover'
              )}
            >
              <span className="font-medium">{group.label}</span>
              {groupSources.length === 0 ? (
                <span className="text-subtle-ink">无</span>
              ) : (
                <>
                  <span className={problems > 0 ? 'text-rose-600' : 'text-subtle-ink'}>问题 {problems}</span>
                  {counts.unverified > 0 && <span className="text-slate-500">未判定 {counts.unverified}</span>}
                  {pending > 0 && <span className="text-amber-700">待处理 {pending}</span>}
                </>
              )}
            </button>
          )
        })}
        {groupFilter !== 'all' && (
          <button
            type="button"
            onClick={() => setGroupFilter('all')}
            className="text-[11px] text-brand underline cursor-pointer"
          >
            全部
          </button>
        )}
      </div>

      <div className="flex items-center gap-1 flex-wrap">
        {(
          [
            ['issues', '问题清单', ListChecks],
            ['compare', '版本对比', GitCompare]
          ] as const
        ).map(([key, label, Icon]) => (
          <button
            key={key}
            type="button"
            onClick={() => setView(key)}
            className={clsx(
              'inline-flex items-center gap-1 px-2 py-1 rounded-lg font-medium cursor-pointer',
              view === key ? 'bg-shade-strong text-white' : 'bg-surface-hover text-secondary-ink hover:bg-line'
            )}
          >
            <Icon className="w-3.5 h-3.5" />
            {label}
          </button>
        ))}
        {view === 'issues' && (
          <div className="ml-auto flex items-center gap-1">
            <select
              value={stateFilter}
              onChange={(event) => setStateFilter(event.target.value as StateFilter)}
              className="rounded border border-line bg-surface px-1 py-1 text-[11px] outline-none focus:border-brand"
            >
              <option value="all">全部状态</option>
              <option value="open">待处理</option>
              <option value="fixed">已处理</option>
              <option value="ignored">已忽略</option>
            </select>
            <button
              type="button"
              onClick={() => void exportCsv()}
              disabled={!rootDir || rectificationRows.length === 0}
              title={`导出 ${rectificationRows.length} 条整改记录`}
              className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-line text-[11px] font-medium text-secondary-ink hover:bg-surface-hover disabled:opacity-40 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              导出
            </button>
          </div>
        )}
      </div>

      {scanningInitial && <div className="py-6 text-center text-subtle-ink">正在扫描工作区里的审图结果…</div>}
      {scan.error && (
        <div className="rounded-lg border border-rose-200 bg-rose-50/60 px-2.5 py-2 text-rose-700">
          扫描失败：{scan.error}
        </div>
      )}

      {showResults && view === 'issues' && (
        <div className="space-y-2">
          {selectedSource && selectedItem ? (
            <div ref={detailRef} className="rounded-xl border border-line bg-surface p-2.5 space-y-2">
              <div className="flex items-start justify-between gap-1.5">
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <StatusBadge status={selectedItem.status} />
                    <span className="font-semibold text-ink">{selectedItem.title}</span>
                    {selectedItem.location && <span className="text-subtle-ink">{selectedItem.location}</span>}
                    {selectedItem.floor !== null && (
                      <span className="text-[10px] text-subtle-ink">第 {selectedItem.floor} 层</span>
                    )}
                  </div>
                  <div className="text-[10px] text-subtle-ink truncate">{selectedSource.label}</div>
                </div>
                <button
                  type="button"
                  onClick={() => setSelectedRef(null)}
                  className="text-[10px] text-subtle-ink hover:text-ink cursor-pointer shrink-0"
                >
                  收起
                </button>
              </div>

              {selectedSource.kind === 'imagereview' ? (
                imageDataUrl ? (
                  <div className="rounded-lg border border-line bg-white overflow-hidden">
                    <img src={imageDataUrl} alt={basenameOf(selectedSource.imagePath ?? '')} className="w-full max-h-48 object-contain" />
                  </div>
                ) : (
                  <div className="rounded-lg border border-line bg-surface-muted px-2.5 py-3 text-center text-subtle-ink">
                    效果图读不到，可打开原图查看。
                  </div>
                )
              ) : selectedPlan ? (
                <>
                  {floors.length > 1 && (
                    <div className="flex items-center gap-1 flex-wrap">
                      <span className="text-subtle-ink">楼层</span>
                      {floors.map((floor) => (
                        <button
                          key={String(floor.level ?? floor.name)}
                          type="button"
                          onClick={() => {
                            setActiveFloor(floor.level)
                            floorHintRef.current = floor.level
                          }}
                          className={clsx(
                            'px-1.5 py-0.5 rounded border cursor-pointer',
                            floor.level === activeFloor
                              ? 'border-brand bg-brand-soft text-brand font-semibold'
                              : 'border-line text-muted-ink hover:bg-surface-hover'
                          )}
                        >
                          {floor.name || (floor.level === null ? '本层' : `第 ${floor.level} 层`)}
                        </button>
                      ))}
                    </div>
                  )}
                  <ReviewPlanMap
                    key={`${String(activeFloor)}-${selectedSource.path}`}
                    plan={selectedPlan}
                    markers={markers}
                    selectedItem={selectedItem}
                    focusPoint={
                      selectedItem.floor === null || selectedItem.floor === activeFloor
                        ? selectedItem.point
                        : null
                    }
                    onSelect={(item) => selectItem(selectedSource, item)}
                    className="h-48"
                  />
                </>
              ) : (
                <div className="rounded-lg border border-line bg-surface-muted px-2.5 py-2.5 space-y-1.5">
                  <div className="text-muted-ink">{planError ?? '没有可定位的平面数据。'}</div>
                  <button
                    type="button"
                    onClick={() => onOpenPreview(selectedSource.path, basenameOf(selectedSource.path))}
                    className="inline-flex items-center gap-1 text-brand underline cursor-pointer"
                  >
                    <FileSearch className="w-3 h-3" />
                    打开结果面板
                  </button>
                  {imageDataUrl && (
                    <img src={imageDataUrl} alt="审图标注图" className="w-full max-h-40 object-contain rounded border border-line bg-white" />
                  )}
                </div>
              )}

              {selectedItem.detail && <div className="text-muted-ink leading-relaxed">{selectedItem.detail}</div>}
              {selectedItem.clause && (
                <div className="flex items-center gap-1.5 text-subtle-ink">
                  <span className="truncate" title={selectedItem.requirement || selectedItem.clause}>
                    {selectedItem.clauseRef
                      ? `${selectedItem.clauseRef.standard} 第 ${selectedItem.clauseRef.article} 条`
                      : selectedItem.clause}
                  </span>
                  <button type="button" onClick={() => setCite(selectedItem.clause)} className="text-brand underline shrink-0 cursor-pointer">
                    规范原文
                  </button>
                </div>
              )}
              {selectedSource.kind === 'imagereview' && selectedSource.imagePath && (
                <button
                  type="button"
                  onClick={() => onOpenPreview(selectedSource.imagePath!, basenameOf(selectedSource.imagePath!))}
                  className="inline-flex items-center gap-1 text-brand underline cursor-pointer"
                >
                  <ImageIcon className="w-3 h-3" />
                  打开效果图
                </button>
              )}
              {renderRectifyControls(selectedSource, selectedItem)}
            </div>
          ) : (
            <div className="rounded-lg border border-dashed border-line px-2.5 py-2.5 text-subtle-ink">
              点任一条目，在这里定位到图面并记录整改状态。
            </div>
          )}

          {GROUPS.filter((group) => groupFilter === 'all' || groupFilter === group.key).map((group) => {
            const groupSources = mergedSources.filter((source) => source.kind === group.key)
            const shownSources = groupSources.filter((source) => !source.judged || visibleItemsOf(source).length > 0)
            if (shownSources.length === 0 && groupFilter !== group.key) return null
            return (
              <section key={group.key} className="space-y-1">
                <div className="flex items-center gap-1.5 text-[11px] font-semibold text-secondary-ink">
                  <span>{group.label}</span>
                  <span className="text-subtle-ink font-normal">{shownSources.length} 份</span>
                </div>
                {shownSources.length === 0 && (
                  <div className="rounded-lg border border-line bg-surface-muted/40 px-2.5 py-2 text-subtle-ink">
                    {group.key === 'imagereview'
                      ? '当前任务还没有 AI 效果图审查结果（review_image 调用后出现在这里）。'
                      : `工作区里没有${group.label}结果文件。`}
                  </div>
                )}
                {shownSources.map((source) => {
                  const marks = marksFor(source)
                  const visible = visibleItemsOf(source)
                  const pending = source.items.filter(
                    (item) => isActionableStatus(item.status) && rectificationStateOf(item, marks) === 'open'
                  ).length
                  return (
                    <div key={source.path} className="rounded-lg border border-line bg-surface overflow-hidden">
                      <div
                        className="flex items-center justify-between gap-1 px-2.5 py-1.5 bg-surface-muted/50"
                        title={`${source.path}${source.summary ? `\n${source.summary}` : ''}${source.rules ? `\n${source.rules}` : ''}`}
                      >
                        <span className="font-medium text-ink truncate">{source.label}</span>
                        <span
                          className={clsx(
                            'text-[10px] shrink-0',
                            source.judged ? 'text-subtle-ink' : 'text-amber-700 font-semibold'
                          )}
                        >
                          {source.judged ? (pending > 0 ? `待处理 ${pending}` : '无待处理') : '未判定'}
                        </span>
                      </div>
                      {!source.judged && source.reason && (
                        <div className="px-2.5 py-1.5 text-[11px] text-amber-800 bg-amber-50/60 leading-relaxed">
                          {source.reason}
                        </div>
                      )}
                      {visible.map((item, itemIndex) => {
                        const state = rectificationStateOf(item, marks)
                        const active =
                          selectedRef?.sourcePath === source.path &&
                          selectedRef.key === reviewItemKey(item) &&
                          selectedRef.floor === item.floor
                        return (
                          <button
                            key={`${source.path}::${reviewItemKey(item)}::${itemIndex}`}
                            type="button"
                            onClick={() => selectItem(source, item)}
                            title={item.detail || item.title}
                            className={clsx(
                              'w-full text-left px-2.5 py-1.5 border-t border-line/50 transition-colors cursor-pointer',
                              active ? 'bg-brand-soft' : 'hover:bg-surface-hover'
                            )}
                          >
                            <div className="flex items-center gap-1.5 min-w-0">
                              <span className={clsx('w-1.5 h-1.5 rounded-full shrink-0', STATUS_DOT[item.status])} />
                              <span className="font-medium text-ink shrink-0 max-w-[45%] truncate">{item.title}</span>
                              {item.location && <span className="text-subtle-ink truncate">{item.location}</span>}
                              {item.floor !== null && (
                                <span className="text-[10px] text-subtle-ink shrink-0">第{item.floor}层</span>
                              )}
                              {isActionableStatus(item.status) && (
                                <span
                                  className={clsx(
                                    'ml-auto text-[10px] shrink-0',
                                    state === 'fixed'
                                      ? 'text-emerald-700'
                                      : state === 'ignored'
                                        ? 'text-amber-700'
                                        : 'text-subtle-ink'
                                  )}
                                >
                                  {RECTIFICATION_LABELS[state]}
                                </span>
                              )}
                            </div>
                          </button>
                        )
                      })}
                    </div>
                  )
                })}
              </section>
            )
          })}

          {stateFilter !== 'all' &&
            mergedSources.every((source) => source.judged && visibleItemsOf(source).length === 0) && (
              <div className="rounded-lg border border-line bg-surface-muted/40 px-2.5 py-2 text-subtle-ink">
                当前筛选下没有条目，切回「全部状态」查看。
              </div>
            )}

          {mergedSources.some((source) => source.items.some((item) => item.status === 'pass')) && (
            <button
              type="button"
              onClick={() => setShowPass((value) => !value)}
              className="w-full text-left text-[11px] text-subtle-ink hover:text-ink cursor-pointer"
            >
              {showPass ? '收起' : '展开'}满足项
            </button>
          )}
        </div>
      )}

      {showResults && view === 'compare' && (
        <div className="space-y-2">
          {comparableCandidates.length < 2 ? (
            <div className="rounded-lg border border-amber-200 bg-amber-50/60 px-2.5 py-2.5 text-amber-800 leading-relaxed">
              {compareCandidates.length < 2
                ? `工作区里只有 ${compareCandidates.length} 份可对比的审图结果。先对另一版图纸跑一次规范初查或综合审查，再回来对比；没有第二版数据时不会伪造增减。`
                : '工作区里有多种结果，但没有同一类结果的两个版本。版本对比只在同类结果之间做（规范初查对规范初查、综合审查对综合审查），避免拿不同口径的数字互相减。'}
            </div>
          ) : (
            <>
              <div className="grid grid-cols-2 gap-1.5">
                <label className="space-y-0.5">
                  <span className="text-[10px] text-subtle-ink">旧版本</span>
                  <select
                    value={beforeSource?.path ?? ''}
                    onChange={(event) => setCompareBeforePath(event.target.value)}
                    className="w-full px-1.5 py-1 rounded border border-line bg-surface text-[11px]"
                  >
                    {comparableCandidates.map((source) => (
                      <option key={source.path} value={source.path}>
                        {source.label}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="space-y-0.5">
                  <span className="text-[10px] text-subtle-ink">新版本</span>
                  <select
                    value={afterSource?.path ?? ''}
                    onChange={(event) => setCompareAfterPath(event.target.value)}
                    className="w-full px-1.5 py-1 rounded border border-line bg-surface text-[11px]"
                  >
                    {afterOptions.map((source) => (
                      <option key={source.path} value={source.path}>
                        {source.label}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              {beforeSource && afterSource && beforeSource.kind !== afterSource.kind && (
                <div className="rounded-lg border border-amber-200 bg-amber-50/60 px-2.5 py-1.5 text-amber-800">
                  两类结果口径不同（{REVIEW_SOURCE_LABELS[beforeSource.kind]} vs {REVIEW_SOURCE_LABELS[afterSource.kind]}），对比仅供核对。
                </div>
              )}
              {beforeSource && afterSource && drawingBaseOf(beforeSource.path) !== drawingBaseOf(afterSource.path) && (
                <div className="rounded-lg border border-amber-200 bg-amber-50/60 px-2.5 py-1.5 text-amber-800">
                  两份结果的图纸基准名不同（{drawingBaseOf(beforeSource.path)} vs {drawingBaseOf(afterSource.path)}），
                  请确认是同一图纸的不同版本；不是同一张图时，增减没有可比性。
                </div>
              )}
              {beforeSource && afterSource && beforeSource.rules !== afterSource.rules && (
                <div className="rounded-lg border border-amber-200 bg-amber-50/60 px-2.5 py-1.5 text-amber-800">
                  两版规则库不同（{beforeSource.rules || '未标注'} vs {afterSource.rules || '未标注'}），问题增减可能包含规则变化。
                </div>
              )}
              {beforeSource && afterSource && (!beforeSource.judged || !afterSource.judged) && (
                <div
                  title={(!beforeSource.judged ? beforeSource.reason : afterSource.reason) || undefined}
                  className="rounded-lg border border-amber-200 bg-amber-50/60 px-2.5 py-1.5 text-amber-800"
                >
                  {!beforeSource.judged && !afterSource.judged
                    ? '两版都没有做判定（规则不适用 / 覆盖率不足 / 没有检查项），无法对比问题增减。'
                    : `${!beforeSource.judged ? '旧版本' : '新版本'}没有做判定（规则不适用 / 覆盖率不足 / 没有检查项），旧问题不能算作已消除，也无法给出可靠的新增 / 仍存在。`}
                </div>
              )}
              {diff ? (
                <div className="space-y-2">
                  <div className="grid grid-cols-3 gap-1.5 text-center">
                    <div className="rounded-lg border border-rose-200 bg-rose-50/60 px-1.5 py-1.5">
                      <div className="text-[10px] text-rose-700">新增</div>
                      <div className="text-base font-bold text-rose-700">{diff.added.length}</div>
                    </div>
                    <div className="rounded-lg border border-emerald-200 bg-emerald-50/60 px-1.5 py-1.5">
                      <div className="text-[10px] text-emerald-700">已消除</div>
                      <div className="text-base font-bold text-emerald-700">{diff.resolved.length}</div>
                    </div>
                    <div className="rounded-lg border border-amber-200 bg-amber-50/60 px-1.5 py-1.5">
                      <div className="text-[10px] text-amber-700">仍存在</div>
                      <div className="text-base font-bold text-amber-700">{diff.persisting.length}</div>
                    </div>
                  </div>
                  <div className="text-[10px] text-subtle-ink">
                    旧版问题 {diff.beforeProblems} 项 → 新版问题 {diff.afterProblems} 项
                    {diff.persisting.some((entry) => entry.statusChanged) &&
                      ` · ${diff.persisting.filter((entry) => entry.statusChanged).length} 项结论发生变化`}
                  </div>
                  {(
                    [
                      ['added', '新增', XCircle, 'text-rose-700'],
                      ['resolved', '已消除', CheckCircle2, 'text-emerald-700'],
                      ['persisting', '仍存在', AlertTriangle, 'text-amber-700']
                    ] as const
                  ).map(([change, label, Icon, color]) => {
                    const entries = diff.entries.filter((entry) => entry.change === change)
                    return (
                      <div key={change} className="space-y-1">
                        <div className={clsx('flex items-center gap-1 text-[11px] font-semibold', color)}>
                          <Icon className="w-3 h-3" />
                          {label} {entries.length}
                        </div>
                        {entries.length === 0 && <div className="text-[11px] text-subtle-ink">无</div>}
                        {entries.map((entry, index) => {
                          const item = entry.after ?? entry.before
                          if (!item) return null
                          return (
                            <div key={`${change}-${entry.key}-${index}`} className="rounded-lg border border-line bg-surface px-2.5 py-1.5">
                              <div className="flex items-center gap-1.5 flex-wrap">
                                {entry.beforeStatus && <StatusBadge status={entry.beforeStatus} />}
                                {entry.beforeStatus && entry.afterStatus && <span className="text-subtle-ink">→</span>}
                                {entry.afterStatus && <StatusBadge status={entry.afterStatus} />}
                                <span className="font-semibold text-ink">{item.title}</span>
                                {item.location && <span className="text-subtle-ink">{item.location}</span>}
                                {entry.matchedBy === 'item' && (
                                  <span className="text-[10px] text-subtle-ink">按项目 + 条文匹配</span>
                                )}
                              </div>
                              {item.detail && <div className="text-muted-ink leading-relaxed">{item.detail}</div>}
                            </div>
                          )
                        })}
                      </div>
                    )
                  })}
                </div>
              ) : beforeSource && afterSource && (!beforeSource.judged || !afterSource.judged) ? null : (
                <div className="rounded-lg border border-line bg-surface-muted/40 px-2.5 py-2 text-subtle-ink">
                  选两个不同版本的结果文件后显示问题增减。
                </div>
              )}
            </>
          )}
        </div>
      )}

      {toast && (
        <div className="fixed bottom-4 right-4 z-50 rounded-lg bg-shade-strong/95 px-3 py-1.5 text-xs text-white shadow-lg max-w-xs">
          {toast}
        </div>
      )}

      {cite && <RegulationReaderModal cite={cite} onClose={() => setCite(null)} />}
    </div>
  )
}
