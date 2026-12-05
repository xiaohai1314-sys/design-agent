import React from 'react'
import { Activity, AlertTriangle, X } from 'lucide-react'
import clsx from 'clsx'
import type { PersistedTurnItem } from '@shared/ipc'
import { buildRunSummary } from '../../taskSummary'

const fmtDuration = (ms: number): string => {
  if (ms <= 0) return '—'
  if (ms >= 60000) return `${Math.floor(ms / 60000)} 分 ${Math.round((ms % 60000) / 1000)} 秒`
  return `${(ms / 1000).toFixed(1)} 秒`
}

const fmtTokens = (n: number): string => (n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n))

/**
 * 任务运行摘要（黑匣子）面板：模型与调用、Token/耗时、实际命中渠道（含降级结果）、
 * 工具调用时间线与失败点。数据全部来自已持久化的回合，不改任何运行行为。
 */
export const TaskRunSummaryModal: React.FC<{
  open: boolean
  onClose: () => void
  turns: PersistedTurnItem[]
  taskTitle?: string
}> = ({ open, onClose, turns, taskTitle }) => {
  if (!open) return null
  const s = buildRunSummary(turns)

  return (
    <div className="fixed inset-0 z-[90] flex items-center justify-center bg-black/55 p-4" onPointerDown={onClose}>
      <div
        className="w-[min(720px,94vw)] max-h-[88vh] overflow-y-auto rounded-modal border border-line bg-surface shadow-modal"
        onPointerDown={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-2 px-4 py-3 border-b border-line sticky top-0 bg-surface z-10">
          <Activity className="w-4 h-4 text-brand" />
          <span className="text-sm font-semibold text-ink">运行摘要</span>
          {taskTitle && <span className="text-xs text-subtle-ink truncate">{taskTitle}</span>}
          <div className="flex-1" />
          <button
            type="button"
            onClick={onClose}
            title="关闭"
            className="p-1.5 rounded-control text-muted-ink hover:text-ink hover:bg-surface-hover cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-4 space-y-4">
          {/* 概览 */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
            {[
              { label: '回合', value: `${s.userTurnCount} 问 / ${s.assistantTurnCount} 答` },
              { label: '耗时', value: fmtDuration(s.totalDurationMs) },
              { label: 'Token', value: `${fmtTokens(s.tokens.total)}（入 ${fmtTokens(s.tokens.input)} · 出 ${fmtTokens(s.tokens.output)}）` },
              { label: '模型调用', value: `${s.tokens.modelCalls} 次` }
            ].map((item) => (
              <div key={item.label} className="rounded-card border border-line bg-surface-muted/50 px-3 py-2">
                <div className="text-[10.5px] text-subtle-ink">{item.label}</div>
                <div className="mt-0.5 text-[13px] font-semibold text-ink">{item.value}</div>
              </div>
            ))}
          </div>
          {(s.tokens.cacheRead > 0 || s.tokens.cacheCreation > 0) && (
            <div className="text-[11px] text-subtle-ink">
              缓存：读 {fmtTokens(s.tokens.cacheRead)} · 写 {fmtTokens(s.tokens.cacheCreation)}
            </div>
          )}
          {s.models.length > 0 && (
            <div className="flex items-center gap-1.5 flex-wrap text-[11px] text-muted-ink">
              <span className="text-subtle-ink">模型：</span>
              {s.models.map((m) => (
                <span key={m} className="px-1.5 py-0.5 rounded-chip bg-surface-hover border border-line/70 font-mono">
                  {m}
                </span>
              ))}
            </div>
          )}

          {/* 渠道命中 */}
          <section className="space-y-1.5">
            <div className="text-xs font-semibold text-ink">实际命中渠道</div>
            {s.channelHits.length === 0 ? (
              <div className="text-[11.5px] text-subtle-ink">本任务没有出图/改图/视频调用</div>
            ) : (
              <div className="flex items-center gap-1.5 flex-wrap">
                {s.channelHits.map((hit) => (
                  <span
                    key={`${hit.channelName}|${hit.model ?? ''}`}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-chip bg-brand-soft text-brand-deep text-[11.5px]"
                    title={hit.kinds.join(' / ')}
                  >
                    {hit.channelName}
                    {hit.model ? <span className="font-mono opacity-70">· {hit.model}</span> : null}
                    <span className="font-semibold">×{hit.count}</span>
                  </span>
                ))}
              </div>
            )}
          </section>

          {/* 工具时间线 */}
          <section className="space-y-1.5">
            <div className="text-xs font-semibold text-ink">
              工具调用时间线
              <span className="ml-2 font-normal text-subtle-ink">
                共 {s.tools.total} 次 · 成功 {s.tools.ok}
                {s.tools.failed > 0 ? ` · 失败 ${s.tools.failed}` : ''}
              </span>
            </div>
            {s.toolTimeline.length === 0 ? (
              <div className="text-[11.5px] text-subtle-ink">本任务没有工具调用</div>
            ) : (
              <div className="max-h-64 overflow-y-auto rounded-card border border-line divide-y divide-line/60">
                {s.toolTimeline.map((t, i) => (
                  <div key={`${t.turnNo}-${i}`} className="flex items-center gap-2 px-2.5 py-1.5 text-[11.5px]">
                    <span className="shrink-0 px-1.5 py-px rounded-full bg-surface-hover text-[10px] text-muted-ink">
                      第 {t.turnNo} 轮
                    </span>
                    <span className="font-mono text-ink truncate">{t.name}</span>
                    <span className="flex-1" />
                    {t.detail && <span className="text-subtle-ink truncate max-w-[40%]">{t.detail}</span>}
                    <span
                      className={clsx(
                        'shrink-0 w-1.5 h-1.5 rounded-full',
                        t.status === 'success'
                          ? 'bg-emerald-500'
                          : t.status === 'error'
                            ? 'bg-rose-500'
                            : 'bg-amber-400'
                      )}
                    />
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* 失败点 */}
          <section className="space-y-1.5">
            <div className="text-xs font-semibold text-ink">失败点</div>
            {s.failures.length === 0 ? (
              <div className="text-[11.5px] text-subtle-ink">无失败</div>
            ) : (
              <div className="space-y-1">
                {s.failures.map((f, i) => (
                  <div
                    key={i}
                    className="flex items-start gap-2 rounded-card border border-rose-200 bg-rose-50/80 px-2.5 py-1.5 text-[11.5px] text-rose-800"
                  >
                    <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                    <div className="min-w-0">
                      <span className="font-medium">{f.where}</span>
                      <span className="ml-1.5 break-words">{f.message}</span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  )
}
