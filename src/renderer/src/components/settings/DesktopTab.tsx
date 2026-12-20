import { useEffect, useState } from 'react'
import { AlertTriangle, CheckCircle2, Monitor, Moon, Pipette, Sun } from 'lucide-react'
import clsx from 'clsx'
import type { AppGeneralSettings, AppThemeMode, EyedropperShortcutState } from '@shared/ipc'
import type { UpdateState } from '@shared/protocol'
import type { ReviewFeedbackStats } from '@shared/reviewFeedback'
import type { OutboundRecord } from '@shared/outboundLog'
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
  const [updateActionBusy, setUpdateActionBusy] = useState(false)
  const [shortcutState, setShortcutState] = useState<EyedropperShortcutState | null>(null)
  const [reviewStats, setReviewStats] = useState<ReviewFeedbackStats | null>(null)
  const [backupBusy, setBackupBusy] = useState<'export' | 'restore' | null>(null)
  const [backupMsg, setBackupMsg] = useState<string | null>(null)
  const [outbound, setOutbound] = useState<OutboundRecord[]>([])

  const refreshOutbound = (): void => {
    void window.designAgent.net
      .listOutbound()
      .then(setOutbound)
      .catch(() => {
        // 读取失败不影响设置页
      })
  }

  const clearOutbound = async (): Promise<void> => {
    await window.designAgent.net.clearOutbound()
    refreshOutbound()
  }

  const refreshReviewStats = (): void => {
    void window.designAgent.reviews
      .feedbackStats()
      .then(setReviewStats)
      .catch(() => {
        // 读不到统计不影响设置页其他项
      })
  }

  useEffect(() => {
    refreshReviewStats()
    refreshOutbound()
  }, [])

  const exportBackup = async (): Promise<void> => {
    setBackupBusy('export')
    setBackupMsg(null)
    try {
      const res = await window.designAgent.backup.exportAll()
      if (res.canceled) return
      if (res.ok) {
        const mb = ((res.bytes ?? 0) / 1024 / 1024).toFixed(1)
        setBackupMsg(
          `已导出 ${res.files ?? 0} 个文件（${mb} MB）${
            res.skipped ? `，跳过 ${res.skipped} 个超过单文件上限的文件` : ''
          }`
        )
      } else {
        setBackupMsg(`导出失败：${res.error ?? '未知错误'}`)
      }
    } finally {
      setBackupBusy(null)
    }
  }

  const restoreBackup = async (): Promise<void> => {
    setBackupBusy('restore')
    setBackupMsg(null)
    try {
      const res = await window.designAgent.backup.restore()
      if (res.canceled) return
      if (res.ok) {
        setBackupMsg(
          `已恢复 ${res.workspaces ?? 0} 个工作区${res.appData ? '与会话数据' : ''}，建议重启应用${
            res.warnings?.length ? `。${res.warnings.join('；')}` : ''
          }`
        )
      } else {
        setBackupMsg(`恢复失败：${res.error ?? '未知错误'}`)
      }
    } finally {
      setBackupBusy(null)
    }
  }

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

  const runUpdateAction = async (fn: () => Promise<UpdateState>): Promise<void> => {
    setUpdateActionBusy(true)
    try {
      const s = await fn()
      if (s) setUpdate(s)
    } finally {
      setUpdateActionBusy(false)
    }
  }

  const versionText = (): string => {
    if (!update) return '版本未知'
    if (update.status === 'disabled') return `v${update.currentVersion}（开发模式，不检查更新）`
    if (update.status === 'checking' || checking) return `v${update.currentVersion} · 正在检查…`
    if (update.status === 'up-to-date') return `v${update.currentVersion} · 已是最新版本`
    if (update.status === 'downloading') {
      const attempt = update.retryAttempt ?? 1
      const maxAttempts = update.maxAttempts ?? 3
      if (update.retrying) {
        return `v${update.currentVersion} · 下载 v${update.version} 中断，即将自动重试（第 ${attempt}/${maxAttempts} 次）`
      }
      return `v${update.currentVersion} · 正在下载 v${update.version} ${Math.round(update.percent ?? 0)}%${
        attempt > 1 && maxAttempts > 1 ? `（第 ${attempt}/${maxAttempts} 次尝试）` : ''
      }`
    }
    if (update.status === 'available' || update.status === 'downloaded') {
      return `v${update.currentVersion} · 有新版本 v${update.version}`
    }
    if (update.status === 'error') {
      return update.version
        ? `v${update.currentVersion} · 下载 v${update.version} 失败`
        : `v${update.currentVersion} · 检查失败`
    }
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
          <div className="font-semibold text-ink">审图闸门反馈</div>
          <div className="text-xs text-muted-ink mt-0.5">
            {reviewStats && reviewStats.total > 0
              ? `已反馈 ${reviewStats.total} 条：确认问题 ${reviewStats.confirmed}、误杀 ${reviewStats.falsePositive}，误杀率 ${
                  reviewStats.falsePositiveRate === null
                    ? '—'
                    : `${(reviewStats.falsePositiveRate * 100).toFixed(1)}%`
                }`
              : '在对话里对「审图未通过」的判定标记误杀或确认问题，这里会统计闸门误杀率。'}
          </div>
        </div>
        <Button variant="secondary" size="sm" onClick={refreshReviewStats} className="shrink-0">
          刷新
        </Button>
      </div>

      <div className="p-3.5 rounded-card border border-line">
        <div className="flex items-start gap-3">
          <div className="flex-1">
            <div className="font-semibold text-ink">外发请求</div>
            <div className="text-xs text-muted-ink mt-0.5">
              仅记录主机与路径，不含查询串、请求头与请求体；本次运行有效，重启后清空。
            </div>
          </div>
          <Button variant="secondary" size="sm" onClick={refreshOutbound} className="shrink-0">
            刷新
          </Button>
          <Button variant="secondary" size="sm" onClick={() => void clearOutbound()} className="shrink-0">
            清空
          </Button>
        </div>
        {outbound.length === 0 ? (
          <div className="text-xs text-muted-ink mt-2">本次运行还没有外发请求。</div>
        ) : (
          <ul className="mt-2 space-y-1 text-xs">
            {outbound.slice(0, 10).map((r, i) => (
              <li key={`${r.at}-${i}`} className="flex items-center gap-2 min-w-0">
                <span className="text-subtle-ink tabular-nums shrink-0">
                  {new Date(r.at).toLocaleTimeString()}
                </span>
                <span className="text-subtle-ink uppercase shrink-0">{r.method}</span>
                <span className="text-secondary-ink truncate flex-1">
                  {r.host}
                  {r.path}
                </span>
                <span className="text-subtle-ink shrink-0">
                  {r.source === 'runtime' ? '智能体' : r.source === 'updater' ? '更新' : '主进程'}
                </span>
              </li>
            ))}
          </ul>
        )}
        {outbound.length > 10 && (
          <div className="text-xs text-muted-ink mt-1">仅显示最近 10 条，共 {outbound.length} 条。</div>
        )}
      </div>

      <div className="flex items-start gap-3 p-3.5 rounded-card border border-line">
        <div className="flex-1">
          <div className="font-semibold text-ink">项目数据备份</div>
          <div className="text-xs text-muted-ink mt-0.5">
            打包各工作区 .design-agent（方案、渲染图、记忆、画布）与会话数据；恢复前会把现有数据改名为
            .pre-restore-* 保留。
          </div>
          {backupMsg && <div className="text-xs text-secondary-ink mt-1 break-all">{backupMsg}</div>}
        </div>
        <div className="flex flex-col gap-1.5 shrink-0">
          <Button
            variant="secondary"
            size="sm"
            disabled={backupBusy !== null}
            onClick={() => void exportBackup()}
          >
            {backupBusy === 'export' ? '导出中…' : '导出备份'}
          </Button>
          <Button
            variant="secondary"
            size="sm"
            disabled={backupBusy !== null}
            onClick={() => void restoreBackup()}
          >
            {backupBusy === 'restore' ? '恢复中…' : '恢复备份'}
          </Button>
        </div>
      </div>

      <div className="flex items-start gap-3 p-3.5 rounded-card border border-line">
        <div className="flex-1 min-w-0">
          <div className="font-semibold text-ink">版本与更新</div>
          <div className="text-xs text-muted-ink mt-0.5">{versionText()}</div>
          {update?.status === 'downloading' && !update.retrying && (
            <div className="mt-1.5 h-1 w-full max-w-xs overflow-hidden rounded-full bg-surface-hover">
              <div
                className="h-full bg-brand transition-[width]"
                style={{ width: `${Math.max(0, Math.min(100, update.percent ?? 0))}%` }}
              />
            </div>
          )}
          {update?.status === 'downloading' && update.retrying && (update.errorHint || update.lastError) && (
            <div className="text-xs text-amber-700 mt-1 break-all">
              {update.errorHint ?? update.lastError}
            </div>
          )}
          {update?.status === 'error' && (
            <div className="text-xs text-rose-600 mt-1 break-all">
              {update.errorHint ?? update.error ?? '未知错误'}
              {update.errorHint && update.error && (
                <span className="block text-rose-400 text-[11px] mt-0.5">{update.error}</span>
              )}
            </div>
          )}
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          {update?.status === 'downloading' ? (
            <Button
              variant="secondary"
              size="sm"
              disabled={updateActionBusy}
              onClick={() => void runUpdateAction(() => window.designAgent.updates.cancelDownload())}
            >
              取消下载
            </Button>
          ) : update?.status === 'error' && update.version ? (
            <Button
              variant="secondary"
              size="sm"
              disabled={updateActionBusy}
              onClick={() => void runUpdateAction(() => window.designAgent.updates.download())}
            >
              重新下载
            </Button>
          ) : update?.status === 'available' ? (
            <Button
              variant="secondary"
              size="sm"
              disabled={updateActionBusy}
              onClick={() => void runUpdateAction(() => window.designAgent.updates.download())}
            >
              下载更新
            </Button>
          ) : null}
          <Button
            variant="secondary"
            size="sm"
            disabled={
              checking ||
              updateActionBusy ||
              update?.status === 'disabled' ||
              update?.status === 'downloading'
            }
            onClick={() => void checkNow()}
          >
            检查更新
          </Button>
        </div>
      </div>
    </div>
  )
}
