import React, { useEffect, useState } from 'react'
import { Box, Eye } from 'lucide-react'
import clsx from 'clsx'
import { resolveClashGlbPath } from '@shared/clashReport'

interface ClashCheckPanelProps {
  filePath: string
  title?: string
  onSelectPreview: (path: string, title: string) => void
}

interface ClashIssue {
  id?: string
  pair?: string
  level?: string
  message?: string
  overlap_m3?: number
  components?: string[]
  view?: { label?: string; level?: string; center?: number[] }
  diff_status?: string
}

interface ClashReport {
  schema?: string
  ok?: boolean
  glb?: string
  component_count?: number
  rules?: string[]
  issues?: ClashIssue[]
  errors?: string[]
  summary?: { total?: number; by_pair?: Record<string, number>; by_level?: Record<string, number> }
  diff?: {
    new?: ClashIssue[]
    existing?: ClashIssue[]
    resolved?: ClashIssue[]
    unverified?: (ClashIssue & { unverified_reason?: string })[]
    counts?: Record<string, number>
  }
}

const DIFF_STYLE: Record<string, string> = {
  new: 'bg-rose-100 text-rose-700',
  existing: 'bg-amber-100 text-amber-700',
  resolved: 'bg-emerald-100 text-emerald-700',
  unverified: 'bg-slate-200 text-slate-700'
}

const DIFF_LABEL: Record<string, string> = {
  new: '新增',
  existing: '仍存在',
  resolved: '已消除',
  unverified: '无法复核'
}

function fileName(path: string): string {
  return path.split(/[\\/]/).pop() || path
}

/**
 * 跨专业碰撞检查结果面板：显示碰撞清单、复检差异，并可一键打开同目录的 3D 碰撞白模。
 * 数据来自 clash_check.py 的 clash-check.json；点击构件即可在 3D 预览中回查碰撞。
 */
export function ClashCheckPanel({ filePath, title, onSelectPreview }: ClashCheckPanelProps): React.JSX.Element {
  const [report, setReport] = useState<ClashReport | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    let alive = true
    const load = async (): Promise<void> => {
      setLoading(true)
      setError(null)
      setReport(null)
      try {
        const res = await window.designAgent.files.readPreview(filePath)
        if (res.kind !== 'text' || !res.content) throw new Error('读不到碰撞检查结果（不是文本或文件为空）')
        const json = JSON.parse(res.content) as ClashReport
        if (!alive) return
        setReport(json)
      } catch (err) {
        if (alive) setError(err instanceof Error ? err.message : String(err))
      } finally {
        if (alive) setLoading(false)
      }
    }
    void load()
    return () => {
      alive = false
    }
  }, [filePath])

  if (loading) return <div className="p-6 text-xs text-subtle-ink text-center">正在读取碰撞检查结果…</div>
  if (error || !report) {
    return <div className="p-6 text-xs text-rose-600 text-center">{error || '碰撞检查结果为空'}</div>
  }

  const issues = report.issues ?? []
  const diff = report.diff
  const unverifiedIssues = diff?.unverified ?? []
  const glbPath = resolveClashGlbPath(filePath, report)
  const summary = report.summary ?? {}

  return (
    <div className="flex-1 min-h-0 flex flex-col bg-surface rounded-xl border border-line overflow-hidden">
      <div className="shrink-0 px-3 py-2.5 border-b border-line bg-surface-muted flex items-center justify-between gap-2 flex-wrap">
        <div className="min-w-0">
          <div className="text-xs font-semibold text-ink truncate">{title || fileName(filePath)}</div>
          <div className="text-[11px] text-muted-ink">
            构件 {report.component_count ?? 0} 个 · 碰撞 {summary.total ?? issues.length} 处
            {report.rules?.length ? ` · 配对 ${report.rules.join(' / ')}` : ''}
          </div>
        </div>
        <button
          type="button"
          onClick={() => onSelectPreview(glbPath, fileName(glbPath))}
          className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-brand text-white text-xs font-medium hover:bg-brand-hover cursor-pointer shrink-0"
        >
          <Box className="w-3.5 h-3.5" />
          <span>3D 查看碰撞</span>
        </button>
      </div>

      <div className="flex-1 min-h-0 overflow-auto p-3 space-y-3 text-xs">
        {report.errors?.length ? (
          <div className="rounded-lg border border-rose-200 bg-rose-50 p-2.5 text-rose-700 space-y-1">
            {report.errors.map((item) => (
              <div key={item}>{item}</div>
            ))}
          </div>
        ) : null}

        {diff && (
          <div className="flex items-center gap-2 flex-wrap">
            {(['new', 'existing', 'resolved', 'unverified'] as const).map((key) => (
              <span key={key} className={clsx('px-2 py-0.5 rounded-full text-[11px] font-medium', DIFF_STYLE[key])}>
                {DIFF_LABEL[key]} {diff.counts?.[key] ?? diff[key]?.length ?? 0}
              </span>
            ))}
          </div>
        )}

        {issues.length === 0 && unverifiedIssues.length === 0 ? (
          <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-emerald-700">
            未发现跨专业碰撞。
          </div>
        ) : issues.length === 0 ? (
          <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-slate-700">
            本次检查未发现新碰撞，但有 {unverifiedIssues.length} 项上次碰撞无法复核，不能视为已消除。
          </div>
        ) : (
          <div className="space-y-2">
            {issues.map((issue, index) => (
              <div key={issue.id ?? `${issue.pair}-${index}`} className="rounded-lg border border-line bg-surface-muted/60 p-2.5 space-y-1">
                <div className="flex items-center gap-1.5 flex-wrap">
                  <span className="px-1.5 py-0.5 rounded bg-rose-100 text-rose-700 text-[10px] font-semibold">
                    {issue.pair ?? '碰撞'}
                  </span>
                  <span className="px-1.5 py-0.5 rounded bg-surface border border-line text-[10px] text-muted-ink">
                    {issue.level ?? '未标注楼层'}
                  </span>
                  {issue.diff_status && (
                    <span className={clsx('px-1.5 py-0.5 rounded text-[10px]', DIFF_STYLE[issue.diff_status] ?? 'bg-surface-hover')}>
                      {DIFF_LABEL[issue.diff_status] ?? issue.diff_status}
                    </span>
                  )}
                  {typeof issue.overlap_m3 === 'number' && (
                    <span className="text-subtle-ink">重叠 {issue.overlap_m3}m³</span>
                  )}
                </div>
                <div className="text-secondary-ink leading-relaxed">{issue.message ?? issue.id}</div>
                {issue.view?.label && (
                  <div className="flex items-center gap-1 text-subtle-ink">
                    <Eye className="w-3 h-3 shrink-0" />
                    <span className="break-all">{issue.view.label}</span>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}

        {unverifiedIssues.length > 0 && (
          <div className="rounded-lg border border-slate-200 bg-slate-50 p-2.5 space-y-1.5">
            <div className="font-medium text-slate-700">无法复核的上次碰撞（不能视为已消除）</div>
            {unverifiedIssues.map((issue, index) => (
              <div key={`${issue.id ?? 'unverified'}-${index}`} className="rounded border border-slate-200 bg-white px-2 py-1 space-y-0.5">
                <div className="text-secondary-ink">{issue.message ?? issue.id}</div>
                {issue.unverified_reason && <div className="text-subtle-ink">{issue.unverified_reason}</div>}
              </div>
            ))}
          </div>
        )}

        <div className="text-[11px] text-subtle-ink leading-relaxed">
          点击「3D 查看碰撞」后，在 3D 预览中点击梁/风管/管线/洞口即可查看该构件的碰撞记录。
        </div>
      </div>
    </div>
  )
}
