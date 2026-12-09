import React, { useEffect, useState } from 'react'
import { AlertTriangle, BookOpen, FileText, LoaderCircle, X } from 'lucide-react'
import clsx from 'clsx'
import type { RegulationChunk, RegulationClauseContextResult } from '@shared/protocol'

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

function ValidityBadge({ status }: { status: string }): React.JSX.Element {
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

  useEffect(() => {
    let alive = true
    setLoading(true)
    setError(null)
    setData(null)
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
          {!loading && !current && (
            <div className="text-muted-ink">没有可显示的条文正文。</div>
          )}
        </div>

        <div className="px-5 py-2.5 border-t border-line bg-surface-muted/70 text-xs text-subtle-ink">
          原文来自本地语料；正式结论以现行规范为准。
        </div>
      </div>
    </div>
  )
}
