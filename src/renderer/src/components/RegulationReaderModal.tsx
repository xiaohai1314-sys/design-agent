import React, { useEffect, useState } from 'react'
import { AlertTriangle, ArrowLeftRight, BookOpen, FileText, LoaderCircle, X } from 'lucide-react'
import clsx from 'clsx'
import type {
  RegulationChunk,
  RegulationClauseContextResult,
  RegulationCompareResult
} from '@shared/protocol'
import { extractNumericFacts } from '@shared/regulationCompare'
import { previewUrlFor } from '@shared/previewOrigin'
import { RegulationBookView } from './RegulationBookView'

interface RegulationReaderModalProps {
  cite: string
  /** 工具结果里的条文；本地语料没有条文级结构时用它兜底 */
  fallback?: RegulationChunk | null
  onClose: () => void
  /** 打开条文所在 PDF 并跳到指定页（语料给了 path 且文件存在时才可用） */
  onOpenPdf?: (path: string, page: number) => void
}

/**
 * 条文对应的原文 PDF：JSON 语料给的是 sourcePdf；PDF 索引语料只在 sourceFile 里带路径。
 * 两种情况都要能跳页，否则「PDF 已索引但点不到原文」。
 */
export function pdfPathOf(chunk: RegulationChunk | null | undefined): string | undefined {
  if (!chunk) return undefined
  if (chunk.sourcePdf) return chunk.sourcePdf
  return chunk.sourceFile && /\.pdf$/i.test(chunk.sourceFile) ? chunk.sourceFile : undefined
}

export function ValidityBadge({ status }: { status: string }): React.JSX.Element {
  return (
    <span
      className={clsx(
        'px-1.5 py-0.5 rounded text-xs font-medium',
        status.includes('废止')
          ? 'bg-rose-100 text-rose-700'
          : status.includes('替代')
            ? 'bg-amber-100 text-amber-800'
            : 'bg-emerald-100 text-emerald-800'
      )}
    >
      {status}
    </span>
  )
}

function NumericChips({ text, label }: { text: string; label: string }): React.JSX.Element | null {
  const facts = extractNumericFacts(text)
  if (facts.length === 0) return null
  return (
    <div className="flex flex-wrap items-center gap-1">
      <span className="text-[11px] text-subtle-ink">{label}</span>
      {facts.map((fact, index) => (
        <span
          key={`${fact.raw}-${index}`}
          className="px-1.5 py-0.5 rounded bg-surface border border-line text-[11px] font-mono text-secondary-ink"
        >
          {fact.raw}
        </span>
      ))}
    </div>
  )
}

/** 条文表格原图：官方 PDF 表格截图，点按切换放大（原图宽横向滚动） */
export function TableImages({ paths }: { paths: string[] }): React.JSX.Element {
  const [expanded, setExpanded] = useState<number | null>(null)
  return (
    <div className="space-y-1.5">
      {paths.map((p, i) => (
        <div
          key={p}
          className={clsx(
            'rounded border border-line bg-white',
            expanded === i ? 'overflow-x-auto cursor-zoom-out' : 'overflow-hidden cursor-zoom-in'
          )}
          onClick={() => setExpanded(expanded === i ? null : i)}
          title={expanded === i ? '点击还原' : '点击放大查看表格原图'}
        >
          <img
            src={previewUrlFor(p)}
            alt="条文表格原图"
            loading="lazy"
            className={expanded === i ? 'max-w-none' : 'w-full'}
          />
        </div>
      ))}
      <div className="text-[11px] text-subtle-ink">表格原图（官方 PDF 截图），数值转录见上方正文</div>
    </div>
  )
}

function ClauseBlock({
  chunk,
  variant
}: {
  chunk: RegulationChunk
  variant: 'before' | 'current' | 'after'
}): React.JSX.Element {
  const current = variant === 'current'
  return (
    <div
      className={clsx(
        'rounded-lg border px-3 py-2.5 space-y-1.5',
        current
          ? 'border-emerald-200 bg-emerald-50/60'
          : 'border-line bg-surface-muted/50 text-muted-ink'
      )}
    >
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <span className={clsx('font-semibold', current ? 'text-ink' : 'text-secondary-ink')}>
          {chunk.clauseId ? `第 ${chunk.clauseId} 条` : chunk.cite}
        </span>
        <div className="flex items-center gap-1">
          {chunk.isMandatory && (
            <span className="px-1.5 py-0.5 rounded bg-rose-100 text-rose-700 text-xs font-medium">
              强条
            </span>
          )}
          {typeof chunk.pageNo === 'number' && chunk.pageNo > 0 && (
            <span className="px-1.5 py-0.5 rounded bg-surface border border-line text-muted-ink text-xs font-mono">
              P.{chunk.pageNo}
            </span>
          )}
          <ValidityBadge status={chunk.validityStatus} />
        </div>
      </div>
      <div
        className={clsx(
          'whitespace-pre-wrap leading-relaxed',
          current ? 'text-ink text-[13px]' : 'text-xs'
        )}
      >
        {chunk.text}
      </div>
      {current && chunk.tableImages && chunk.tableImages.length > 0 && (
        <TableImages paths={chunk.tableImages} />
      )}
      {chunk.explanation && current && (
        <div className="text-xs text-secondary-ink leading-relaxed whitespace-pre-wrap border-t border-emerald-200/60 pt-1.5">
          <span className="font-medium">条文说明：</span>
          {chunk.explanation}
        </div>
      )}
      {(chunk.supersededBy || chunk.warningText) && (
        <div className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded px-1.5 py-1">
          {chunk.warningText || `部分强条已由 ${chunk.supersededBy} 替代`}
        </div>
      )}
    </div>
  )
}

/** 规范原文阅读：当前条文 + 同标准前后条文，数据来自本地 JSON 语料 */
export function RegulationReaderModal({
  cite,
  fallback,
  onClose,
  onOpenPdf
}: RegulationReaderModalProps): React.JSX.Element {
  const [data, setData] = useState<RegulationClauseContextResult | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [compare, setCompare] = useState<RegulationCompareResult | null>(null)
  const [compareLoading, setCompareLoading] = useState(false)
  const [compareError, setCompareError] = useState<string | null>(null)
  const [showBook, setShowBook] = useState(false)

  const runCompare = (): void => {
    setCompareLoading(true)
    setCompareError(null)
    window.designAgent.regulations
      .compare(cite)
      .then((result) => setCompare(result))
      .catch((err: unknown) => {
        setCompareError(err instanceof Error ? err.message : String(err))
      })
      .finally(() => setCompareLoading(false))
  }

  useEffect(() => {
    let alive = true
    setLoading(true)
    setError(null)
    setData(null)
    setCompare(null)
    setCompareError(null)
    setCompareLoading(false)
    window.designAgent.regulations
      .clauseContext(cite)
      .then((res) => {
        if (!alive) return
        setData(res)
        if (!res.ok) setError(res.error ?? '未找到该条文的上下文')
      })
      .catch((err: unknown) => {
        if (alive) setError(err instanceof Error ? err.message : String(err))
      })
      .finally(() => {
        if (alive) setLoading(false)
      })
    return () => {
      alive = false
    }
  }, [cite])

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const current = data?.current ?? fallback ?? null
  const standardNo = data?.standardNo || current?.standardNo || ''
  const standardName = data?.standardName || current?.standardName || ''

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4"
      onClick={onClose}
    >
      <div
        className="da-modal-enter rounded-modal bg-surface border border-line shadow-modal overflow-hidden flex flex-col max-w-3xl w-full max-h-[88vh]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3 px-5 py-3.5 border-b border-line bg-surface-muted/70">
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-emerald-700">
              <BookOpen className="w-3.5 h-3.5" />
              <span>规范原文</span>
            </div>
            <div className="text-sm font-semibold text-ink mt-0.5 truncate">
              {standardNo ? `${standardNo}《${standardName || '未命名标准'}》` : cite}
              {data?.clauseId || current?.clauseId
                ? ` 第 ${data?.clauseId || current?.clauseId} 条`
                : ''}
            </div>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            {current && standardNo && (
              <button
                type="button"
                onClick={() => setShowBook(true)}
                title="整本阅读这部规范"
                className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-line bg-surface text-xs text-secondary-ink hover:bg-surface-hover cursor-pointer"
              >
                <BookOpen className="w-3.5 h-3.5" />
                <span>整本阅读</span>
              </button>
            )}
            {current && (
              <button
                type="button"
                onClick={runCompare}
                disabled={compareLoading}
                title="查看新旧条文对照"
                className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-line bg-surface text-xs text-secondary-ink hover:bg-surface-hover disabled:opacity-50 cursor-pointer"
              >
                {compareLoading ? (
                  <LoaderCircle className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <ArrowLeftRight className="w-3.5 h-3.5" />
                )}
                <span>{compareLoading ? '对照中…' : '新旧对照'}</span>
              </button>
            )}
            {onOpenPdf && pdfPathOf(current) && typeof current?.pageNo === 'number' && current.pageNo > 0 && (
              <button
                type="button"
                onClick={() => onOpenPdf(pdfPathOf(current) as string, current.pageNo as number)}
                title={`打开原文 PDF 并跳到第 ${current.pageNo} 页`}
                className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-line bg-surface text-xs text-secondary-ink hover:bg-surface-hover cursor-pointer"
              >
                <FileText className="w-3.5 h-3.5" />
                <span>PDF 第 {current.pageNo} 页</span>
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-lg text-muted-ink hover:text-ink hover:bg-surface-hover cursor-pointer transition-colors shrink-0"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto px-5 py-4 space-y-2.5 text-[13px]">
          {loading && (
            <div className="flex items-center gap-2 text-muted-ink">
              <LoaderCircle className="w-4 h-4 animate-spin" />
              <span>正在读取本地语料…</span>
            </div>
          )}
          {error && (
            <div className="flex items-start gap-1.5 rounded-lg px-3 py-2 border border-amber-200 bg-amber-50 text-amber-800 text-xs leading-relaxed">
              <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
              <span>{error}。{fallback ? '下面显示本次检索到的条文正文。' : ''}</span>
            </div>
          )}
          {data?.before.map((chunk) => (
            <ClauseBlock key={`b-${chunk.cite}`} chunk={chunk} variant="before" />
          ))}
          {current && <ClauseBlock chunk={current} variant="current" />}
          {data?.after.map((chunk) => (
            <ClauseBlock key={`a-${chunk.cite}`} chunk={chunk} variant="after" />
          ))}
          {compareError && (
            <div className="text-xs text-rose-700 bg-rose-50 border border-rose-200 rounded-lg px-2.5 py-2">
              新旧对照读取失败：{compareError}
            </div>
          )}
          {compare && (
            <div className="rounded-xl border border-line bg-surface-muted/40 p-3 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-ink">新旧条文对照</span>
                <button
                  type="button"
                  onClick={() => setCompare(null)}
                  className="text-xs text-muted-ink hover:text-ink cursor-pointer"
                >
                  收起
                </button>
              </div>
              {compare.successor ? (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <div className="space-y-1.5 min-w-0">
                    <div className="text-xs font-medium text-muted-ink">当前条文</div>
                    {compare.current && <ClauseBlock chunk={compare.current} variant="current" />}
                    <NumericChips text={compare.current?.text ?? ''} label="当前数值" />
                  </div>
                  <div className="space-y-1.5 min-w-0">
                    <div className="text-xs font-medium text-muted-ink">
                      继任标准 · {compare.successor.standardNo}
                      {compare.successor.standardName
                        ? `《${compare.successor.standardName}》`
                        : ''}
                      {compare.successor.match === 'same-clause'
                        ? ' · 同条号'
                        : compare.successor.match === 'keyword'
                          ? ' · 文本相近'
                          : ''}
                    </div>
                    {compare.successor.clauses.length > 0 ? (
                      compare.successor.clauses.map((chunk) => (
                        <ClauseBlock key={chunk.cite} chunk={chunk} variant="current" />
                      ))
                    ) : (
                      <div className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-2.5 py-2 leading-relaxed">
                        本地语料未定位到对应条文；请按标准号查阅原文。
                      </div>
                    )}
                    {compare.successor.clauses[0] && (
                      <NumericChips text={compare.successor.clauses[0].text} label="继任数值" />
                    )}
                  </div>
                </div>
              ) : compare.superseded && compare.superseded.length > 0 ? (
                <div className="space-y-1.5">
                  <div className="text-xs font-medium text-muted-ink">
                    本规范替代的旧条文（{compare.superseded.length}）
                  </div>
                  <div className="space-y-1.5 max-h-64 overflow-y-auto pr-1">
                    {compare.superseded.map((chunk) => (
                      <div
                        key={chunk.cite}
                        className="rounded-lg border border-line bg-surface px-2.5 py-2 space-y-1"
                      >
                        <div className="flex items-center justify-between gap-2 flex-wrap">
                          <span className="text-xs font-semibold text-ink">
                            {chunk.standardNo} 第 {chunk.clauseId} 条
                          </span>
                          <ValidityBadge status={chunk.validityStatus} />
                        </div>
                        <div className="text-xs text-secondary-ink whitespace-pre-wrap line-clamp-3">
                          {chunk.text}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              ) : (
                <div className="text-xs text-muted-ink">
                  {compare.note ?? '未找到可对照的新旧条文。'}
                </div>
              )}
              {compare.note && compare.successor && compare.successor.clauses.length > 0 && (
                <div className="text-xs text-subtle-ink">{compare.note}</div>
              )}
            </div>
          )}
          {!loading && !current && (
            <div className="text-muted-ink">没有可显示的条文正文。</div>
          )}
        </div>

        <div className="px-5 py-2.5 border-t border-line bg-surface-muted/70 text-xs text-subtle-ink">
          原文来自本地语料；正式结论以现行规范为准。
        </div>
      </div>
      {showBook && standardNo && (
        <RegulationBookView
          standardNo={standardNo}
          initialClauseId={current?.clauseId}
          onClose={() => setShowBook(false)}
          onOpenPdf={onOpenPdf}
        />
      )}
    </div>
  )
}
