import React, { useEffect, useMemo, useRef, useState } from 'react'
import { BookOpen, Check, Copy, FileText, LoaderCircle, Search, X } from 'lucide-react'
import clsx from 'clsx'
import type { RegulationBookResult, RegulationChunk } from '@shared/protocol'
import { TableImages, ValidityBadge, pdfPathOf } from './RegulationReaderParts'

interface RegulationBookViewProps {
  standardNo: string
  /** 打开时定位到的条文（从阅读器/引用跳转进来时） */
  initialClauseId?: string
  onClose: () => void
  onOpenPdf?: (path: string, page: number) => void
}

interface TreeSection {
  id: string
  title: string
  clauses: RegulationChunk[]
}
interface TreeChapter {
  id: string
  title: string
  sections: TreeSection[]
  clauses: RegulationChunk[]
}

function buildTree(book: RegulationBookResult): TreeChapter[] {
  const titles = new Map(book.structure.map((s) => [s.id, s.title]))
  const chapters = new Map<string, TreeChapter>()
  for (const clause of book.clauses) {
    const parts = clause.clauseId.split('.')
    const chapterId = parts[0] ?? ''
    let chapter = chapters.get(chapterId)
    if (!chapter) {
      chapter = { id: chapterId, title: titles.get(chapterId) ?? '', sections: [], clauses: [] }
      chapters.set(chapterId, chapter)
    }
    const sectionId = parts.length >= 3 && parts[1] !== '0' ? `${parts[0]}.${parts[1]}` : ''
    if (!sectionId) {
      chapter.clauses.push(clause)
      continue
    }
    let section = chapter.sections.find((s) => s.id === sectionId)
    if (!section) {
      section = { id: sectionId, title: titles.get(sectionId) ?? '', clauses: [] }
      chapter.sections.push(section)
    }
    section.clauses.push(clause)
  }
  return [...chapters.values()]
}

function BookClause({
  chunk,
  flash,
  registerRef,
  onOpenPdf
}: {
  chunk: RegulationChunk
  flash: boolean
  registerRef: (cite: string, el: HTMLDivElement | null) => void
  onOpenPdf?: (path: string, page: number) => void
}): React.JSX.Element {
  const [showExpl, setShowExpl] = useState(false)
  const [copied, setCopied] = useState(false)
  const pdf = pdfPathOf(chunk)
  return (
    <div
      ref={(el) => registerRef(chunk.cite, el)}
      data-cite={chunk.cite}
      className={clsx(
        'rounded-lg border px-3.5 py-3 space-y-2 transition-colors duration-700',
        flash ? 'border-amber-300 bg-amber-100/70' : 'border-line bg-surface'
      )}
      style={{ contentVisibility: 'auto', containIntrinsicSize: 'auto 160px' }}
    >
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <span className="font-semibold text-ink text-[13px]">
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
          <button
            type="button"
            title={`复制引用 ${chunk.cite}`}
            onClick={() => {
              void navigator.clipboard?.writeText(chunk.cite).catch(() => undefined)
              setCopied(true)
              setTimeout(() => setCopied(false), 1200)
            }}
            className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded border border-line bg-surface text-[11px] text-secondary-ink hover:bg-surface-hover cursor-pointer"
          >
            {copied ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
            <span>{copied ? '已复制' : '引用'}</span>
          </button>
          {onOpenPdf && pdf && typeof chunk.pageNo === 'number' && chunk.pageNo > 0 && (
            <button
              type="button"
              title={`打开原文 PDF 并跳到第 ${chunk.pageNo} 页`}
              onClick={() => onOpenPdf(pdf, chunk.pageNo as number)}
              className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded border border-line bg-surface text-[11px] text-secondary-ink hover:bg-surface-hover cursor-pointer"
            >
              <FileText className="w-3 h-3" />
              <span>PDF</span>
            </button>
          )}
        </div>
      </div>
      <div className="whitespace-pre-wrap leading-relaxed text-ink text-[13px]">{chunk.text}</div>
      {chunk.tableImages && chunk.tableImages.length > 0 && (
        <TableImages paths={chunk.tableImages} />
      )}
      {chunk.explanation && (
        <div className="border-t border-line/70 pt-1.5">
          <button
            type="button"
            onClick={() => setShowExpl((v) => !v)}
            className="text-xs font-medium text-emerald-700 hover:text-emerald-800 cursor-pointer"
          >
            条文说明 {showExpl ? '▾' : '▸'}
          </button>
          {showExpl && (
            <div className="text-xs text-secondary-ink leading-relaxed whitespace-pre-wrap mt-1">
              {chunk.explanation}
            </div>
          )}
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

/**
 * 规范整本阅读：目录树（章→节→条）+ 全文连续滚动 + 定位高亮，
 * 在知末式整本阅读之上带强条/页码/说明/表格原图/引用复制。
 */
export function RegulationBookView({
  standardNo,
  initialClauseId,
  onClose,
  onOpenPdf
}: RegulationBookViewProps): React.JSX.Element {
  const [book, setBook] = useState<RegulationBookResult | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [keyword, setKeyword] = useState('')
  const [mandatoryOnly, setMandatoryOnly] = useState(false)
  const [activeCite, setActiveCite] = useState<string>('')
  const [flashCite, setFlashCite] = useState<string>('')
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const clauseEls = useRef(new Map<string, HTMLDivElement>())
  const treeEls = useRef(new Map<string, HTMLButtonElement>())
  const flashTimer = useRef<number | undefined>(undefined)

  useEffect(() => {
    let alive = true
    window.designAgent.regulations
      .book(standardNo)
      .then((res) => {
        if (!alive) return
        setBook(res)
        if (!res.ok) setError(res.error ?? '读取整本规范失败')
      })
      .catch((err: unknown) => {
        if (alive) setError(err instanceof Error ? err.message : String(err))
      })
    return () => {
      alive = false
    }
  }, [standardNo])

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const visible = useMemo(() => {
    if (!book) return []
    const q = keyword.trim().toLowerCase()
    return book.clauses.filter((c) => {
      if (mandatoryOnly && !c.isMandatory) return false
      if (q && !`${c.clauseId} ${c.text}`.toLowerCase().includes(q)) return false
      return true
    })
  }, [book, keyword, mandatoryOnly])

  const tree = useMemo(
    () => (book ? buildTree({ ...book, clauses: visible }) : []),
    [book, visible]
  )

  const locate = (cite: string): void => {
    const el = clauseEls.current.get(cite)
    if (!el) return
    el.scrollIntoView({ behavior: 'smooth', block: 'start' })
    setActiveCite(cite)
    setFlashCite(cite)
    window.clearTimeout(flashTimer.current)
    flashTimer.current = window.setTimeout(() => setFlashCite(''), 1800)
  }

  // 初始定位
  useEffect(() => {
    if (!book || !initialClauseId) return
    const target = book.clauses.find((c) => c.clauseId === initialClauseId)
    if (target) {
      const t = window.setTimeout(() => locate(target.cite), 80)
      return () => window.clearTimeout(t)
    }
    return undefined
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [book, initialClauseId])

  // 滚动监听：正文滚到哪条，目录树同步高亮
  useEffect(() => {
    const root = scrollRef.current
    if (!root || !book) return undefined
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            const cite = (entry.target as HTMLElement).dataset.cite
            if (cite) setActiveCite(cite)
          }
        }
      },
      { root, rootMargin: '-8% 0px -80% 0px' }
    )
    for (const el of clauseEls.current.values()) observer.observe(el)
    return () => observer.disconnect()
  }, [book, visible])

  useEffect(() => {
    if (!activeCite) return
    treeEls.current.get(activeCite)?.scrollIntoView({ block: 'nearest' })
  }, [activeCite])

  const mandatoryCount = book?.clauses.filter((c) => c.isMandatory).length ?? 0

  const renderTreeClause = (chunk: RegulationChunk): React.JSX.Element => (
    <button
      key={chunk.cite}
      ref={(el) => {
        if (el) treeEls.current.set(chunk.cite, el)
        else treeEls.current.delete(chunk.cite)
      }}
      type="button"
      onClick={() => locate(chunk.cite)}
      className={clsx(
        'w-full text-left px-2 py-1 rounded text-xs flex items-center gap-1.5 cursor-pointer',
        activeCite === chunk.cite
          ? 'bg-amber-100 text-ink font-medium'
          : 'text-secondary-ink hover:bg-surface-hover'
      )}
    >
      <span className="font-mono shrink-0">{chunk.clauseId}</span>
      {chunk.isMandatory && <span className="w-1.5 h-1.5 rounded-full bg-rose-500 shrink-0" />}
      <span className="truncate text-subtle-ink">{chunk.text.replace(/\s+/g, ' ').slice(0, 18)}</span>
    </button>
  )

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4"
      onClick={onClose}
    >
      <div
        className="da-modal-enter rounded-modal bg-surface border border-line shadow-modal overflow-hidden flex flex-col max-w-6xl w-full h-[92vh]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3 px-5 py-3.5 border-b border-line bg-surface-muted/70">
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-emerald-700">
              <BookOpen className="w-3.5 h-3.5" />
              <span>整本阅读</span>
            </div>
            <div className="text-sm font-semibold text-ink mt-0.5 truncate">
              {book
                ? `${book.standardNo}《${book.standardName || '未命名标准'}》`
                : standardNo}
            </div>
            {book && (
              <div className="text-[11px] text-muted-ink mt-0.5">
                共 {book.clauses.length} 条 · 强条 {mandatoryCount} 条
                {visible.length !== book.clauses.length ? ` · 当前显示 ${visible.length} 条` : ''}
              </div>
            )}
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-subtle-ink absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                value={keyword}
                onChange={(e) => setKeyword(e.target.value)}
                placeholder="条号或关键词"
                className="w-44 pl-8 pr-2.5 py-1.5 rounded-lg border border-line bg-surface text-xs outline-none focus:border-brand"
              />
            </div>
            <button
              type="button"
              onClick={() => setMandatoryOnly((v) => !v)}
              className={clsx(
                'px-2.5 py-1.5 rounded-lg border text-xs cursor-pointer',
                mandatoryOnly
                  ? 'border-rose-300 bg-rose-50 text-rose-700'
                  : 'border-line bg-surface text-secondary-ink hover:bg-surface-hover'
              )}
            >
              只看强条
            </button>
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-lg text-muted-ink hover:text-ink hover:bg-surface-hover cursor-pointer transition-colors"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {!book && !error && (
          <div className="flex-1 flex items-center justify-center gap-2 text-sm text-muted-ink">
            <LoaderCircle className="w-4 h-4 animate-spin" />
            <span>正在读取整本规范…</span>
          </div>
        )}
        {error && (
          <div className="m-5 rounded-lg px-3 py-2 border border-rose-200 bg-rose-50 text-rose-800 text-sm">
            读取失败：{error}
          </div>
        )}
        {book && (
          <div className="flex-1 min-h-0 flex">
            <nav className="w-64 shrink-0 border-r border-line overflow-y-auto px-2 py-3 space-y-2 bg-surface-muted/40">
              {tree.map((chapter) => (
                <div key={chapter.id}>
                  <div className="px-2 py-1 text-xs font-semibold text-ink">
                    {chapter.id} {chapter.title}
                  </div>
                  {chapter.clauses.map(renderTreeClause)}
                  {chapter.sections.map((section) => (
                    <div key={section.id} className="ml-2">
                      <div className="px-2 py-1 text-[11px] font-medium text-muted-ink">
                        {section.id} {section.title}
                      </div>
                      {section.clauses.map(renderTreeClause)}
                    </div>
                  ))}
                </div>
              ))}
              {tree.length === 0 && (
                <div className="text-xs text-subtle-ink px-2 py-4">没有匹配的条文</div>
              )}
            </nav>
            <div ref={scrollRef} className="flex-1 min-h-0 overflow-y-auto px-5 py-4 space-y-2.5">
              {tree.map((chapter) => (
                <React.Fragment key={chapter.id}>
                  <h2 className="text-sm font-bold text-ink pt-2">
                    {chapter.id} {chapter.title}
                  </h2>
                  {chapter.clauses.map((chunk) => (
                    <BookClause
                      key={chunk.cite}
                      chunk={chunk}
                      flash={flashCite === chunk.cite}
                      registerRef={(cite, el) => {
                        if (el) clauseEls.current.set(cite, el)
                        else clauseEls.current.delete(cite)
                      }}
                      onOpenPdf={onOpenPdf}
                    />
                  ))}
                  {chapter.sections.map((section) => (
                    <React.Fragment key={section.id}>
                      <h3 className="text-[13px] font-semibold text-secondary-ink pt-2">
                        {section.id} {section.title}
                      </h3>
                      {section.clauses.map((chunk) => (
                        <BookClause
                          key={chunk.cite}
                          chunk={chunk}
                          flash={flashCite === chunk.cite}
                          registerRef={(cite, el) => {
                            if (el) clauseEls.current.set(cite, el)
                            else clauseEls.current.delete(cite)
                          }}
                          onOpenPdf={onOpenPdf}
                        />
                      ))}
                    </React.Fragment>
                  ))}
                </React.Fragment>
              ))}
              {visible.length === 0 && (
                <div className="text-sm text-subtle-ink py-8 text-center">没有匹配的条文</div>
              )}
            </div>
          </div>
        )}

        <div className="px-5 py-2.5 border-t border-line bg-surface-muted/70 text-xs text-subtle-ink">
          原文来自本地语料；正式结论以现行规范为准。
        </div>
      </div>
    </div>
  )
}
