import React, { useEffect, useMemo, useState } from 'react'
import { AlertTriangle, CheckCircle2, ChevronDown, ChevronUp, LoaderCircle, X, XCircle } from 'lucide-react'
import type { JobRecord } from '@shared/jobs'

/** 终态任务在 Dock 里保留的时长：足够看到结果，又不长期占位 */
const RECENT_MS = 10 * 60 * 1000
const MAX_ROWS = 6

/**
 * 后台任务坞（JobDock）：统一展示任务账本里的长任务（索引重建 / 校准构建 / 模型下载…），
 * 运行中显示当前阶段与进度、提供停止按钮；结束的任务短暂保留结果，失败原因可直接看到。
 */
export function JobDock(): React.JSX.Element | null {
  const [jobs, setJobs] = useState<JobRecord[]>([])
  const [collapsed, setCollapsed] = useState(false)
  const [hiddenIds, setHiddenIds] = useState<Set<string>>(new Set())

  useEffect(() => {
    let alive = true
    void window.designAgent.jobs
      .list()
      .then((list) => {
        if (alive) setJobs(list)
      })
      .catch(() => {})
    const off = window.designAgent.jobs.onChanged((list) => setJobs(list))
    return () => {
      alive = false
      off()
    }
  }, [])

  const visible = useMemo(() => {
    const now = Date.now()
    return jobs
      .filter((job) => {
        if (hiddenIds.has(job.id)) return false
        if (job.status === 'running' || job.status === 'pending') return true
        return Boolean(job.finishedAt && now - job.finishedAt < RECENT_MS)
      })
      .slice(0, MAX_ROWS)
  }, [jobs, hiddenIds])

  if (visible.length === 0) return null

  const activeCount = visible.filter((j) => j.status === 'running' || j.status === 'pending').length

  return (
    <div className="fixed left-3 bottom-3 z-40 w-80 max-w-[calc(100vw-24px)] rounded-card border border-line bg-surface/95 shadow-modal backdrop-blur-md text-xs">
      <div className="flex items-center gap-2 px-3 py-1.5 border-b border-line">
        {activeCount > 0 ? (
          <LoaderCircle className="w-3.5 h-3.5 text-brand animate-spin shrink-0" />
        ) : (
          <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
        )}
        <span className="font-medium text-secondary-ink flex-1">
          后台任务{activeCount > 0 ? `（${activeCount} 个进行中）` : ''}
        </span>
        <button
          type="button"
          onClick={() => setCollapsed((v) => !v)}
          className="p-0.5 rounded text-muted-ink hover:text-ink hover:bg-surface-hover cursor-pointer"
          title={collapsed ? '展开' : '收起'}
        >
          {collapsed ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
        </button>
      </div>
      {!collapsed && (
        <div className="max-h-64 overflow-y-auto divide-y divide-line">
          {visible.map((job) => {
            const running = job.status === 'running' || job.status === 'pending'
            const failed = job.status === 'failed' || job.status === 'interrupted'
            return (
              <div key={job.id} className="px-3 py-1.5 space-y-1">
                <div className="flex items-center gap-1.5">
                  {running ? (
                    <LoaderCircle className="w-3 h-3 text-brand animate-spin shrink-0" />
                  ) : failed ? (
                    <AlertTriangle className="w-3 h-3 text-amber-600 shrink-0" />
                  ) : job.status === 'cancelled' ? (
                    <XCircle className="w-3 h-3 text-subtle-ink shrink-0" />
                  ) : (
                    <CheckCircle2 className="w-3 h-3 text-emerald-600 shrink-0" />
                  )}
                  <span className="font-medium text-secondary-ink truncate flex-1">{job.title}</span>
                  {running && job.cancellable && (
                    <button
                      type="button"
                      onClick={() => void window.designAgent.jobs.cancel(job.id)}
                      className="px-1.5 py-0.5 rounded border border-rose-300 text-rose-600 hover:bg-rose-50 cursor-pointer shrink-0"
                      title="取消这个任务"
                    >
                      停止
                    </button>
                  )}
                  {!running && (
                    <button
                      type="button"
                      onClick={() =>
                        setHiddenIds((prev) => {
                          const next = new Set(prev)
                          next.add(job.id)
                          return next
                        })
                      }
                      className="p-0.5 rounded text-subtle-ink hover:text-ink cursor-pointer shrink-0"
                      title="从列表移除"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  )}
                </div>
                <div className="text-[11px] text-muted-ink truncate" title={job.error ?? job.step}>
                  {job.error
                    ? `失败：${job.error}`
                    : job.status === 'cancelled'
                      ? '已取消'
                      : job.status === 'interrupted'
                        ? '上次退出时未完成'
                        : job.step ?? (job.status === 'succeeded' ? '已完成' : '进行中…')}
                </div>
                {running && typeof job.progress === 'number' && (
                  <div className="h-1 overflow-hidden rounded-full bg-surface-hover">
                    <div
                      className="h-full bg-brand transition-[width]"
                      style={{ width: `${Math.max(0, Math.min(100, job.progress))}%` }}
                    />
                  </div>
                )}
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
