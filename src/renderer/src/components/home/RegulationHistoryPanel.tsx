import React from 'react'
import type { RegulationScope } from '@shared/protocol'
import {
  clearRegulationHistory,
  readRegulationHistory,
  type RegulationHistoryEntry
} from '../../regulationHistory'

const REG_SCOPE_LABEL: Record<RegulationScope, string> = {
  comprehensive: '综合',
  retrieve: '规范检索',
  qa: 'AI问答'
}

/** 最近查询：只记录问题与入口，点击回填输入框，不缓存回答正文 */
export const RegulationHistoryPanel: React.FC<{
  onPick: (question: string, scope: RegulationScope) => void
}> = ({ onPick }) => {
  const [items, setItems] = React.useState<RegulationHistoryEntry[]>(() => readRegulationHistory())
  if (items.length === 0) return null
  return (
    <div className="rounded-card border border-line bg-surface p-4 space-y-2 shadow-2xs">
      <div className="flex items-center justify-between">
        <span className="text-[14px] font-semibold text-ink">最近查询</span>
        <button
          type="button"
          onClick={() => {
            clearRegulationHistory()
            setItems([])
          }}
          className="text-xs text-muted-ink hover:text-rose-600 cursor-pointer transition-colors"
        >
          清空
        </button>
      </div>
      <div className="space-y-1">
        {items.slice(0, 8).map((item) => (
          <button
            key={item.id}
            type="button"
            onClick={() => onPick(item.question, item.scope)}
            className="w-full flex items-center gap-2 px-2 py-1.5 rounded-lg text-left hover:bg-surface-hover transition-colors cursor-pointer"
          >
            <span className="shrink-0 px-1.5 py-0.5 rounded bg-brand-soft text-brand text-[11px]">
              {REG_SCOPE_LABEL[item.scope]}
            </span>
            <span className="truncate text-xs text-ink">{item.question}</span>
            <span className="ml-auto shrink-0 text-[11px] text-subtle-ink">
              {new Date(item.createdAt).toLocaleDateString('zh-CN')}
            </span>
          </button>
        ))}
      </div>
    </div>
  )
}
