import React, { useEffect, useState } from 'react'
import { RefreshCw, Stethoscope, X } from 'lucide-react'
import type { DiagnosticEntry } from '@shared/ipc'

interface DiagnosticsModalProps {
  rootDir?: string
  onClose: () => void
}

/** 读取并展示运行时落盘的结构化错误诊断（.design-agent/diagnostics/errors.jsonl） */
export function DiagnosticsModal({ rootDir, onClose }: DiagnosticsModalProps): React.JSX.Element {
  const [entries, setEntries] = useState<DiagnosticEntry[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [tick, setTick] = useState(0)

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
      <div className="w-full max-w-2xl rounded-2xl bg-white border border-zinc-200 shadow-2xl overflow-hidden flex flex-col max-h-[82vh]">
        <div className="flex items-center justify-between px-5 py-3 border-b border-zinc-200">
          <div className="flex items-center gap-2 text-sm font-semibold text-zinc-900">
            <Stethoscope className="w-4 h-4 text-rose-500" />
            <span>错误诊断</span>
            <span className="text-[11px] font-normal text-zinc-400">
              最近 20 条 · {rootDir ? rootDir : '默认工作区'}
            </span>
          </div>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => setTick((t) => t + 1)}
              title="刷新"
              className="p-1.5 rounded-lg text-zinc-500 hover:bg-zinc-100 cursor-pointer"
            >
              <RefreshCw className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-lg text-zinc-500 hover:bg-zinc-100 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-4 space-y-2.5 text-xs">
          {error && (
            <div className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-rose-700">
              读取失败：{error}
            </div>
          )}
          {entries === null && !error && <div className="text-zinc-400">读取中…</div>}
          {entries && entries.length === 0 && (
            <div className="text-zinc-400">
              暂无诊断记录。工具报错时运行时会把结构化诊断写入工作区{' '}
              <code className="font-mono">.design-agent/diagnostics/</code>。
            </div>
          )}
          {entries?.map((entry, i) => (
            <div key={`${entry.at}-${i}`} className="rounded-xl border border-zinc-200 bg-white p-3 space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 min-w-0">
                  <span className="px-1.5 py-0.5 rounded bg-rose-50 text-rose-700 font-mono text-[10.5px] shrink-0">
                    {entry.code}
                  </span>
                  <span className="font-semibold text-zinc-900 truncate">{entry.title}</span>
                </div>
                <span className="text-[10.5px] text-zinc-400 shrink-0">
                  {new Date(entry.at).toLocaleString()}
                </span>
              </div>
              <div className="text-zinc-600 leading-relaxed whitespace-pre-wrap break-words">
                {entry.message}
              </div>
              <div className="text-[11px] text-emerald-700 leading-relaxed">建议：{entry.hint}</div>
              {entry.tool && (
                <div className="text-[10.5px] text-zinc-400 font-mono">工具：{entry.tool}</div>
              )}
            </div>
          ))}
        </div>

        <div className="px-5 py-3 border-t border-zinc-200 bg-zinc-50 flex justify-end">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-1.5 rounded-lg text-xs font-medium border border-zinc-300 bg-white text-zinc-700 hover:bg-zinc-100 cursor-pointer"
          >
            关闭
          </button>
        </div>
      </div>
    </div>
  )
}
