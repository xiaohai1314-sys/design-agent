import React, { useEffect, useState } from 'react'
import { FileDown, Loader2, RefreshCw, Stethoscope, X } from 'lucide-react'
import type { DiagnosticEntry, LogsExportResult } from '@shared/ipc'
import { EmptyState, SkeletonLines } from './ui/EmptyState'
import { Button } from './ui/Button'
import { Badge } from './ui/Badge'

interface DiagnosticsModalProps {
  rootDir?: string
  onClose: () => void
}

/** 读取并展示运行时落盘的结构化错误诊断（.design-agent/diagnostics/errors.jsonl） */
export function DiagnosticsModal({ rootDir, onClose }: DiagnosticsModalProps): React.JSX.Element {
  const [entries, setEntries] = useState<DiagnosticEntry[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [tick, setTick] = useState(0)
  const [exporting, setExporting] = useState(false)
  const [exportResult, setExportResult] = useState<LogsExportResult | null>(null)

  useEffect(() => {
    let cancelled = false
    setError(null)
    window.designAgent.diagnostics
      .recent(rootDir)
      .then((res) => {
        if (!cancelled) setEntries(res.entries)
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err))
      })
    return () => {
      cancelled = true
    }
  }, [rootDir, tick])

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-[2px] p-4">
      <div className="da-modal-enter w-full max-w-2xl rounded-modal bg-surface border border-line shadow-modal overflow-hidden flex flex-col max-h-[82vh]">
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-line bg-surface-muted/60">
          <div className="flex items-center gap-2 text-[15px] font-semibold text-ink">
            <Stethoscope className="w-4 h-4 text-rose-500" />
            <span>错误诊断</span>
            <span className="text-xs font-normal text-muted-ink">
              最近 20 条 · {rootDir ? rootDir : '默认工作区'}
            </span>
          </div>
          <div className="flex items-center gap-1">
            <button
              type="button"
              disabled={exporting}
              onClick={() => {
                setExporting(true)
                setExportResult(null)
                window.designAgent.diagnostics
                  .exportBundle()
                  .then((res) => {
                    setExportResult(res)
                    setTick((t) => t + 1)
                  })
                  .catch((err: unknown) => {
                    setExportResult({ ok: false, error: err instanceof Error ? err.message : String(err) })
                  })
                  .finally(() => setExporting(false))
              }}
              title="打包主进程日志、运行时输出与各任务诊断，导出后在文件管理器中定位（随报障一并发回）"
              className="p-1.5 rounded-lg text-muted-ink hover:text-ink hover:bg-surface-hover cursor-pointer transition-colors disabled:opacity-40"
            >
              {exporting ? <Loader2 className="w-4 h-4 animate-spin" /> : <FileDown className="w-4 h-4" />}
            </button>
            <button
              type="button"
              onClick={() => setTick((t) => t + 1)}
              title="刷新"
              className="p-1.5 rounded-lg text-muted-ink hover:text-ink hover:bg-surface-hover cursor-pointer transition-colors"
            >
              <RefreshCw className="w-4 h-4" />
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

        <div className="flex-1 overflow-y-auto p-4 space-y-2.5 text-[13px] bg-canvas/40">
          {error && (
            <div className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-rose-700">
              读取失败：{error}
            </div>
          )}
          {entries === null && !error && (
            <div className="p-3">
              <SkeletonLines rows={4} />
            </div>
          )}
          {entries && entries.length === 0 && (
            <EmptyState
              compact
              icon={<Stethoscope className="w-4 h-4" />}
              title="暂无错误诊断记录"
              description="运行正常。工具报错时运行时会自动把结构化诊断写入工作区 .design-agent/diagnostics/。"
            />
          )}
          {entries?.map((entry, i) => (
            <div key={`${entry.at}-${i}`} className="rounded-xl border border-line bg-surface p-3.5 space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 min-w-0">
                  <Badge tone="danger" className="font-mono shrink-0">
                    {entry.code}
                  </Badge>
                  <span className="font-semibold text-ink truncate">{entry.title}</span>
                </div>
                <span className="text-xs text-muted-ink shrink-0">
                  {new Date(entry.at).toLocaleString()}
                </span>
              </div>
              <div className="text-secondary-ink leading-relaxed whitespace-pre-wrap break-words">
                {entry.message}
              </div>
              <div className="text-xs text-emerald-700 leading-relaxed">建议：{entry.hint}</div>
              {entry.tool && (
                <div className="text-xs text-muted-ink font-mono">工具：{entry.tool}</div>
              )}
            </div>
          ))}
        </div>

        {exportResult && (
          <div
            className={`px-5 py-2 border-t text-xs ${
              exportResult.ok
                ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                : 'border-rose-200 bg-rose-50 text-rose-700'
            }`}
          >
            {exportResult.ok
              ? `已导出 ${exportResult.fileCount ?? 0} 个文件到 ${exportResult.exportPath}，已在文件管理器中定位。`
              : `导出失败：${exportResult.error}`}
          </div>
        )}
        <div className="px-5 py-3 border-t border-line bg-surface-muted/60 flex justify-end">
          <Button variant="secondary" size="sm" onClick={onClose}>
            关闭
          </Button>
        </div>
      </div>
    </div>
  )
}
