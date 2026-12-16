import React, { useEffect } from 'react'
import { AlertTriangle, BookOpen, CheckCircle2, Library, X } from 'lucide-react'
import clsx from 'clsx'
import type {
  RegulationChunk,
  RegulationClauseVerificationData,
  RegulationEvidenceData,
  RegulationToolData
} from '@shared/protocol'
import type { ToolCallRecord } from '@shared/ipc'
import { ValidityBadge } from './RegulationReaderParts'

/** 一轮对话里汇总的规范依据：检索命中 + 二次核验 + 证据登记 */
export interface RegulationTurnData {
  chunks: RegulationChunk[]
  verifiedCites: Set<string>
  missingCites: Set<string>
  evidence: RegulationEvidenceData | null
}

export function collectRegulationTurnData(toolCalls: ToolCallRecord[]): RegulationTurnData {
  const byCite = new Map<string, RegulationChunk>()
  const verifiedCites = new Set<string>()
  const missingCites = new Set<string>()
  let evidence: RegulationEvidenceData | null = null
  for (const tc of toolCalls) {
    const data = tc.toolData as { kind?: string } | undefined
    if (!data || typeof data !== 'object') continue
    if (data.kind === 'regulation_chunks') {
      for (const chunk of (data as RegulationToolData).retrievedChunks ?? []) {
        if (chunk?.cite && !byCite.has(chunk.cite)) byCite.set(chunk.cite, chunk)
      }
    } else if (data.kind === 'regulation_clause_verification') {
      const v = data as RegulationClauseVerificationData
      for (const entry of v.verified ?? []) if (entry?.cite) verifiedCites.add(entry.cite)
      for (const cite of v.missing ?? []) missingCites.add(cite)
    } else if (data.kind === 'regulation_evidence') {
      evidence = data as RegulationEvidenceData
    }
  }
  return { chunks: [...byCite.values()], verifiedCites, missingCites, evidence }
}

const GAP_REASON_LABEL: Record<string, string> = {
  no_evidence: '本地语料未查到条文',
  asset_unavailable: '语料不可用',
  region_unconfirmed: '适用地区未确认',
  project_input_missing: '缺项目条件',
  filter_unavailable: '筛选条件不支持',
  timeout: '检索超时',
  tool_error: '工具错误'
}

function ClauseBadges({
  isMandatory,
  validityStatus,
  pageNo
}: {
  isMandatory?: boolean
  validityStatus: string
  pageNo?: number
}): React.JSX.Element {
  return (
    <span className="inline-flex items-center gap-1 shrink-0">
      {isMandatory && (
        <span className="px-1.5 py-0.5 rounded bg-rose-100 text-rose-700 text-[11px] font-medium">
          强条
        </span>
      )}
      {typeof pageNo === 'number' && pageNo > 0 && (
        <span className="px-1.5 py-0.5 rounded bg-surface border border-line text-muted-ink text-[11px] font-mono">
          P.{pageNo}
        </span>
      )}
      <ValidityBadge status={validityStatus} />
    </span>
  )
}

/**
 * 规范引用抽屉：本轮检索命中与证据登记状态一目了然。
 * 与知末的引用抽屉不同，这里带证据门状态：逐子问覆盖、缺口原因、二次核验标记。
 */
export function RegulationEvidenceDrawer({
  data,
  onClose,
  onOpenClause,
  onOpenBook
}: {
  data: RegulationTurnData
  onClose: () => void
  onOpenClause: (chunk: RegulationChunk) => void
  onOpenBook: (standardNo: string, clauseId: string) => void
}): React.JSX.Element {
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const { chunks, verifiedCites, missingCites, evidence } = data
  const registeredCites = new Set(
    evidence?.coverage.flatMap((entry) => entry.clauses.map((c) => c.cite)) ?? []
  )
  const chunkByCite = new Map(chunks.map((c) => [c.cite, c]))

  const byStandard = new Map<string, RegulationChunk[]>()
  for (const chunk of chunks) {
    const key = `${chunk.standardNo}《${chunk.standardName}》`
    const list = byStandard.get(key) ?? []
    list.push(chunk)
    byStandard.set(key, list)
  }

  return (
    <div className="fixed inset-0 z-50" onClick={onClose}>
      <div className="absolute inset-0 bg-black/40" />
      <aside
        className="absolute right-0 top-0 h-full w-[440px] max-w-[92vw] bg-surface border-l border-line shadow-modal flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="shrink-0 flex items-start justify-between gap-3 px-4 py-3 border-b border-line bg-surface-muted/70">
          <div>
            <div className="text-sm font-semibold text-ink">规范依据</div>
            <div className="text-[11px] text-muted-ink mt-0.5">
              命中 {chunks.length} 条 · 已二次核验 {verifiedCites.size} 条 ·{' '}
              {evidence
                ? evidence.status === 'accepted'
                  ? '证据已登记'
                  : evidence.status === 'unverified' ? '证据未核实' : '证据待补证'
                : '尚未登记证据'}
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-muted-ink hover:text-ink hover:bg-surface-hover cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto px-4 py-3 space-y-4">
          {evidence && (
            <section className="space-y-2">
              <div
                className={clsx(
                  'rounded-lg px-3 py-2 text-xs border flex items-start gap-1.5',
                  evidence.status === 'accepted'
                    ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                    : 'bg-amber-50 border-amber-200 text-amber-800'
                )}
              >
                {evidence.status === 'accepted' ? (
                  <CheckCircle2 className="w-3.5 h-3.5 mt-0.5 shrink-0" />
                ) : (
                  <AlertTriangle className="w-3.5 h-3.5 mt-0.5 shrink-0" />
                )}
                <span>
                  {evidence.status === 'accepted'
                    ? `证据已登记（${evidence.questionType}），回答按下列条文作答`
                    : evidence.status === 'unverified' ? '证据未核实，不能据此作出规范结论' : '证据登记未通过，正在补证'}
                </span>
              </div>
              {evidence.issues.length > 0 && (
                <ul className="text-xs text-amber-800 bg-amber-50/70 border border-amber-200/70 rounded-lg px-3 py-2 space-y-1 list-disc pl-6">
                  {evidence.issues.map((issue, i) => (
                    <li key={i}>{issue}</li>
                  ))}
                </ul>
              )}
              {evidence.warnings.length > 0 && (
                <ul className="text-xs text-amber-800 bg-amber-50/70 border border-amber-200/70 rounded-lg px-3 py-2 space-y-1 list-disc pl-6">
                  {evidence.warnings.map((warning, i) => (
                    <li key={i}>{warning}</li>
                  ))}
                </ul>
              )}
              {evidence.coverage.map((entry, i) => (
                <div key={i} className="rounded-lg border border-line px-3 py-2 space-y-1.5">
                  <div className="text-xs font-medium text-ink">
                    子问 {i + 1}：{entry.question}
                  </div>
                  {entry.clauses.map((clause) => {
                    const full = chunkByCite.get(clause.cite)
                    return (
                      <button
                        key={clause.cite}
                        type="button"
                        disabled={!full}
                        onClick={() => full && onOpenClause(full)}
                        className="w-full text-left flex items-center justify-between gap-2 px-2 py-1.5 rounded bg-emerald-50/60 border border-emerald-100 hover:bg-emerald-50 cursor-pointer disabled:cursor-default"
                      >
                        <span className="text-xs text-ink truncate">
                          {clause.standardNo}《{clause.standardName}》第 {clause.clauseId} 条
                        </span>
                        <span className="inline-flex items-center gap-1 shrink-0">
                          <ClauseBadges
                            isMandatory={clause.isMandatory}
                            validityStatus={clause.validityStatus}
                            pageNo={full?.pageNo}
                          />
                          <span
                            className={clsx(
                              'px-1.5 py-0.5 rounded text-[11px]',
                              clause.verified || verifiedCites.has(clause.cite)
                                ? 'bg-emerald-100 text-emerald-800'
                                : 'bg-surface border border-line text-subtle-ink'
                            )}
                          >
                            {clause.verified || verifiedCites.has(clause.cite) ? '已核验' : '未核验'}
                          </span>
                        </span>
                      </button>
                    )
                  })}
                  {entry.clauses.length === 0 && (
                    <div className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded px-2 py-1.5">
                      缺口：{GAP_REASON_LABEL[entry.gapReason ?? ''] ?? entry.gapReason ?? '未说明'}
                    </div>
                  )}
                </div>
              ))}
            </section>
          )}

          <section className="space-y-2">
            <div className="text-xs font-semibold text-ink">全部检索命中</div>
            {chunks.length === 0 && (
              <div className="text-xs text-subtle-ink py-4 text-center">本轮没有检索命中条文</div>
            )}
            {[...byStandard.entries()].map(([standard, list]) => (
              <div key={standard} className="space-y-1.5">
                <div className="text-[11px] font-medium text-muted-ink">
                  {standard} · {list.length} 条
                </div>
                {list.map((chunk) => (
                  <div
                    key={chunk.cite}
                    className="rounded-lg border border-line px-3 py-2 space-y-1.5"
                  >
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <span className="text-xs font-semibold text-ink">
                        第 {chunk.clauseId} 条
                      </span>
                      <span className="inline-flex items-center gap-1">
                        <ClauseBadges
                          isMandatory={chunk.isMandatory}
                          validityStatus={chunk.validityStatus}
                          pageNo={chunk.pageNo}
                        />
                        {registeredCites.has(chunk.cite) && (
                          <span className="px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-800 text-[11px]">
                            已登记
                          </span>
                        )}
                        {verifiedCites.has(chunk.cite) && (
                          <span className="px-1.5 py-0.5 rounded bg-sky-100 text-sky-800 text-[11px]">
                            已核验
                          </span>
                        )}
                        {missingCites.has(chunk.cite) && (
                          <span className="px-1.5 py-0.5 rounded bg-rose-100 text-rose-700 text-[11px]">
                            核验未找到
                          </span>
                        )}
                      </span>
                    </div>
                    <div className="text-xs text-muted-ink line-clamp-2 leading-relaxed">
                      {chunk.text}
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => onOpenClause(chunk)}
                        className="inline-flex items-center gap-1 text-xs text-emerald-700 hover:text-emerald-900 hover:underline cursor-pointer"
                      >
                        <BookOpen className="w-3 h-3" />
                        <span>查看原文</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => onOpenBook(chunk.standardNo, chunk.clauseId)}
                        className="inline-flex items-center gap-1 text-xs text-emerald-700 hover:text-emerald-900 hover:underline cursor-pointer"
                      >
                        <Library className="w-3 h-3" />
                        <span>整本定位</span>
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            ))}
          </section>
        </div>

        <div className="shrink-0 px-4 py-2.5 border-t border-line bg-surface-muted/70 text-[11px] text-subtle-ink">
          条文来自本地语料；正式结论以现行规范为准。
        </div>
      </aside>
    </div>
  )
}
