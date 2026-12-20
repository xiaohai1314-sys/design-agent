import React, { useEffect, useState } from 'react'
import { Download, FileText, RefreshCw, X } from 'lucide-react'
import type { UpdateState } from '@shared/protocol'
import { useWorkspaceStore } from '../store/useWorkspaceStore'

function mb(bytes?: number): string {
  if (!bytes) return ''
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

function speed(bytesPerSecond?: number): string {
  if (!bytesPerSecond) return ''
  return `${(bytesPerSecond / 1024 / 1024).toFixed(1)} MB/s`
}

function ReleaseNotes({ notes }: { notes?: string }): React.JSX.Element | null {
  const [open, setOpen] = useState(false)
  if (!notes?.trim()) return null
  return (
    <div className="border-b border-line bg-surface-muted px-4 py-1.5 text-xs text-secondary-ink">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="inline-flex items-center gap-1 cursor-pointer hover:text-ink"
      >
        <FileText className="w-3 h-3" />
        更新说明{open ? '（收起）' : ''}
      </button>
      {open && (
        <pre className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap font-sans text-[11px] text-muted-ink">
          {notes.trim()}
        </pre>
      )}
    </div>
  )
}

/**
 * 顶部更新提示条：有新版本 → 用户点下载 → 进度 → 重启安装。
 * 不做后台静默下载，安装包几百 MB，得让用户知道。
 */
export function UpdateBanner(): React.JSX.Element | null {
  const [state, setState] = useState<UpdateState | null>(null)
  const [dismissedVersion, setDismissedVersion] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [notesOpen, setNotesOpen] = useState(false)
  // 重启会中断正在运行的回合：安装前必须让用户知道
  const taskRunning = useWorkspaceStore((s) =>
    s.activeTaskId ? Boolean(s.slices[s.activeTaskId]?.running) : false
  )
  // 后台长任务（索引重建 / 模型下载 / 校准等）不挂在对话回合上，单独统计
  const [activeJobs, setActiveJobs] = useState(0)

  useEffect(() => {
    let alive = true
    const apply = (jobs: import('@shared/jobs').JobRecord[]): void => {
      if (alive) {
        setActiveJobs(jobs.filter((j) => j.status === 'running' || j.status === 'pending').length)
      }
    }
    void window.designAgent.jobs.list().then(apply)
    const off = window.designAgent.jobs.onChanged(apply)
    return () => {
      alive = false
      off()
    }
  }, [])

  useEffect(() => {
    let alive = true
    void window.designAgent.updates.getState().then((s) => {
      if (alive && s) setState(s)
    })
    const off = window.designAgent.updates.onChanged((s) => setState(s))
    return () => {
      alive = false
      off()
    }
  }, [])

  if (!state) return null
  const { status, version } = state
  const shown =
    status === 'available' || status === 'downloading' || status === 'downloaded' || status === 'error'
  if (!shown) return null
  if (status === 'available' && version && dismissedVersion === version) return null

  const run = async (fn: () => Promise<unknown>): Promise<void> => {
    setBusy(true)
    try {
      await fn()
    } finally {
      setBusy(false)
    }
  }

  const close = (): void => {
    if (status === 'available' && version) setDismissedVersion(version)
    else setState({ ...state, status: 'idle' })
  }

  if (status === 'available') {
    return (
      <>
        <div className="flex items-center gap-3 border-b border-brand-border bg-brand-soft px-4 py-2 text-xs text-brand-deep">
          <Download className="w-3.5 h-3.5 shrink-0" />
          <span className="flex-1">
            有新版本 <span className="font-semibold">v{version}</span>，下载完成后重启即可生效。
          </span>
          <button
            type="button"
            disabled={busy}
            onClick={() => void run(() => window.designAgent.updates.download())}
            className="cursor-pointer rounded-lg bg-shade-strong px-3 py-1 text-white disabled:opacity-50"
          >
            下载
          </button>
          <button
            type="button"
            onClick={close}
            className="cursor-pointer text-brand hover:text-brand-deep"
            title="忽略这个版本"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
        <ReleaseNotes notes={state.releaseNotes} />
      </>
    )
  }

  if (status === 'downloading') {
    const percent = Math.max(0, Math.min(100, state.percent ?? 0))
    const attempt = state.retryAttempt ?? 1
    const maxAttempts = state.maxAttempts ?? 3
    return (
      <div className="flex items-center gap-3 border-b border-brand-border bg-brand-soft px-4 py-2 text-xs text-brand-deep">
        <Download className="w-3.5 h-3.5 shrink-0" />
        {state.retrying ? (
          <>
            <span className="shrink-0">
              下载 v{version} 中断，{Math.round(percent)}% 处将在稍后自动重试
              {maxAttempts > 1 ? `（第 ${attempt}/${maxAttempts} 次）` : ''}
            </span>
            <span className="min-w-0 flex-1 truncate text-brand" title={state.errorHint ?? state.lastError}>
              {state.errorHint ?? state.lastError ?? '网络波动，正在等待重试…'}
            </span>
          </>
        ) : (
          <>
            <span className="shrink-0">
              正在下载 v{version} {percent.toFixed(0)}%
              {attempt > 1 && maxAttempts > 1 ? `（第 ${attempt}/${maxAttempts} 次尝试）` : ''}
            </span>
            <div className="h-1 min-w-0 flex-1 overflow-hidden rounded-full bg-brand-soft-hover">
              <div className="h-full bg-brand transition-[width]" style={{ width: `${percent}%` }} />
            </div>
            <span className="shrink-0 tabular-nums text-brand">
              {mb(state.transferred)}
              {state.total ? ` / ${mb(state.total)}` : ''} {speed(state.bytesPerSecond)}
            </span>
          </>
        )}
        <button
          type="button"
          disabled={busy}
          onClick={() => void run(() => window.designAgent.updates.cancelDownload())}
          className="shrink-0 cursor-pointer rounded-lg border border-brand-border px-2.5 py-1 text-brand-deep hover:bg-brand-soft-hover disabled:opacity-50"
        >
          取消下载
        </button>
      </div>
    )
  }

  if (status === 'downloaded') {
    const hints: string[] = []
    if (taskRunning) hints.push('当前有任务正在运行')
    if (activeJobs > 0) hints.push(`还有 ${activeJobs} 个后台任务进行中`)
    const installHint = hints.length > 0 ? `（${hints.join('，')}，重启会中断）` : ''
    return (
      <>
        <div className="flex items-center gap-3 border-b border-emerald-200 bg-emerald-50 px-4 py-2 text-xs text-emerald-900">
          <RefreshCw className="w-3.5 h-3.5 shrink-0" />
          <span className="flex-1">
            新版本 <span className="font-semibold">v{version}</span> 已下载，重启后生效。
            {installHint && <span className="ml-1 text-emerald-700">{installHint}</span>}
          </span>
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              if (
                taskRunning &&
                !window.confirm(
                  '当前有任务正在运行，立即重启会中断本轮生成（已完成的内容会保留）。仍要重启安装吗？'
                )
              ) {
                return
              }
              void run(async () => {
                let res = await window.designAgent.updates.install()
                if (!res.ok && res.reason === 'active-jobs') {
                  const n = res.activeJobs ?? 0
                  if (
                    !window.confirm(
                      `还有 ${n} 个后台任务进行中（索引重建 / 模型下载 / 校准等），重启会中断它们。仍要重启安装吗？`
                    )
                  ) {
                    return
                  }
                  res = await window.designAgent.updates.install({ force: true })
                }
              })
            }}
            className="cursor-pointer rounded-lg bg-shade-strong px-3 py-1 text-white disabled:opacity-50"
          >
            立即重启
          </button>
          <button
            type="button"
            onClick={close}
            className="cursor-pointer text-emerald-600 hover:text-emerald-900"
            title="下次退出时自动安装"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
        <ReleaseNotes notes={state.releaseNotes} />
      </>
    )
  }

  const downloadFailed = Boolean(version)
  return (
    <div className="flex items-center gap-3 border-b border-rose-200 bg-rose-50 px-4 py-2 text-xs text-rose-700">
      <span className="flex-1 min-w-0">
        {downloadFailed ? `下载 v${version} 失败` : '检查更新失败'}
        ：{state.errorHint ?? state.error ?? '未知错误'}
        {state.errorHint && state.error && (
          <span className="ml-1 text-rose-500" title={state.error}>
            （{state.error.length > 80 ? `${state.error.slice(0, 80)}…` : state.error}）
          </span>
        )}
      </span>
      <button
        type="button"
        disabled={busy}
        onClick={() =>
          void run(() =>
            downloadFailed ? window.designAgent.updates.download() : window.designAgent.updates.check()
          )
        }
        className="shrink-0 cursor-pointer rounded-lg border border-rose-300 px-3 py-1 hover:bg-rose-100 disabled:opacity-50"
      >
        {downloadFailed ? '重新下载' : '重试'}
      </button>
      <button
        type="button"
        onClick={close}
        className="shrink-0 cursor-pointer text-rose-500 hover:text-rose-800"
      >
        <X className="w-3.5 h-3.5" />
      </button>
    </div>
  )
}
