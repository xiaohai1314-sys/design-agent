import { useEffect, useState } from 'react'
import { AlertTriangle, CheckCircle2, Monitor, Moon, Pipette, Sun } from 'lucide-react'
import clsx from 'clsx'
import type { AppGeneralSettings, AppThemeMode, EyedropperShortcutState } from '@shared/ipc'
import type { UpdateState } from '@shared/protocol'
import { applyThemeMode } from '../../lib/theme'
import { Button } from '../ui/Button'

export interface DesktopTabProps {
  genDraft: AppGeneralSettings
  setGenDraft: (draft: AppGeneralSettings) => void
}

const THEME_OPTIONS: Array<{
  id: AppThemeMode
  label: string
  desc: string
  icon: typeof Sun
}> = [
  { id: 'light', label: '浅色 · 建筑暖纸', desc: '石墨青 + 暖纸白底', icon: Sun },
  { id: 'dark', label: '深色 · 暗夜石墨青', desc: '深岩灰底，夜间护眼', icon: Moon },
  { id: 'system', label: '跟随系统', desc: '自动同步 Windows 外观', icon: Monitor }
]

/** 设置 → 外观主题、桌面通知、托盘行为与版本更新 */
export function DesktopTab({ genDraft, setGenDraft }: DesktopTabProps): React.JSX.Element {
  const [update, setUpdate] = useState<UpdateState | null>(null)
  const [checking, setChecking] = useState(false)
  const [shortcutState, setShortcutState] = useState<EyedropperShortcutState | null>(null)

  useEffect(() => {
    let alive = true
    void window.designAgent.updates.getState().then((s) => {
      if (alive && s) setUpdate(s)
    })
    const off = window.designAgent.updates.onChanged((s) => setUpdate(s))
    return () => {
      alive = false
      off()
    }
  }, [])

  useEffect(() => {
    let alive = true
    void window.designAgent.eyedropper
      .getShortcutState()
      .then((s) => {
        if (alive && s) setShortcutState(s)
      })
      .catch(() => {
        // 读取失败时保留上一次状态，开关本身不受影响
      })
    return () => {
      alive = false
    }
  }, [genDraft.eyedropperShortcutEnabled])

  const checkNow = async (): Promise<void> => {
    setChecking(true)
    try {
      const s = await window.designAgent.updates.check()
      if (s) setUpdate(s)
    } finally {
      setChecking(false)
    }
  }

  const versionText = (): string => {
    if (!update) return '版本未知'
    if (update.status === 'disabled') return `v${update.currentVersion}（开发模式，不检查更新）`
    if (update.status === 'checking' || checking) return `v${update.currentVersion} · 正在检查…`
    if (update.status === 'up-to-date') return `v${update.currentVersion} · 已是最新版本`
    if (update.status === 'available' || update.status === 'downloading' || update.status === 'downloaded') {
      return `v${update.currentVersion} · 有新版本 v${update.version}`
    }
    if (update.status === 'error') return `v${update.currentVersion} · 检查失败`
    return `v${update.currentVersion}`
  }

  // 草稿与已保存的设置不一致时，注册结果还没变化，不展示已注册/冲突状态
  const shortcutDirty =
    shortcutState !== null && shortcutState.enabled !== genDraft.eyedropperShortcutEnabled

  return (
    <div className="flex-1 p-6 space-y-4 overflow-y-auto text-[13px]">
      <div className="space-y-2.5 p-4 rounded-card border border-line bg-surface-muted/50">
        <div>
          <div className="font-semibold text-ink">外观主题</div>
          <div className="text-xs text-muted-ink mt-0.5">
            支持浅色建筑暖纸、暗夜石墨青及跟随系统自动切换，选择后立即预览。
          </div>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
          {THEME_OPTIONS.map((opt) => {
            const Icon = opt.icon
            const active = (genDraft.themeMode ?? 'light') === opt.id
            return (
              <button
                key={opt.id}
                type="button"
                onClick={() => {
                  setGenDraft({ ...genDraft, themeMode: opt.id })
                  applyThemeMode(opt.id, false)
                }}
                className={clsx(
                  'flex items-start gap-2.5 p-3 rounded-control border text-left transition-all cursor-pointer',
                  active
                    ? 'border-brand bg-brand-soft text-brand-deep shadow-2xs'
                    : 'border-line bg-surface text-secondary-ink hover:border-brand-border hover:bg-surface-hover'
                )}
              >
                <Icon className={clsx('w-4 h-4 mt-0.5 shrink-0', active ? 'text-brand' : 'text-muted-ink')} />
                <div className="min-w-0">
                  <div className={clsx('text-[13px] font-semibold', active ? 'text-brand' : 'text-ink')}>
                    {opt.label}
                  </div>
                  <div className="text-xs text-muted-ink mt-0.5">{opt.desc}</div>
                </div>
              </button>
            )
          })}
        </div>
      </div>

      <div className="space-y-2.5 p-4 rounded-card border border-line bg-surface-muted/50">
        <label className="flex items-start gap-2.5 cursor-pointer">
          <input
            type="checkbox"
            checked={genDraft.eyedropperShortcutEnabled}
            onChange={(e) =>
              setGenDraft({ ...genDraft, eyedropperShortcutEnabled: e.target.checked })
            }
            className="w-4 h-4 mt-0.5 rounded accent-[#1F4E5F]"
          />
          <div className="min-w-0 flex-1">
            <div className="font-semibold text-ink flex items-center gap-1.5">
              <Pipette className="w-3.5 h-3.5 text-muted-ink shrink-0" />
              <span>全局取色器快捷键</span>
            </div>
            <div className="text-xs text-muted-ink mt-0.5">
              启用后可在系统任意位置按下 <span className="font-mono">{shortcutState?.accelerator ?? 'Alt+F2'}</span>{' '}
              快速取色（会占用该系统级快捷键，若与其他软件冲突可在此关闭）。保存设置后生效。
            </div>
            {shortcutState === null ? null : shortcutDirty ? (
              <div className="text-xs text-subtle-ink mt-1.5">
                {genDraft.eyedropperShortcutEnabled ? '保存设置后注册该快捷键' : '保存设置后取消该快捷键'}
              </div>
            ) : genDraft.eyedropperShortcutEnabled ? (
              shortcutState.registered ? (
                <div className="flex items-center gap-1 text-xs text-emerald-600 mt-1.5">
                  <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                  <span>当前已成功注册，可直接使用</span>
                </div>
              ) : (
                <div className="flex items-center gap-1 text-xs text-amber-700 mt-1.5">
                  <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                  <span>{shortcutState.error ?? '尚未注册成功，可能被其他应用占用该快捷键'}</span>
                </div>
              )
            ) : (
              <div className="text-xs text-subtle-ink mt-1.5">已关闭，不会注册该全局快捷键</div>
            )}
          </div>
        </label>
      </div>

      <div className="p-3.5 rounded-card bg-surface-hover border border-line text-xs text-secondary-ink leading-relaxed">
        配置后台长任务完成后是否弹出 Windows 系统通知，以及点击右上角关闭按钮时是最小化到系统托盘还是直接退出程序。
      </div>

      <label className="flex items-start gap-2.5 cursor-pointer p-3.5 rounded-card border border-line hover:bg-surface-hover transition-colors">
        <input
          type="checkbox"
          checked={genDraft.desktopNotifications}
          onChange={(e) => setGenDraft({ ...genDraft, desktopNotifications: e.target.checked })}
          className="w-4 h-4 mt-0.5 rounded accent-[#1F4E5F]"
        />
        <div>
          <div className="font-semibold text-ink">启用后台任务桌面系统通知</div>
          <div className="text-xs text-muted-ink mt-0.5">
            窗口处于最小化或未聚焦状态时，当智能体完成任务或等待您审批/回答提问，弹出 Windows 通知提醒。
          </div>
        </div>
      </label>

      <label className="flex items-start gap-2.5 cursor-pointer p-3.5 rounded-card border border-line hover:bg-surface-hover transition-colors">
        <input
          type="checkbox"
          checked={genDraft.closeToTray}
          onChange={(e) => setGenDraft({ ...genDraft, closeToTray: e.target.checked })}
          className="w-4 h-4 mt-0.5 rounded accent-[#1F4E5F]"
        />
        <div>
          <div className="font-semibold text-ink">关闭主窗口时隐藏到系统托盘</div>
          <div className="text-xs text-muted-ink mt-0.5">
            点击右上角「×」不中断正在运行的任务，可在右下角托盘图标右键菜单彻底退出。
          </div>
        </div>
      </label>

      <div className="flex items-start gap-3 p-3.5 rounded-card border border-line">
        <div className="flex-1">
          <div className="font-semibold text-ink">版本与更新</div>
          <div className="text-xs text-muted-ink mt-0.5">{versionText()}</div>
          {update?.status === 'error' && update.error && (
            <div className="text-xs text-rose-600 mt-1 break-all">{update.error}</div>
          )}
        </div>
        <Button
          variant="secondary"
          size="sm"
          disabled={checking || update?.status === 'disabled' || update?.status === 'downloading'}
          onClick={() => void checkNow()}
          className="shrink-0"
        >
          检查更新
        </Button>
      </div>
    </div>
  )
}
