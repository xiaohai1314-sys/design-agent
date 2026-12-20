import { useCallback, useEffect, useState } from 'react'
import { AlertTriangle, CheckCircle2, FolderOpen, HardDrive, RefreshCw, Trash2 } from 'lucide-react'
import type { StorageEntryInfo, StorageSummary } from '@shared/ipc'
import { Button } from '../ui/Button'
import { confirmInApp } from '../canvas/canvasConfirm'

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 B'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`
}

const KIND_LABEL: Record<StorageEntryInfo['kind'], string> = {
  cache: '缓存',
  data: '数据',
  logs: '日志'
}

const KIND_CLASS: Record<StorageEntryInfo['kind'], string> = {
  cache: 'bg-amber-50 text-amber-700 border-amber-200',
  data: 'bg-surface-hover text-secondary-ink border-line',
  logs: 'bg-sky-50 text-sky-700 border-sky-200'
}

/** 设置 → 存储与缓存：查看 userData 各目录占用，仅白名单内的缓存/日志可一键清理 */
export function StorageTab(): React.JSX.Element {
  const [summary, setSummary] = useState<StorageSummary | null>(null)
  const [loading, setLoading] = useState(true)
  const [clearingId, setClearingId] = useState<string | null>(null)
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null)

  const refresh = useCallback(async (): Promise<void> => {
    setLoading(true)
    try {
      const next = await window.designAgent.storage.summary()
      setSummary(next)
    } catch (err) {
      setMessage({ kind: 'error', text: `读取存储占用失败：${err instanceof Error ? err.message : String(err)}` })
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void refresh()
  }, [refresh])

  const handleClear = async (entry: StorageEntryInfo): Promise<void> => {
    if (!entry.clearable || clearingId) return
    const ok = await confirmInApp({
      title: `清理「${entry.label}」？`,
      message: `将删除 ${formatBytes(entry.sizeBytes)}（${entry.fileCount} 个文件）。\n只会清理可重建的缓存/日志，不影响任务、画布与设置数据。`,
      confirmText: '清理'
    })
    if (!ok) return
    setClearingId(entry.id)
    setMessage(null)
    try {
      const res = await window.designAgent.storage.clear(entry.id)
      if (res.ok) {
        setMessage({ kind: 'ok', text: `已清理「${entry.label}」，释放 ${formatBytes(res.freedBytes ?? 0)}` })
      } else {
        setMessage({ kind: 'error', text: `清理「${entry.label}」失败：${res.error ?? '未知错误'}` })
      }
    } catch (err) {
      setMessage({ kind: 'error', text: `清理「${entry.label}」失败：${err instanceof Error ? err.message : String(err)}` })
    } finally {
      setClearingId(null)
      await refresh()
    }
  }

  const entries = summary?.entries ?? []
  const cacheEntries = entries.filter((e) => e.kind !== 'data')
  const dataEntries = entries.filter((e) => e.kind === 'data')
  const clearableBytes = cacheEntries.filter((e) => e.clearable).reduce((s, e) => s + e.sizeBytes, 0)

  return (
    <div className="flex-1 p-6 space-y-4 overflow-y-auto text-[13px]">
      <div className="flex items-start gap-3 p-4 rounded-card border border-line bg-surface-muted/50">
        <HardDrive className="w-5 h-5 mt-0.5 text-brand shrink-0" />
        <div className="flex-1 min-w-0">
          <div className="font-semibold text-ink">存储与缓存管理</div>
          <div className="text-xs text-muted-ink mt-0.5 break-all">
            数据目录：<span className="font-mono">{summary?.userDataDir ?? '读取中…'}</span>
          </div>
          <div className="text-xs text-secondary-ink mt-1.5">
            当前共占用 <span className="font-semibold tabular-nums">{formatBytes(summary?.totalBytes ?? 0)}</span>
            ，其中可安全清理的缓存与日志约{' '}
            <span className="font-semibold tabular-nums">{formatBytes(clearableBytes)}</span>。
            任务记录、画布、工作区与设置等数据目录只展示占用，不提供一键清理。
          </div>
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          <Button
            variant="secondary"
            size="sm"
            disabled={!summary}
            onClick={() => summary && void window.designAgent.shell.openPath(summary.userDataDir)}
          >
            <FolderOpen className="w-3.5 h-3.5" />
            打开目录
          </Button>
          <Button variant="secondary" size="sm" disabled={loading} onClick={() => void refresh()}>
            <RefreshCw className={loading ? 'w-3.5 h-3.5 animate-spin' : 'w-3.5 h-3.5'} />
            {loading ? '扫描中…' : '重新扫描'}
          </Button>
        </div>
      </div>

      {message && (
        <div
          className={
            message.kind === 'ok'
              ? 'flex items-center gap-1.5 text-xs text-emerald-700'
              : 'flex items-center gap-1.5 text-xs text-rose-600'
          }
        >
          {message.kind === 'ok' ? (
            <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
          ) : (
            <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
          )}
          <span className="break-all">{message.text}</span>
        </div>
      )}

      <div className="space-y-2">
        <div className="text-xs font-semibold text-secondary-ink">可清理的缓存与日志</div>
        {cacheEntries.map((entry) => (
          <div
            key={entry.id}
            className="flex items-start gap-3 p-3 rounded-card border border-line bg-surface"
          >
            <div className="flex-1 min-w-0">
              <div className="flex items-center gap-1.5 flex-wrap">
                <span className="font-medium text-ink">{entry.label}</span>
                <span className={['text-[11px] px-1.5 py-px rounded border', KIND_CLASS[entry.kind]].join(' ')}>
                  {KIND_LABEL[entry.kind]}
                </span>
                {!entry.exists && <span className="text-[11px] text-subtle-ink">尚未生成</span>}
              </div>
              <div className="text-xs text-muted-ink mt-0.5">{entry.description}</div>
              <div className="text-[11px] text-subtle-ink mt-1 font-mono break-all">{entry.path}</div>
            </div>
            <div className="text-right shrink-0">
              <div className="text-sm font-semibold text-ink tabular-nums">{formatBytes(entry.sizeBytes)}</div>
              <div className="text-[11px] text-muted-ink tabular-nums">{entry.fileCount} 个文件</div>
            </div>
            <Button
              variant="secondary"
              size="sm"
              disabled={
                !entry.clearable ||
                !entry.exists ||
                (entry.sizeBytes === 0 && entry.fileCount === 0) ||
                clearingId !== null
              }
              onClick={() => void handleClear(entry)}
              className="shrink-0"
              title={entry.clearable ? '清理该目录' : '该项不支持清理'}
            >
              <Trash2 className="w-3.5 h-3.5" />
              {clearingId === entry.id ? '清理中…' : '清理'}
            </Button>
          </div>
        ))}
        {!loading && cacheEntries.length === 0 && (
          <div className="text-xs text-muted-ink">没有可展示的缓存目录。</div>
        )}
      </div>

      <div className="space-y-2">
        <div className="text-xs font-semibold text-secondary-ink">数据目录（仅展示，不提供一键清理）</div>
        {dataEntries.map((entry) => (
          <div
            key={entry.id}
            className="flex items-start gap-3 p-3 rounded-card border border-line bg-surface-muted/40"
          >
            <div className="flex-1 min-w-0">
              <div className="flex items-center gap-1.5 flex-wrap">
                <span className="font-medium text-ink">{entry.label}</span>
                <span className={['text-[11px] px-1.5 py-px rounded border', KIND_CLASS[entry.kind]].join(' ')}>
                  {KIND_LABEL[entry.kind]}
                </span>
                {!entry.exists && <span className="text-[11px] text-subtle-ink">尚未生成</span>}
              </div>
              <div className="text-xs text-muted-ink mt-0.5">{entry.description}</div>
              <div className="text-[11px] text-subtle-ink mt-1 font-mono break-all">{entry.path}</div>
            </div>
            <div className="text-right shrink-0">
              <div className="text-sm font-semibold text-ink tabular-nums">{formatBytes(entry.sizeBytes)}</div>
              <div className="text-[11px] text-muted-ink tabular-nums">{entry.fileCount} 个文件</div>
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}
