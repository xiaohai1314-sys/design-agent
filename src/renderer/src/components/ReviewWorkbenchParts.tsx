// 审图工作台的子组件：状态徽标、条目详情、问题分组列表、整改控件、版本对比。
// 数据层在 reviewWorkbenchModel.ts，主面板在 ReviewWorkbenchPanel.tsx。
import React from 'react'
import clsx from 'clsx'
import { AlertTriangle, CheckCircle2, FileSearch, Image as ImageIcon, XCircle } from 'lucide-react'
import { REVIEW_STATUS_LABELS, type ReviewItem, type ReviewStatus } from '@shared/reviewStatus'
import {
  RECTIFICATION_LABELS,
  REVIEW_SOURCE_LABELS,
  basenameOf,
  drawingBaseOf,
  isActionableStatus,
  rectificationStateOf,
  reviewItemKey,
  type RectificationMark,
  type RectificationState,
  type ReviewDiff,
  type ReviewResultKind
} from '@shared/reviewWorkbench'
import { ReviewPlanMap } from './ReviewPlanMap'
import type { PlanDoc } from './planReviewModel'
import { GROUPS, type FloorDoc, type ReviewSource, type SelectedReviewRef } from './reviewWorkbenchModel'

const STATUS_BADGE: Record<ReviewStatus, string> = {
  fail: 'bg-rose-100 text-rose-700',
  warn: 'bg-amber-100 text-amber-700',
  pass: 'bg-emerald-100 text-emerald-700',
  unverified: 'bg-slate-200 text-slate-700'
}

export const STATUS_DOT: Record<ReviewStatus, string> = {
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

export function ReviewStatusBadge({ status }: { status: ReviewStatus }): React.JSX.Element {
  return (
    <span className={clsx('px-1.5 py-0.5 rounded text-[10px] font-semibold whitespace-nowrap', STATUS_BADGE[status])}>
      {REVIEW_STATUS_LABELS[status]}
    </span>
  )
}

export function StateBadge({ state }: { state: RectificationState }): React.JSX.Element {
  return (
    <span className={clsx('px-1.5 py-0.5 rounded text-[10px] font-semibold whitespace-nowrap', STATE_BADGE[state])}>
      {RECTIFICATION_LABELS[state]}
    </span>
  )
}

export function RectifyControls({
  item,
  marks,
  saving,
  ignoring,
  ignoreReason,
  onPersist,
  onToggleIgnore,
  onIgnoreReasonChange,
  onCancelIgnore
}: {
  item: ReviewItem
  marks: Record<string, RectificationMark>
  saving: boolean
  ignoring: boolean
  ignoreReason: string
  onPersist: (status: 'fixed' | 'ignored' | null, reason?: string) => void
  onToggleIgnore: () => void
  onIgnoreReasonChange: (value: string) => void
  onCancelIgnore: () => void
}): React.JSX.Element {
  const key = reviewItemKey(item)
  const state = rectificationStateOf(item, marks)
  const mark = marks[key]
  
  return (
    <div className="space-y-1.5">
      <div className="flex items-center gap-1.5 flex-wrap">
        <StateBadge state={state} />
        <button
          type="button"
          disabled={saving}
          onClick={() => onPersist('fixed')}
          className="px-2 py-0.5 rounded border border-line text-[11px] text-emerald-700 hover:bg-emerald-50 disabled:opacity-40 cursor-pointer"
        >
          标记已处理
        </button>
        <button
          type="button"
          disabled={saving}
          onClick={onToggleIgnore}
          className="px-2 py-0.5 rounded border border-line text-[11px] text-amber-700 hover:bg-amber-50 disabled:opacity-40 cursor-pointer"
        >
          忽略…
        </button>
        {state !== 'open' && (
          <button
            type="button"
            disabled={saving}
            onClick={() => onPersist(null)}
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
            onChange={(event) => onIgnoreReasonChange(event.target.value)}
            placeholder="忽略原因（可留空）"
            className="flex-1 min-w-0 rounded border border-line bg-surface px-1.5 py-0.5 text-[11px] outline-none focus:border-brand"
          />
          <button
            type="button"
            disabled={saving}
            onClick={() => onPersist('ignored', ignoreReason)}
            className="px-2 py-0.5 rounded bg-shade-strong text-white text-[11px] disabled:opacity-40 cursor-pointer"
          >
            确定
          </button>
          <button
            type="button"
            onClick={onCancelIgnore}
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

export function ReviewIssueDetail({
  source: selectedSource,
  item: selectedItem,
  floors,
  activeFloor,
  selectedPlan,
  markers,
  planError,
  imageDataUrl,
  detailRef,
  rectifyControls,
  onClose,
  onSelectFloor,
  onSelectItem,
  onOpenPreview,
  onCite
}: {
  source: ReviewSource
  item: ReviewItem
  floors: FloorDoc[]
  activeFloor: number | null
  selectedPlan: PlanDoc | null
  markers: Array<{ item: ReviewItem; number: number | undefined }>
  planError: string | null
  imageDataUrl: string | null
  detailRef: React.RefObject<HTMLDivElement | null>
  rectifyControls: React.ReactNode
  onClose: () => void
  onSelectFloor: (level: number | null) => void
  onSelectItem: (source: ReviewSource, item: ReviewItem) => void
  onOpenPreview: (path: string, title: string) => void
  onCite: (cite: string) => void
}): React.JSX.Element {
  const selectItem = onSelectItem
  return (
            <div ref={detailRef} className="rounded-xl border border-line bg-surface p-2.5 space-y-2">
              <div className="flex items-start justify-between gap-1.5">
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <ReviewStatusBadge status={selectedItem.status} />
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
                  onClick={onClose}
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
                          onClick={() => onSelectFloor(floor.level)}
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
                  <button type="button" onClick={() => onCite(selectedItem.clause)} className="text-brand underline shrink-0 cursor-pointer">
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
              {rectifyControls}
            </div>
  )
}

export function ReviewGroupList({
  groupFilter,
  mergedSources,
  selectedRef,
  marksFor,
  visibleItemsOf,
  onSelectItem
}: {
  groupFilter: ReviewResultKind | 'all'
  mergedSources: ReviewSource[]
  selectedRef: SelectedReviewRef | null
  marksFor: (source: ReviewSource) => Record<string, RectificationMark>
  visibleItemsOf: (source: ReviewSource) => ReviewItem[]
  onSelectItem: (source: ReviewSource, item: ReviewItem) => void
}): React.JSX.Element {
  const selectItem = onSelectItem
  return (
    <>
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

    </>
  )
}

export function ReviewCompareView({
  comparableCandidates,
  compareCandidates,
  beforeSource,
  afterSource,
  afterOptions,
  diff,
  onBeforeChange,
  onAfterChange
}: {
  comparableCandidates: ReviewSource[]
  compareCandidates: ReviewSource[]
  beforeSource: ReviewSource | null
  afterSource: ReviewSource | null
  afterOptions: ReviewSource[]
  diff: ReviewDiff | null
  onBeforeChange: (path: string) => void
  onAfterChange: (path: string) => void
}): React.JSX.Element {
  return (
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
                    onChange={(event) => onBeforeChange(event.target.value)}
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
                    onChange={(event) => onAfterChange(event.target.value)}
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
                                {entry.beforeStatus && <ReviewStatusBadge status={entry.beforeStatus} />}
                                {entry.beforeStatus && entry.afterStatus && <span className="text-subtle-ink">→</span>}
                                {entry.afterStatus && <ReviewStatusBadge status={entry.afterStatus} />}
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
  )
}
