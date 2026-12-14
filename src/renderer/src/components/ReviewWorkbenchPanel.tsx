import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import clsx from 'clsx'
import { ClipboardCheck, Download, GitCompare, ListChecks, RefreshCw } from 'lucide-react'
import { REVIEW_STATUS_ORDER, type ReviewItem } from '@shared/reviewStatus'
import {
  REVIEW_SOURCE_LABELS,
  basenameOf,
  buildRectificationCsv,
  countReviewStatuses,
  diffReviewProblems,
  drawingBaseOf,
  imageReviewSidecarPath,
  imageReviewToJson,
  isActionableStatus,
  isImageReviewStale,
  isProblemStatus,
  readImageReviewRecord,
  rectificationStateOf,
  reviewItemAt,
  reviewItemKey,
  type ImageReviewRecord,
  type RectificationMark,
  type RectificationRow,
  type ReviewDiff,
  type ReviewResultKind
} from '@shared/reviewWorkbench'
import { useWorkspaceStore } from '../store/useWorkspaceStore'
import { RegulationReaderModal } from './RegulationReaderModal'
import {
  GROUPS,
  collectReviewResultFiles,
  compareSources,
  imageReviewItems,
  imageReviewSummary,
  loadPlanDocs,
  loadReviewSource,
  normalizePathKey,
  writeSourceMarks,
  type FloorDoc,
  type ReviewSource,
  type SelectedReviewRef,
  type StateFilter,
  type WorkbenchView
} from './reviewWorkbenchModel'
import {
  RectifyControls,
  ReviewCompareView,
  ReviewGroupList,
  ReviewIssueDetail
} from './ReviewWorkbenchParts'

interface ReviewWorkbenchPanelProps {
  rootDir?: string
  activeTaskId?: string | null
  onOpenPreview: (path: string, title: string) => void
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
  const [selectedRef, setSelectedRef] = useState<SelectedReviewRef | null>(null)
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
            <ReviewIssueDetail
              source={selectedSource}
              item={selectedItem}
              floors={floors}
              activeFloor={activeFloor}
              selectedPlan={selectedPlan}
              markers={markers}
              planError={planError}
              imageDataUrl={imageDataUrl}
              detailRef={detailRef}
              rectifyControls={
                <RectifyControls
                  item={selectedItem}
                  marks={marksFor(selectedSource)}
                  saving={saving}
                  ignoring={ignoringKey === `${selectedSource.path}::${reviewItemKey(selectedItem)}`}
                  ignoreReason={ignoreReason}
                  onPersist={(status, reason) => void persistMark(selectedSource, selectedItem, status, reason)}
                  onToggleIgnore={() => {
                    const key = reviewItemKey(selectedItem)
                    const ignoring = ignoringKey === `${selectedSource.path}::${key}`
                    setIgnoringKey(ignoring ? null : `${selectedSource.path}::${key}`)
                    setIgnoreReason(marksFor(selectedSource)[key]?.reason ?? '')
                  }}
                  onIgnoreReasonChange={setIgnoreReason}
                  onCancelIgnore={() => {
                    setIgnoringKey(null)
                    setIgnoreReason('')
                  }}
                />
              }
              onClose={() => setSelectedRef(null)}
              onSelectFloor={(level) => {
                setActiveFloor(level)
                floorHintRef.current = level
              }}
              onSelectItem={selectItem}
              onOpenPreview={onOpenPreview}
              onCite={setCite}
            />
          ) : (
            <div className="rounded-lg border border-dashed border-line px-2.5 py-2.5 text-subtle-ink">
              点任一条目，在这里定位到图面并记录整改状态。
            </div>
          )}

          <ReviewGroupList
            groupFilter={groupFilter}
            mergedSources={mergedSources}
            selectedRef={selectedRef}
            marksFor={marksFor}
            visibleItemsOf={visibleItemsOf}
            onSelectItem={selectItem}
          />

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
        <ReviewCompareView
          comparableCandidates={comparableCandidates}
          compareCandidates={compareCandidates}
          beforeSource={beforeSource}
          afterSource={afterSource}
          afterOptions={afterOptions}
          diff={diff}
          onBeforeChange={setCompareBeforePath}
          onAfterChange={setCompareAfterPath}
        />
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
