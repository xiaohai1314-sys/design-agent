import type { ReactNode } from 'react'
import { Activity, Image as ImageIcon, LoaderCircle } from 'lucide-react'
import clsx from 'clsx'
import type { ImageChannelTestLevel } from '@shared/protocol'
import type { ImageProbeState } from './types'

/** 图片渠道「探活 / 真实出图测试」按钮组。 */
export function ImageChannelTestButtons({
  probe,
  onProbe
}: {
  probe?: ImageProbeState
  onProbe: (level: ImageChannelTestLevel) => void
}): ReactNode {
  const testing = probe?.status === 'testing'
  return (
    <div className="flex items-center gap-2 flex-wrap">
      <button
        type="button"
        disabled={testing}
        onClick={() => onProbe('probe')}
        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-line-strong bg-surface text-secondary-ink hover:bg-surface-hover disabled:opacity-50 cursor-pointer"
      >
        {testing && probe.level === 'probe' ? (
          <LoaderCircle className="w-3.5 h-3.5 animate-spin text-brand" />
        ) : (
          <Activity className="w-3.5 h-3.5 text-brand" />
        )}
        <span>{testing && probe.level === 'probe' ? '测试中…' : '测试'}</span>
      </button>
      <button
        type="button"
        disabled={testing}
        onClick={() => onProbe('generate')}
        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-line-strong bg-surface text-secondary-ink hover:bg-surface-hover disabled:opacity-50 cursor-pointer"
      >
        {testing && probe.level === 'generate' ? (
          <LoaderCircle className="w-3.5 h-3.5 animate-spin text-brand" />
        ) : (
          <ImageIcon className="w-3.5 h-3.5 text-brand" />
        )}
        <span>{testing && probe.level === 'generate' ? '出图测试中…' : '真实出图测试'}</span>
      </button>
      <span className="text-xs text-subtle-ink">
        「测试」为免费探活；「真实出图测试」会实际生成一张图、消耗一次出图调用
      </span>
    </div>
  )
}

/** 图片渠道测试结果条。 */
export function ImageChannelProbeResult({ probe }: { probe?: ImageProbeState }): ReactNode {
  if (!probe || probe.status === 'testing') return null
  const levelLabel = probe.level === 'generate' ? '真实出图测试' : '探活'
  return (
    <div
      className={clsx(
        'rounded-lg px-3 py-2 text-xs border leading-relaxed',
        probe.status === 'ok'
          ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
          : probe.status === 'warn'
            ? 'bg-amber-50 border-amber-200 text-amber-800'
            : 'bg-rose-50 border-rose-200 text-rose-800'
      )}
    >
      {probe.status === 'ok'
        ? `✅ ${levelLabel}通过`
        : probe.status === 'warn'
          ? `⚠️ ${levelLabel}未完全通过`
          : `❌ ${levelLabel}失败`}
      {probe.latencyMs !== undefined ? ` (${probe.latencyMs}ms)` : ''}
      {probe.message ? `：${probe.message}` : ''}
    </div>
  )
}
