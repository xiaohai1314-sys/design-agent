import React, { useEffect, useMemo, useState } from 'react'
import { BookOpen } from 'lucide-react'
import clsx from 'clsx'
import { RegulationReaderModal } from './RegulationReaderModal'
import { ReviewPlanMap } from './ReviewPlanMap'
import type { PlanDoc } from './planReviewModel'
import { REVIEW_STATUS_LABELS, readCodecheckVerdict, type ReviewItem, type ReviewStatus } from '@shared/reviewStatus'

interface PlanCheckPanelProps {
  filePath: string
  title?: string
}

interface FloorDoc {
  level: number | null
  name: string
  plan: PlanDoc
}

const STATUS_STYLE: Record<ReviewStatus, { badge: string; dot: string }> = {
  fail: { badge: 'bg-rose-100 text-rose-700', dot: '#dc2626' },
  warn: { badge: 'bg-amber-100 text-amber-700', dot: '#d97706' },
  pass: { badge: 'bg-emerald-100 text-emerald-700', dot: '#16a34a' },
  unverified: { badge: 'bg-slate-200 text-slate-700', dot: '#64748b' }
}


function ItemRow({
  item,
  number,
  floorLabel,
  active,
  onSelect,
  onCite
}: {
  item: ReviewItem
  number?: number
  floorLabel?: string
  active: boolean
  onSelect: () => void
  onCite: (cite: string) => void
}): React.JSX.Element {
  return (
    <div
      onClick={onSelect}
      className={clsx('px-2.5 py-2 space-y-1 cursor-pointer transition-colors', active ? 'bg-brand-soft' : 'hover:bg-surface-hover')}
    >
      <div className="flex items-center gap-1.5 flex-wrap">
        {number !== undefined && (
          <span className="inline-flex items-center justify-center w-4 h-4 rounded-full text-[10px] font-bold text-white" style={{ background: STATUS_STYLE[item.status].dot }}>
            {number}
          </span>
        )}
        {floorLabel && <span className="px-1 py-0.5 rounded bg-surface border border-line text-[10px] text-muted-ink">{floorLabel}</span>}
        <span className={clsx('px-1.5 py-0.5 rounded text-[10px] font-semibold', STATUS_STYLE[item.status].badge)}>
          {REVIEW_STATUS_LABELS[item.status]}
        </span>
        <span className="font-semibold text-ink">{item.title}</span>
        {item.location && <span className="text-subtle-ink">{item.location}</span>}
      </div>
      {item.detail && <div className="text-muted-ink leading-relaxed">{item.detail}</div>}
      {item.clause && (
        <div className="flex items-center gap-1.5 text-subtle-ink">
          <span className="truncate" title={item.requirement || item.clause}>
            {item.clauseRef ? `${item.clauseRef.standard} 第 ${item.clauseRef.article} 条` : item.clause}
          </span>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation()
              onCite(item.clause)
            }}
            className="inline-flex items-center gap-0.5 text-brand underline shrink-0 cursor-pointer"
          >
            <BookOpen className="w-3 h-3" />
            规范原文
          </button>
        </div>
      )}
    </div>
  )
}

/**
 * 规范初查结果面板：在平面上定位问题、查看条文原文。
 * 数据来自 plan_codecheck.py 的 <图名>.codecheck.json；打开该文件即进入本面板。
 */
export function PlanCheckPanel({ filePath, title }: PlanCheckPanelProps): React.JSX.Element {
  const [data, setData] = useState<unknown>(null)
  const [floors, setFloors] = useState<FloorDoc[]>([])
  const [activeFloor, setActiveFloor] = useState<number | null>(null)
  const [imageUrl, setImageUrl] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [selected, setSelected] = useState<string | null>(null)
  const [focusPoint, setFocusPoint] = useState<[number, number] | null>(null)
  const [cite, setCite] = useState<string | null>(null)
  const [showPass, setShowPass] = useState(false)

  useEffect(() => {
    let alive = true
    const load = async (): Promise<void> => {
      setLoading(true)
      setError(null)
      setData(null)
      setFloors([])
      setActiveFloor(null)
      setImageUrl(null)
      setSelected(null)
      setFocusPoint(null)
      let loadedFloors = 0
      try {
        const res = await window.designAgent.files.readPreview(filePath)
        if (res.kind !== 'text' || !res.content) throw new Error('读不到审图结果（不是文本或文件为空）')
        const json = JSON.parse(res.content) as Record<string, unknown>
        if (!alive) return
        setData(json)
        // 多层审查结果带 building 路径：按层加载平面，面板上切换楼层
        if (typeof json.building === 'string' && json.building) {
          try {
            const buildingRes = await window.designAgent.files.readPreview(json.building)
            if (alive && buildingRes.kind === 'text' && buildingRes.content) {
              const building = JSON.parse(buildingRes.content) as { floors?: Array<{ level?: number; name?: string; plan?: PlanDoc }> }
              const loaded = (building.floors ?? [])
                .filter((floor): floor is { level?: number; name?: string; plan: PlanDoc } => Boolean(floor.plan && Array.isArray(floor.plan.walls)))
                .map((floor) => ({ level: typeof floor.level === 'number' ? floor.level : null, name: floor.name ?? '', plan: floor.plan }))
              if (loaded.length > 0) {
                setFloors(loaded)
                setActiveFloor(loaded[0].level)
                loadedFloors = loaded.length
              }
            }
          } catch {
            /* building 读不到时退回单层 */
          }
        }
        if (alive && loadedFloors === 0) {
          const planPath =
            typeof json.plan === 'string' && json.plan ? json.plan : filePath.replace(/\.(codecheck|audit)\.json$/i, '.plan.json')
          try {
            const planRes = await window.designAgent.files.readPreview(planPath)
            if (alive && planRes.kind === 'text' && planRes.content) {
              const doc = JSON.parse(planRes.content) as PlanDoc
              if (Array.isArray(doc.walls) && Array.isArray(doc.rooms)) {
                setFloors([{ level: null, name: '本层', plan: doc }])
                setActiveFloor(null)
              }
            }
          } catch {
            /* 平面读不到时退回标注图 */
          }
        }
        if (alive && typeof json.image === 'string' && json.image) {
          try {
            const img = await window.designAgent.files.readPreview(json.image)
            if (alive && img.kind === 'image' && img.content) setImageUrl(img.content)
          } catch {
            /* 标注图没有就算了 */
          }
        }
      } catch (err) {
        if (alive) setError(err instanceof Error ? err.message : String(err))
      } finally {
        if (alive) setLoading(false)
      }
    }
    void load()
    return () => {
      alive = false
    }
  }, [filePath])

  const plan = floors.find((floor) => floor.level === activeFloor)?.plan ?? floors[0]?.plan ?? null
  const verdict = useMemo(() => readCodecheckVerdict(data), [data])

  const problemItems = useMemo(
    () => [...verdict.items.filter((i) => i.status === 'fail'), ...verdict.items.filter((i) => i.status === 'warn')],
    [verdict]
  )
  const markIndex = useMemo(() => new Map(problemItems.map((item, idx) => [item.id, idx + 1])), [problemItems])
  const floorMarks = useMemo(
    () => problemItems.filter((item) => item.floor === null || item.floor === activeFloor),
    [problemItems, activeFloor]
  )
  const passItems = useMemo(() => verdict.items.filter((i) => i.status === 'pass'), [verdict])
  const unverifiedItems = useMemo(() => verdict.items.filter((i) => i.status === 'unverified'), [verdict])
  const selectedItem = verdict.items.find((item) => item.id === selected) ?? null
  const floorLabelOf = (item: ReviewItem): string | undefined =>
    floors.length > 1 && item.floor !== null
      ? floors.find((floor) => floor.level === item.floor)?.name || `第 ${item.floor} 层`
      : undefined

  const focus = (item: ReviewItem): void => {
    setSelected(item.id)
    setFocusPoint(item.point)
    if (item.floor !== null && item.floor !== activeFloor) setActiveFloor(item.floor)
  }

  if (loading) {
    return <div className="h-full flex items-center justify-center text-subtle-ink">正在载入规范初查结果…</div>
  }
  if (error) {
    return <div className="h-full flex items-center justify-center text-xs text-rose-600 px-4 text-center">{error}</div>
  }

  return (
    <div className="h-full flex flex-col gap-2 text-xs">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="text-sm font-semibold text-ink truncate">{title || '规范初查结果'}</div>
          {verdict.rules && <div className="text-subtle-ink truncate">{verdict.rules}</div>}
        </div>
        <div className="flex items-center gap-1 shrink-0 flex-wrap justify-end">
          {(['fail', 'warn', 'unverified', 'pass'] as ReviewStatus[]).map((status) =>
            verdict.counts[status] > 0 ? (
              <span key={status} className={clsx('px-1.5 py-0.5 rounded font-semibold', STATUS_STYLE[status].badge)}>
                {REVIEW_STATUS_LABELS[status]} {verdict.counts[status]}
              </span>
            ) : null
          )}
        </div>
      </div>
      <div className="text-muted-ink">{verdict.summary}</div>
      {!verdict.judged && (
        <div className="rounded-lg border border-amber-200 bg-amber-50/60 px-2.5 py-2 text-amber-800 leading-relaxed">{verdict.reason}</div>
      )}
      {floors.length > 1 && (
        <div className="flex items-center gap-1 flex-wrap">
          <span className="text-subtle-ink">楼层</span>
          {floors.map((floor) => (
            <button
              key={String(floor.level ?? floor.name)}
              type="button"
              onClick={() => {
                setActiveFloor(floor.level)
                setFocusPoint(null)
              }}
              className={clsx(
                'px-1.5 py-0.5 rounded border cursor-pointer',
                floor.level === activeFloor ? 'border-brand bg-brand-soft text-brand font-semibold' : 'border-line text-muted-ink hover:bg-surface-hover'
              )}
            >
              {floor.name || (floor.level === null ? '本层' : `第 ${floor.level} 层`)}
            </button>
          ))}
        </div>
      )}

      <div className="relative h-[38%] min-h-[200px] shrink-0">
        {plan ? (
          <ReviewPlanMap
            key={`${String(activeFloor)}-${filePath}`}
            plan={plan}
            markers={floorMarks.map((item) => ({ item, number: markIndex.get(item.id) }))}
            selectedItem={selectedItem}
            focusPoint={focusPoint}
            onSelect={focus}
            className="h-full"
          />
        ) : imageUrl ? (
          <div className="h-full rounded-lg border border-line bg-white overflow-hidden">
            <img src={imageUrl} alt="规范初查标注图" className="w-full h-full object-contain" />
          </div>
        ) : (
          <div className="h-full flex items-center justify-center rounded-lg border border-line bg-white text-subtle-ink">
            没有可显示的平面数据
          </div>
        )}
      </div>

      <div className="flex-1 min-h-0 overflow-auto rounded-lg border border-line divide-y divide-line bg-surface">
        {verdict.items.length === 0 && <div className="p-3 text-subtle-ink">{verdict.judged ? '没有检查项。' : '本次没有做判定，没有可定位的问题。'}</div>}
        {problemItems.map((item) => (
          <ItemRow
            key={item.id}
            item={item}
            number={markIndex.get(item.id)}
            floorLabel={floorLabelOf(item)}
            active={selected === item.id}
            onSelect={() => focus(item)}
            onCite={setCite}
          />
        ))}
        {unverifiedItems.map((item) => (
          <ItemRow
            key={item.id}
            item={item}
            floorLabel={floorLabelOf(item)}
            active={selected === item.id}
            onSelect={() => focus(item)}
            onCite={setCite}
          />
        ))}
        {passItems.length > 0 && (
          <button
            type="button"
            onClick={() => setShowPass((s) => !s)}
            className="w-full px-2.5 py-2 text-left text-subtle-ink hover:bg-surface-hover cursor-pointer"
          >
            {showPass ? '收起' : '展开'}满足项（{passItems.length}）
          </button>
        )}
        {showPass &&
          passItems.map((item) => (
            <ItemRow key={item.id} item={item} active={selected === item.id} onSelect={() => focus(item)} onCite={setCite} />
          ))}
      </div>

      {cite && <RegulationReaderModal cite={cite} onClose={() => setCite(null)} />}
    </div>
  )
}
