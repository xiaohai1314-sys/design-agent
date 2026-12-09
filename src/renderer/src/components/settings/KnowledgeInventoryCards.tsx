import { useEffect, useState } from 'react'
import { RefreshCw, Search } from 'lucide-react'
import clsx from 'clsx'
import type { DocumentIndexSummaryEntry, RegulationDocumentRow } from '@shared/ipc'
import { formatCorpusDate } from './corpusFormat'

const InventoryRow: React.FC<{
  title: string
  sub: string
  hint?: string
  badge?: string
  tone?: 'ok' | 'warn'
}> = ({ title, sub, hint, badge, tone = 'ok' }) => (
  <div className="py-1.5 flex items-center justify-between gap-2">
    <div className="min-w-0">
      <div className="truncate text-ink">{title}</div>
      <div className="text-[11px] text-subtle-ink truncate">{sub}</div>
      {hint && <div className="text-[11px] text-amber-700 truncate" title={hint}>{hint}</div>}
    </div>
    {badge && (
      <span
        className={clsx(
          'shrink-0 px-1.5 py-0.5 rounded text-[10px] border',
          tone === 'warn'
            ? 'bg-amber-50 border-amber-200 text-amber-800'
            : 'bg-emerald-50 border-emerald-200 text-emerald-800'
        )}
      >
        {badge}
      </span>
    )}
  </div>
)

/** 已入库规范清单：标题/编号/页数/索引状态，支持按名称或编号过滤 */
export const RegulationInventoryCard: React.FC<{ folder: string }> = ({ folder }) => {
  const [rows, setRows] = useState<RegulationDocumentRow[]>([])
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [query, setQuery] = useState('')

  const refresh = async (): Promise<void> => {
    setLoading(true)
    try {
      const res = await window.designAgent.regulations.listDocs()
      setRows(res.documents)
      setError(res.error ?? null)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    void refresh()
    // 目录切换后清单来自新库；folder 作为依赖即可，不必轮询
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [folder])

  const keyword = query.trim().toLowerCase()
  const filtered = keyword
    ? rows.filter((row) => `${row.title} ${row.standardCode}`.toLowerCase().includes(keyword))
    : rows

  return (
    <div className="p-3.5 rounded-xl border border-line bg-surface space-y-2">
      <div className="flex items-center justify-between gap-2">
        <span className="font-medium text-secondary-ink">
          已入库规范 <span className="text-subtle-ink">({rows.length})</span>
        </span>
        <button
          type="button"
          onClick={() => void refresh()}
          disabled={loading}
          className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-line-strong text-secondary-ink hover:bg-surface-hover disabled:opacity-50 cursor-pointer"
        >
          <RefreshCw className={clsx('w-3 h-3', loading && 'animate-spin')} />
          <span>刷新</span>
        </button>
      </div>
      {rows.length > 0 && (
        <div className="relative">
          <Search className="w-3 h-3 text-subtle-ink absolute left-2 top-1/2 -translate-y-1/2" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索规范名称或编号"
            className="w-full pl-7 pr-2 py-1.5 rounded-lg border border-line bg-surface text-[12px] outline-none focus:border-brand"
          />
        </div>
      )}
      {loading && rows.length === 0 ? (
        <div className="text-subtle-ink py-1">读取中…</div>
      ) : error ? (
        <div className="text-rose-700 py-1">读取失败：{error}</div>
      ) : rows.length === 0 ? (
        <div className="text-subtle-ink py-1 leading-relaxed">
          规范库目录里还没有语料包。把整理好的语料包（.json / 含 corpus-data 的 .html / .md）放进「本地规范库目录」即可。
        </div>
      ) : (
        <div className="max-h-64 overflow-y-auto divide-y divide-line/60">
          {filtered.map((row) => {
            const noText = row.indexStatus === 'scanned'
            const partial = row.indexStatus === 'partial'
            return (
              <InventoryRow
                key={row.filePath}
                title={row.title}
                sub={`${row.standardCode || '—'} · ${row.pageCount} 条 · ${
                  noText ? '无文本层（需转可搜索 PDF）' : partial ? '部分页无文本层' : '已索引'
                }`}
                hint={row.warningText}
                badge={row.statusLabel || row.status}
                tone={noText || partial ? 'warn' : 'ok'}
              />
            )
          })}
          {filtered.length === 0 && <div className="py-2 text-subtle-ink">没有匹配的规范</div>}
        </div>
      )}
    </div>
  )
}

/** 文档知识库索引摘要：每文件 chunk 数与抽取失败/截断原因 */
export const DocumentIndexCard: React.FC<{ folder: string }> = ({ folder }) => {
  const [rows, setRows] = useState<DocumentIndexSummaryEntry[]>([])
  const [builtAt, setBuiltAt] = useState('')
  const [loading, setLoading] = useState(false)
  const [query, setQuery] = useState('')

  const refresh = async (): Promise<void> => {
    setLoading(true)
    try {
      const res = await window.designAgent.documents.indexSummary()
      setRows(res.files)
      setBuiltAt(res.builtAt)
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    void refresh()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [folder])

  const keyword = query.trim().toLowerCase()
  const filtered = keyword ? rows.filter((row) => row.file.toLowerCase().includes(keyword)) : rows
  const failed = rows.filter((row) => row.error).length

  return (
    <div className="p-3.5 rounded-xl border border-line bg-surface space-y-2">
      <div className="flex items-center justify-between gap-2">
        <span className="font-medium text-secondary-ink">
          文档索引 <span className="text-subtle-ink">({rows.length}{failed > 0 ? ` · ${failed} 个失败` : ''})</span>
        </span>
        <button
          type="button"
          onClick={() => void refresh()}
          disabled={loading}
          className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-line-strong text-secondary-ink hover:bg-surface-hover disabled:opacity-50 cursor-pointer"
        >
          <RefreshCw className={clsx('w-3 h-3', loading && 'animate-spin')} />
          <span>刷新</span>
        </button>
      </div>
      {builtAt && <div className="text-[11px] text-subtle-ink">最近构建：{formatCorpusDate(builtAt)}</div>}
      {rows.length > 0 && (
        <div className="relative">
          <Search className="w-3 h-3 text-subtle-ink absolute left-2 top-1/2 -translate-y-1/2" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索文件名"
            className="w-full pl-7 pr-2 py-1.5 rounded-lg border border-line bg-surface text-[12px] outline-none focus:border-brand"
          />
        </div>
      )}
      {loading && rows.length === 0 ? (
        <div className="text-subtle-ink py-1">读取中…</div>
      ) : rows.length === 0 ? (
        <div className="text-subtle-ink py-1 leading-relaxed">
          还没有索引；首次用 <code className="font-mono">search_documents</code> 检索时会抽取全文并生成索引。
        </div>
      ) : (
        <div className="max-h-64 overflow-y-auto divide-y divide-line/60">
          {filtered.map((row) => (
            <InventoryRow
              key={row.path}
              title={row.file}
              sub={row.error ?? row.truncated ?? `${row.chunks} 个片段`}
              badge={row.error ? '抽取失败' : row.truncated ? '不完整' : `${row.chunks} 段`}
              tone={row.error || row.truncated ? 'warn' : 'ok'}
            />
          ))}
          {filtered.length === 0 && <div className="py-2 text-subtle-ink">没有匹配的文件</div>}
        </div>
      )}
    </div>
  )
}
