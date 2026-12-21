import React, { useEffect, useMemo, useState } from 'react'
import {
  AlertTriangle,
  BookOpen,
  BookOpenCheck,
  ChevronLeft,
  ChevronRight,
  LayoutGrid,
  List,
  LoaderCircle,
  RefreshCw,
  Search
} from 'lucide-react'
import clsx from 'clsx'
import type { RegulationDocumentRow, RegulationLoadWarning } from '@shared/ipc'
import { REGULATION_LOAD_WARNING_LABEL } from '@shared/regulationLoadDiagnostics'
import { RegulationBookView } from './RegulationBookView'

type Kind = 'all' | 'gb' | 'industry' | 'local' | 'other'
type StatusKey = 'all' | 'current' | 'superseded' | 'repealed'
type SortKey = 'title' | 'code' | 'pages' | 'mtime'

const KIND_LABEL: Record<Kind, string> = {
  all: '全部类型',
  gb: '国家标准',
  industry: '行业标准',
  local: '地方标准',
  other: '其他'
}

const STATUS_LABEL: Record<StatusKey, string> = {
  all: '全部状态',
  current: '现行',
  superseded: '已替代 / 部分替代',
  repealed: '已废止'
}

const SORT_LABEL: Record<SortKey, string> = {
  title: '按名称',
  code: '按编号',
  pages: '按页/条数',
  mtime: '按更新时间'
}

const PAGE_SIZE = 20

function kindOf(code: string): Exclude<Kind, 'all'> {
  const value = (code || '').toUpperCase().replace(/\s+/g, '')
  if (value.startsWith('GB')) return 'gb'
  if (value.startsWith('DB')) return 'local'
  if (/^(JGJ|CJJ|CECS|JG|CJ|TB|SL|JTG|JTS|HG|SH|YB)/.test(value)) return 'industry'
  return 'other'
}

function statusOf(row: RegulationDocumentRow): Exclude<StatusKey, 'all'> {
  const text = `${row.status} ${row.statusLabel}`
  if (text.includes('废止') || text.includes('repealed')) return 'repealed'
  if (text.includes('替代') || text.includes('superseded') || text.includes('旧版本')) return 'superseded'
  return 'current'
}

function formatDate(ms: number): string {
  if (!ms) return '—'
  const date = new Date(ms)
  if (Number.isNaN(date.getTime())) return '—'
  return date.toLocaleDateString('zh-CN')
}

function formatFileSize(bytes: number): string {
  if (!bytes) return '—'
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`
  return `${bytes} B`
}

const KIND_COVER: Record<Exclude<Kind, 'all'>, string> = {
  gb: 'from-emerald-700 to-emerald-500',
  industry: 'from-sky-700 to-sky-500',
  local: 'from-violet-700 to-violet-500',
  other: 'from-slate-600 to-slate-400'
}

function StandardCard({
  row,
  onOpenBook
}: {
  row: RegulationDocumentRow
  onOpenBook: (standardNo: string) => void
}): React.JSX.Element {
  const noText = row.indexStatus === 'scanned'
  const partial = row.indexStatus === 'partial'
  const meta: string[] = [`${row.pageCount} 条`]
  if (row.mandatoryCount) meta.push(`强条 ${row.mandatoryCount}`)
  if (row.explanationCount) meta.push(`说明 ${row.explanationCount}`)
  if (row.tableImageCount) meta.push(`表图 ${row.tableImageCount}`)
  return (
    <div
      data-reg-card={row.standardCode}
      className="rounded-xl border border-line bg-surface overflow-hidden flex flex-col hover:border-line-strong hover:shadow-sm transition-shadow cursor-pointer"
      onClick={() => row.standardCode && onOpenBook(row.standardCode)}
      title="整本阅读"
    >
      <div
        className={clsx(
          'h-24 px-4 py-3 bg-gradient-to-br text-white flex flex-col justify-between shrink-0',
          KIND_COVER[kindOf(row.standardCode)]
        )}
      >
        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px] opacity-90">{KIND_LABEL[kindOf(row.standardCode)]}</span>
          <StatusBadge row={row} />
        </div>
        <div className="font-mono font-bold text-lg leading-tight truncate">
          {row.standardCode || '—'}
        </div>
      </div>
      <div className="px-4 py-3 flex flex-col gap-1.5 flex-1">
        <div className="flex items-start gap-1.5">
          <span className="text-sm font-semibold text-ink leading-snug line-clamp-2 flex-1">
            {row.title || '未命名规范'}
          </span>
          {(noText || partial) && (
            <AlertTriangle className="w-3.5 h-3.5 text-amber-600 shrink-0 mt-0.5" />
          )}
        </div>
        {(noText || partial) && (
          <div className="text-[11px] text-amber-700">
            {row.warningText || (noText ? '无文本层，需转可搜索 PDF' : '部分页无文本层')}
          </div>
        )}
        <div className="text-xs text-secondary-ink">{meta.join(' · ')}</div>
        <div className="mt-auto pt-1.5 flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1">
            {(row.carriers ?? []).map((carrier) => (
              <span
                key={carrier}
                className="px-1.5 py-0.5 rounded bg-surface-muted border border-line text-[10px] font-mono text-muted-ink"
              >
                {carrier}
              </span>
            ))}
          </span>
          <span className="text-[11px] text-subtle-ink">
            {formatDate(row.fileMtime)} · {formatFileSize(row.fileSize)}
          </span>
        </div>
        <div className="flex items-center gap-1.5 pt-1">
          <span className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-emerald-50 border border-emerald-200 text-[11px] text-emerald-800">
            <BookOpen className="w-3 h-3" />
            整本阅读
          </span>
          <button
            type="button"
            title="打开语料文件"
            onClick={(e) => {
              e.stopPropagation()
              void window.designAgent.shell.openPath(row.filePath)
            }}
            className="px-2 py-1 rounded-lg border border-line bg-surface text-[11px] text-secondary-ink hover:bg-surface-hover cursor-pointer"
          >
            文件
          </button>
        </div>
      </div>
    </div>
  )
}

function StatusBadge({ row }: { row: RegulationDocumentRow }): React.JSX.Element {
  const status = statusOf(row)
  return (
    <span
      className={clsx(
        'shrink-0 px-1.5 py-0.5 rounded text-[11px] border',
        status === 'repealed'
          ? 'bg-rose-50 border-rose-200 text-rose-700'
          : status === 'superseded'
            ? 'bg-amber-50 border-amber-200 text-amber-800'
            : 'bg-emerald-50 border-emerald-200 text-emerald-800'
      )}
    >
      {row.statusLabel || row.status || '现行'}
    </span>
  )
}

/** 规范库列表：按类型 / 状态筛选、排序、分页，数据来自本地语料包清单 */
export function RegulationLibraryView({
  active,
  onBackToChat,
  onOpenPdf
}: {
  active: boolean
  onBackToChat: () => void
  onOpenPdf?: (path: string, page: number) => void
}): React.JSX.Element {
  const [bookStandardNo, setBookStandardNo] = useState<string | null>(null)
  const [rows, setRows] = useState<RegulationDocumentRow[]>([])
  const [warnings, setWarnings] = useState<RegulationLoadWarning[]>([])
  const [warningsOpen, setWarningsOpen] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [keyword, setKeyword] = useState('')
  const [kind, setKind] = useState<Kind>('all')
  const [status, setStatus] = useState<StatusKey>('all')
  const [sort, setSort] = useState<SortKey>('mtime')
  const [page, setPage] = useState(1)
  const [view, setView] = useState<'card' | 'list'>('card')

  const refresh = async (): Promise<void> => {
    setLoading(true)
    try {
      const res = await window.designAgent.regulations.listDocs()
      setRows(res.documents)
      setWarnings(res.warnings ?? [])
      setError(res.error ?? null)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    if (active) void refresh()
  }, [active])

  useEffect(() => {
    setPage(1)
  }, [keyword, kind, status, sort])

  const counts = useMemo(() => {
    const base = { all: rows.length, current: 0, superseded: 0, repealed: 0 }
    for (const row of rows) base[statusOf(row)] += 1
    return base
  }, [rows])

  const filtered = useMemo(() => {
    const query = keyword.trim().toLowerCase()
    const list = rows.filter((row) => {
      if (kind !== 'all' && kindOf(row.standardCode) !== kind) return false
      if (status !== 'all' && statusOf(row) !== status) return false
      if (query && !`${row.title} ${row.standardCode}`.toLowerCase().includes(query)) return false
      return true
    })
    const direction = sort === 'title' || sort === 'code' ? 1 : -1
    return list.sort((a, b) => {
      switch (sort) {
        case 'title':
          return a.title.localeCompare(b.title, 'zh-CN')
        case 'code':
          return (a.standardCode || '').localeCompare(b.standardCode || '', 'zh-CN')
        case 'pages':
          return (a.pageCount - b.pageCount) * direction
        default:
          return (a.fileMtime - b.fileMtime) * direction
      }
    })
  }, [rows, keyword, kind, status, sort])

  const pageCount = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE))
  const currentPage = Math.min(page, pageCount)
  const pageRows = filtered.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE)

  return (
    <div className="flex-1 min-h-0 flex flex-col bg-surface">
      <div className="shrink-0 border-b border-line px-5 py-3 flex items-center justify-between gap-3">
        <div className="flex items-center gap-2 min-w-0">
          <BookOpenCheck className="w-4 h-4 text-brand shrink-0" />
          <div className="min-w-0">
            <div className="text-[14px] font-semibold text-ink">规范库</div>
            <div className="text-xs text-muted-ink">
              共 {counts.all} 本 · 现行 {counts.current} · 已替代 {counts.superseded} · 已废止 {counts.repealed}
            </div>
          </div>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => void refresh()}
            disabled={loading}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-line bg-surface text-xs text-secondary-ink hover:bg-surface-hover disabled:opacity-50 cursor-pointer"
          >
            <RefreshCw className={clsx('w-3.5 h-3.5', loading && 'animate-spin')} />
            <span>刷新</span>
          </button>
          <button
            type="button"
            onClick={onBackToChat}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-line bg-surface text-xs text-secondary-ink hover:bg-surface-hover cursor-pointer"
          >
            返回对话
          </button>
        </div>
      </div>

      {warnings.length > 0 && (
        <div className="shrink-0 border-b border-amber-200 bg-amber-50 px-5 py-2.5">
          <button
            type="button"
            onClick={() => setWarningsOpen((open) => !open)}
            className="flex items-center gap-1.5 text-xs font-medium text-amber-800 cursor-pointer"
            title={warningsOpen ? '收起未加载文件清单' : '展开未加载文件清单'}
          >
            <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
            <span>有 {warnings.length} 个文件未加载（已跳过，不计入规范库）</span>
            <span className="text-amber-700">{warningsOpen ? '收起' : '展开查看'}</span>
          </button>
          {warningsOpen && (
            <ul className="mt-1.5 space-y-1 text-xs text-amber-800">
              {warnings.map((warning) => (
                <li key={`${warning.file}-${warning.reason}`} className="flex flex-wrap gap-x-2">
                  <span className="font-mono break-all">{warning.file}</span>
                  <span>{REGULATION_LOAD_WARNING_LABEL[warning.reason]}</span>
                  {warning.detail && <span className="text-amber-700 break-all">{warning.detail}</span>}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      <div className="shrink-0 border-b border-line px-5 py-2.5 flex flex-wrap items-center gap-2">
        <div className="relative">
          <Search className="w-3.5 h-3.5 text-subtle-ink absolute left-2.5 top-1/2 -translate-y-1/2" />
          <input
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
            placeholder="搜索规范名称或编号"
            className="w-56 pl-8 pr-2.5 py-1.5 rounded-lg border border-line bg-surface text-xs outline-none focus:border-brand"
          />
        </div>
        <select
          value={kind}
          onChange={(e) => setKind(e.target.value as Kind)}
          className="px-2.5 py-1.5 rounded-lg border border-line bg-surface text-xs outline-none focus:border-brand"
        >
          {(Object.keys(KIND_LABEL) as Kind[]).map((key) => (
            <option key={key} value={key}>
              {KIND_LABEL[key]}
            </option>
          ))}
        </select>
        <select
          value={status}
          onChange={(e) => setStatus(e.target.value as StatusKey)}
          className="px-2.5 py-1.5 rounded-lg border border-line bg-surface text-xs outline-none focus:border-brand"
        >
          {(Object.keys(STATUS_LABEL) as StatusKey[]).map((key) => (
            <option key={key} value={key}>
              {STATUS_LABEL[key]}
            </option>
          ))}
        </select>
        <select
          value={sort}
          onChange={(e) => setSort(e.target.value as SortKey)}
          className="px-2.5 py-1.5 rounded-lg border border-line bg-surface text-xs outline-none focus:border-brand"
        >
          {(Object.keys(SORT_LABEL) as SortKey[]).map((key) => (
            <option key={key} value={key}>
              {SORT_LABEL[key]}
            </option>
          ))}
        </select>
        <span className="text-xs text-subtle-ink ml-auto">
          {filtered.length} 条结果
        </span>
        <span className="inline-flex rounded-lg border border-line overflow-hidden">
          <button
            type="button"
            title="卡片视图"
            onClick={() => setView('card')}
            className={clsx(
              'px-2 py-1.5 cursor-pointer',
              view === 'card' ? 'bg-surface-muted text-ink' : 'bg-surface text-muted-ink hover:bg-surface-hover'
            )}
          >
            <LayoutGrid className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            title="列表视图"
            onClick={() => setView('list')}
            className={clsx(
              'px-2 py-1.5 cursor-pointer',
              view === 'list' ? 'bg-surface-muted text-ink' : 'bg-surface text-muted-ink hover:bg-surface-hover'
            )}
          >
            <List className="w-3.5 h-3.5" />
          </button>
        </span>
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto px-5 py-3">
        {loading && rows.length === 0 ? (
          <div className="flex items-center gap-2 text-sm text-muted-ink py-8">
            <LoaderCircle className="w-4 h-4 animate-spin" />
            <span>正在读取规范库…</span>
          </div>
        ) : error ? (
          <div className="rounded-lg px-3 py-2 border border-rose-200 bg-rose-50 text-rose-800 text-sm">
            读取失败：{error}
          </div>
        ) : rows.length === 0 ? (
          <div className="rounded-xl border border-line bg-surface-muted/40 px-4 py-8 text-center text-sm text-muted-ink leading-relaxed">
            规范库目录里还没有语料包。把整理好的语料包（.json / 含 corpus-data 的 .html / .md）放进「设置 → 本地规范知识库」指定的目录即可。
          </div>
        ) : filtered.length === 0 ? (
          <div className="py-8 text-center text-sm text-subtle-ink">没有匹配的规范</div>
        ) : view === 'card' ? (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3">
            {pageRows.map((row) => (
              <StandardCard key={row.filePath} row={row} onOpenBook={setBookStandardNo} />
            ))}
          </div>
        ) : (
          <div className="rounded-xl border border-line overflow-hidden">
            <table className="w-full text-xs">
              <thead className="bg-surface-muted/70 text-muted-ink">
                <tr>
                  <th className="text-left font-medium px-3 py-2">规范名称</th>
                  <th className="text-left font-medium px-3 py-2 w-36">编号</th>
                  <th className="text-left font-medium px-3 py-2 w-28">状态</th>
                  <th className="text-right font-medium px-3 py-2 w-20">页/条</th>
                  <th className="text-right font-medium px-3 py-2 w-28">更新</th>
                  <th className="text-right font-medium px-3 py-2 w-24">大小</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line/70">
                {pageRows.map((row) => {
                  const noText = row.indexStatus === 'scanned'
                  const partial = row.indexStatus === 'partial'
                  return (
                    <tr
                      key={row.filePath}
                      className="hover:bg-surface-hover/60 cursor-pointer"
                      onClick={() => row.standardCode && setBookStandardNo(row.standardCode)}
                      title={row.warningText || '整本阅读'}
                    >
                      <td className="px-3 py-2">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span className="truncate text-ink font-medium">{row.title || '未命名规范'}</span>
                          {(noText || partial) && (
                            <AlertTriangle className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                          )}
                        </div>
                        {(noText || partial) && (
                          <div className="text-[11px] text-amber-700 truncate">
                            {row.warningText || (noText ? '无文本层，需转可搜索 PDF' : '部分页无文本层')}
                          </div>
                        )}
                      </td>
                      <td className="px-3 py-2 font-mono text-secondary-ink">{row.standardCode || '—'}</td>
                      <td className="px-3 py-2">
                        <StatusBadge row={row} />
                      </td>
                      <td className="px-3 py-2 text-right tabular-nums text-secondary-ink">{row.pageCount}</td>
                      <td className="px-3 py-2 text-right text-secondary-ink">{formatDate(row.fileMtime)}</td>
                      <td className="px-3 py-2 text-right text-subtle-ink">
                        <span className="inline-flex items-center gap-2">
                          <span>{formatFileSize(row.fileSize)}</span>
                          <button
                            type="button"
                            title="打开语料文件"
                            onClick={(e) => {
                              e.stopPropagation()
                              void window.designAgent.shell.openPath(row.filePath)
                            }}
                            className="px-1.5 py-0.5 rounded border border-line bg-surface text-[11px] text-secondary-ink hover:bg-surface-hover cursor-pointer"
                          >
                            文件
                          </button>
                        </span>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {bookStandardNo && (
        <RegulationBookView
          standardNo={bookStandardNo}
          onClose={() => setBookStandardNo(null)}
          onOpenPdf={onOpenPdf}
        />
      )}

      <div className="shrink-0 border-t border-line px-5 py-2.5 flex items-center justify-between text-xs text-muted-ink">
        <span>
          第 {currentPage} / {pageCount} 页
        </span>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            disabled={currentPage <= 1}
            onClick={() => setPage((p) => Math.max(1, p - 1))}
            className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-line bg-surface hover:bg-surface-hover disabled:opacity-40 cursor-pointer"
          >
            <ChevronLeft className="w-3.5 h-3.5" />
            <span>上一页</span>
          </button>
          <button
            type="button"
            disabled={currentPage >= pageCount}
            onClick={() => setPage((p) => Math.min(pageCount, p + 1))}
            className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-line bg-surface hover:bg-surface-hover disabled:opacity-40 cursor-pointer"
          >
            <span>下一页</span>
            <ChevronRight className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>
    </div>
  )
}
