import React from 'react'
import { ShieldAlert } from 'lucide-react'
import type { AgentDecision, AgentToolAction } from '@shared/protocol'
import { Button } from './ui/Button'

interface InterruptCardProps {
  message: string
  delta?: string
  actions: AgentToolAction[]
  onDecide: (decision: AgentDecision) => void
}

/** 100% 对齐原版 TaskDetail/InterruptCard/index.tsx：拒绝 / 允许 / 始终允许 */
export const InterruptCard: React.FC<InterruptCardProps> = ({
  message,
  delta,
  actions,
  onDecide
}) => {
  const label = message || actions[0]?.name || '该操作'

  return (
    <div className="px-4 pb-2.5">
      <div className="rounded-xl border border-amber-200 bg-amber-50/70 shadow-sm px-4 py-3">
        <div className="flex items-center gap-2 mb-2">
          <span className="w-2 h-2 rounded-full bg-amber-500 animate-pulse" aria-hidden="true" />
          <ShieldAlert className="w-4 h-4 text-amber-600" />
          <span className="text-xs font-semibold text-ink">允许智能体执行？</span>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3">
          <div
            className="min-w-0 flex-1 flex items-center gap-2 text-xs bg-surface/90 border border-amber-200/80 rounded-lg px-3 py-2"
            title={delta ? `${label} ${delta}` : label}
          >
            <span className="font-semibold text-secondary-ink shrink-0">{label}</span>
            {delta && (
              <span className="font-mono text-muted-ink truncate">{delta}</span>
            )}
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <Button
              variant="secondary"
              size="sm"
              onClick={() => onDecide({ type: 'reject', message: '用户拒绝了该操作' })}
            >
              拒绝
            </Button>
            <Button
              variant="dark"
              size="sm"
              onClick={() => onDecide({ type: 'approve', scope: 'once' })}
            >
              允许
            </Button>
            <Button
              variant="primary"
              size="sm"
              onClick={() => onDecide({ type: 'approve', scope: 'all' })}
              title="批准本次操作并将全局权限切换为自动允许"
            >
              始终允许
            </Button>
          </div>
        </div>
      </div>
    </div>
  )
}
