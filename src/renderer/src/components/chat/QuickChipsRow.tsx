import React from 'react'
import { Zap } from 'lucide-react'
import { quickChipsForMode } from '../../quickChips'
import type { ComposerMode } from '../../store/useWorkspaceStore'

/**
 * 输入框上方的快速工具芯片行：高频场景一点即激活（参数在激活后的 FunctionToolChips 里就地下拉），
 * 不必打开工具箱表单。当前场景已激活时本行隐藏，避免两排芯片叠在一起。
 */
export const QuickChipsRow: React.FC<{
  composerMode: ComposerMode
  hasActivePreset: boolean
  disabled: boolean
  onPick: (chipId: string) => void
}> = ({ composerMode, hasActivePreset, disabled, onPick }) => {
  if (hasActivePreset) return null
  const chips = quickChipsForMode(composerMode)
  if (chips.length === 0) return null

  return (
    <div className="flex items-center gap-1.5 flex-wrap pb-1">
      <Zap className="w-3 h-3 text-brand/60 shrink-0" />
      {chips.map((chip) => (
        <button
          key={chip.id}
          type="button"
          disabled={disabled}
          title={chip.desc}
          onClick={() => onPick(chip.id)}
          className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg border border-line bg-surface text-xs text-secondary-ink hover:border-brand-border hover:text-brand hover:bg-brand-soft cursor-pointer transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
        >
          <span>{chip.title}</span>
        </button>
      ))}
    </div>
  )
}
