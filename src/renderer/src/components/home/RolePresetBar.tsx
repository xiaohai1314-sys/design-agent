import React, { useState } from 'react'
import clsx from 'clsx'
import { Check, Sparkles, UserRound } from 'lucide-react'
import { ROLE_PRESETS, findRolePreset, type RolePreset } from '../../rolePresets'
import { useWorkspaceStore } from '../../store/useWorkspaceStore'

/**
 * 首页角色预设条（借鉴 Co-Worker「数字员工」，按本仓实现）：
 * 选中角色 = 切到角色对应模式 + 本会话每轮发送附带角色人设（personaPrompt → runtime 系统提示）。
 * 模型分工只做建议：点「应用建议」才按模型名匹配已有档案并写入当前档案的 subagentModel，
 * 匹配不到不改任何档案，只在本条内提示。
 */
export const RolePresetBar: React.FC<{
  /** 把角色开场白填入输入框（走 HomeView 既有的 onQuickPrompt 通道） */
  onUseStarter?: (text: string) => void
}> = ({ onUseStarter }) => {
  const activeRoleId = useWorkspaceStore((s) => s.activeRoleId)
  const setActiveRole = useWorkspaceStore((s) => s.setActiveRole)
  const setComposerMode = useWorkspaceStore((s) => s.setComposerMode)
  const modelSettings = useWorkspaceStore((s) => s.modelSettings)
  const saveModelSettings = useWorkspaceStore((s) => s.saveModelSettings)
  const [feedback, setFeedback] = useState<string | null>(null)

  const active = findRolePreset(activeRoleId)

  const pick = (role: RolePreset): void => {
    setFeedback(null)
    if (activeRoleId === role.id) {
      setActiveRole(null)
      return
    }
    setActiveRole(role.id)
    setComposerMode(role.mode)
  }

  /** 按建议模型名匹配已有档案（先精确、后子串，均不区分大小写），命中才写当前档案 subagentModel */
  const applySuggestion = async (role: RolePreset): Promise<void> => {
    const suggestion = role.suggestedSubagentModel
    if (!suggestion) return
    if (!modelSettings || modelSettings.profiles.length === 0) {
      setFeedback('尚未配置任何模型档案，先在设置里配置模型后再应用建议。')
      return
    }
    const needle = suggestion.toLowerCase()
    const hit =
      modelSettings.profiles.find((p) => p.model.toLowerCase() === needle) ??
      modelSettings.profiles.find((p) => p.model.toLowerCase().includes(needle))
    if (!hit) {
      setFeedback(`你的档案里没有名字含「${suggestion}」的模型，未做任何修改；可先在设置中添加对应模型档案。`)
      return
    }
    const current =
      modelSettings.profiles.find((p) => p.id === modelSettings.activeProfileId) ??
      modelSettings.profiles[0]
    if (current.subagentModel === hit.model) {
      setFeedback(`当前档案「${current.label}」的子智能体模型已是 ${hit.model}，无需修改。`)
      return
    }
    await saveModelSettings({
      ...modelSettings,
      profiles: modelSettings.profiles.map((p) =>
        p.id === current.id ? { ...p, subagentModel: hit.model } : p
      )
    })
    setFeedback(`已把当前档案「${current.label}」的子智能体模型设为 ${hit.model}（来自档案「${hit.label}」）。`)
  }

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-center gap-1.5 flex-wrap">
        <span className="inline-flex items-center gap-1 text-xs text-subtle-ink pr-1">
          <UserRound className="w-3.5 h-3.5" />
          角色
        </span>
        {ROLE_PRESETS.map((role) => {
          const Icon = role.icon
          const isActive = activeRoleId === role.id
          return (
            <button
              key={role.id}
              type="button"
              onClick={() => pick(role)}
              title={role.summary}
              className={clsx(
                'inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs border transition-all cursor-pointer',
                isActive
                  ? 'bg-brand text-white border-brand font-semibold shadow-2xs'
                  : 'bg-surface border-line text-secondary-ink hover:text-ink hover:border-brand-border'
              )}
            >
              <Icon className="w-3.5 h-3.5" />
              <span>{role.label}</span>
            </button>
          )
        })}
      </div>

      {active && (
        <div className="rounded-card border border-brand-border bg-brand-soft/40 px-4 py-3 text-left space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[13px] font-semibold text-ink">{active.label}</span>
            <span className="text-[11px] text-subtle-ink">{active.placeholder}</span>
          </div>
          <p className="text-xs text-secondary-ink leading-relaxed">{active.summary}</p>
          <p className="text-xs text-muted-ink leading-relaxed">
            <Sparkles className="w-3 h-3 inline mr-1 -mt-0.5" />
            {active.modelStrategy}
          </p>
          <div className="flex items-center gap-2 flex-wrap pt-0.5">
            {active.starterPrompt && onUseStarter && (
              <button
                type="button"
                onClick={() => onUseStarter(active.starterPrompt!)}
                className="px-2.5 py-1 rounded-chip bg-surface border border-brand-border text-xs text-brand font-medium hover:bg-brand hover:text-white transition-colors cursor-pointer"
              >
                填入开场白
              </button>
            )}
            {active.suggestedSubagentModel && (
              <button
                type="button"
                onClick={() => void applySuggestion(active)}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-chip bg-surface border border-line text-xs text-secondary-ink hover:text-ink transition-colors cursor-pointer"
                title="按建议模型名匹配已有档案，写入当前档案的子智能体模型"
              >
                <Check className="w-3 h-3" />
                应用子模型建议（{active.suggestedSubagentModel}）
              </button>
            )}
            {feedback && <span className="text-[11px] text-muted-ink">{feedback}</span>}
          </div>
        </div>
      )}
    </div>
  )
}
