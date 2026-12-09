import { useEffect, useState } from 'react'
import { Download, LoaderCircle, RefreshCw, Sparkles } from 'lucide-react'
import clsx from 'clsx'
import type { RegulationSemanticStatus } from '@shared/ipc'
import { formatCorpusDate } from './corpusFormat'

const mb = (bytes: number): string => `${(bytes / 1024 / 1024).toFixed(1)}MB`

/**
 * 规范语义索引：下载本地中文嵌入模型，并给 SQLite 索引补一份向量侧车。
 * 两者就绪后，规范检索从纯 BM25 升级为 BM25 + 向量 RRF 融合。
 */
export const SemanticIndexCard: React.FC = () => {
  const [status, setStatus] = useState<RegulationSemanticStatus | null>(null)
  const [busy, setBusy] = useState<'download' | 'build' | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [mirror, setMirror] = useState(false)

  const refresh = async (): Promise<void> => {
    try {
      setStatus(await window.designAgent.regulations.semanticStatus())
    } catch (err) {
      setMessage(err instanceof Error ? err.message : String(err))
    }
  }

  useEffect(() => {
    void refresh()
  }, [])

  const downloading = Boolean(status?.downloading)
  const building = Boolean(status?.building)
  useEffect(() => {
    if (!downloading && !building) return
    const id = window.setInterval(() => void refresh(), 1200)
    return () => window.clearInterval(id)
  }, [downloading, building])

  const download = async (): Promise<void> => {
    setBusy('download')
    setMessage(null)
    try {
      const res = await window.designAgent.regulations.semanticDownload(mirror)
      if (!res.ok) setMessage(res.error ?? '语义模型下载失败')
    } finally {
      setBusy(null)
      await refresh()
    }
  }

  const build = async (): Promise<void> => {
    setBusy('build')
    setMessage(null)
    try {
      const res = await window.designAgent.regulations.semanticBuild()
      if (!res.ok) setMessage(res.error ?? '语义索引构建失败')
      else setMessage(`已更新 ${res.count} 条（新嵌入 ${res.embedded}，复用 ${res.reused}）`)
    } finally {
      setBusy(null)
      await refresh()
    }
  }

  const modelReady = status?.modelReady ?? false
  const index = status?.index
  const disabled = busy !== null || downloading || building

  return (
    <div className="rounded-xl border border-line p-3.5 space-y-2">
      <div className="flex items-start justify-between gap-3">
        <div>
          <div className="font-semibold text-ink flex items-center gap-1.5">
            <Sparkles className="w-3.5 h-3.5 text-brand" />
            语义检索（混合检索）
          </div>
          <div className="text-xs text-subtle-ink mt-0.5">
            本地中文向量模型 + SQLite BM25 双路召回，按名次融合。模型约 24MB，下载后完全离线；未启用时保持纯 BM25。
          </div>
        </div>
        <span
          className={clsx(
            'shrink-0 px-1.5 py-0.5 rounded text-[10px] border',
            modelReady && index?.ready
              ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
              : 'bg-amber-50 border-amber-200 text-amber-800'
          )}
        >
          {modelReady && index?.ready ? '已启用' : modelReady ? '待建索引' : '未下载模型'}
        </span>
      </div>

      <div className="text-xs text-secondary-ink space-y-1">
        <div>
          模型：{modelReady ? '已就绪' : '未下载'}
          {status?.modelDir ? <span className="text-subtle-ink"> · {status.modelDir}</span> : null}
        </div>
        <div>
          索引：
          {index?.ready
            ? `${index.count} 条${index.builtAt ? ` · ${formatCorpusDate(index.builtAt)}` : ''}`
            : '尚未建立'}
        </div>
        {status?.downloading && (
          <div className="text-brand">
            正在下载 {status.downloading.file}：{mb(status.downloading.downloadedBytes)} /{' '}
            {mb(status.downloading.totalBytes)}
          </div>
        )}
        {status?.building && (
          <div className="text-brand">
            正在构建：{status.building.phase} {status.building.done}/{status.building.total}
          </div>
        )}
        {message && <div className="text-rose-600">{message}</div>}
        {!message && status?.error && <div className="text-rose-600">{status.error}</div>}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        {!modelReady ? (
          <>
            <button
              type="button"
              onClick={() => void download()}
              disabled={disabled}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-line bg-surface text-secondary-ink hover:bg-surface-hover disabled:opacity-50 cursor-pointer"
            >
              {busy === 'download' || downloading ? (
                <LoaderCircle className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Download className="w-3.5 h-3.5" />
              )}
              <span>下载语义模型</span>
            </button>
            <label className="inline-flex items-center gap-1.5 text-xs text-subtle-ink cursor-pointer">
              <input
                type="checkbox"
                checked={mirror}
                onChange={(e) => setMirror(e.target.checked)}
                className="w-3.5 h-3.5 rounded accent-[#1F4E5F]"
              />
              使用 hf-mirror 镜像（国内）
            </label>
          </>
        ) : (
          <button
            type="button"
            onClick={() => void build()}
            disabled={disabled}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-line bg-surface text-secondary-ink hover:bg-surface-hover disabled:opacity-50 cursor-pointer"
          >
            {busy === 'build' || building ? (
              <LoaderCircle className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <RefreshCw className="w-3.5 h-3.5" />
            )}
            <span>{index?.ready ? '增量更新语义索引' : '建立语义索引'}</span>
          </button>
        )}
      </div>
    </div>
  )
}
