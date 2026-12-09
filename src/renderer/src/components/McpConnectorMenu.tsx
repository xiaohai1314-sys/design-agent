import React, { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  Activity,
  AlertCircle,
  Check,
  CheckCircle2,
  CloudDownload,
  Download,
  FolderOpen,
  LoaderCircle,
  Plug,
  RefreshCw
} from 'lucide-react'
import clsx from 'clsx'
import type { McpConnectorInfo } from '@shared/ipc'
import type { McpQuarantineEntry } from '@shared/protocol'

export const MCP_APP_THEME: Record<string, { bg: string; short: string; fg: string }> = {
  sketchup: {
    bg: 'bg-gradient-to-br from-rose-500 to-red-600',
    short: 'SU',
    fg: 'text-white'
  },
  multicad: {
    bg: 'bg-gradient-to-br from-red-500 to-rose-700',
    short: 'CAD',
    fg: 'text-white'
  },
  blender: {
    bg: 'bg-gradient-to-br from-orange-400 to-amber-600',
    short: 'BL',
    fg: 'text-white'
  },
  '3dsmax': {
    bg: 'bg-gradient-to-br from-teal-500 to-cyan-700',
    short: '3D',
    fg: 'text-white'
  },
  rhino: {
    bg: 'bg-gradient-to-br from-zinc-800 to-black',
    short: 'RH',
    fg: 'text-white'
  },
  photoshop: {
    bg: 'bg-[#001e36]',
    short: 'Ps',
    fg: 'text-[#31a8ff]'
  },
  indesign: {
    bg: 'bg-gradient-to-br from-fuchsia-600 to-pink-700',
    short: 'ID',
    fg: 'text-white'
  },
  illustrator: {
    bg: 'bg-gradient-to-br from-amber-500 to-orange-700',
    short: 'Ai',
    fg: 'text-white'
  },
  'computer-use': {
    bg: 'bg-gradient-to-br from-[#2b6cb0] to-[#1e4e8c]',
    short: 'CU',
    fg: 'text-white'
  }
}

export type McpToastTone = 'error' | 'warning' | 'success' | 'info'

interface McpToastPayload {
  id: number
  tone: McpToastTone
  text: string
}

type ToastListener = (toast: McpToastPayload | null) => void
const toastListeners = new Set<ToastListener>()
let toastSeq = 0
let toastTimer: number | null = null

export function showMcpToast(tone: McpToastTone, text: string): void {
  const payload: McpToastPayload = { id: ++toastSeq, tone, text }
  for (const fn of toastListeners) fn(payload)
  if (typeof window !== 'undefined') {
    if (toastTimer) window.clearTimeout(toastTimer)
    toastTimer = window.setTimeout(() => {
      for (const fn of toastListeners) fn(null)
    }, 2600)
  }
}

export const McpToastPortal: React.FC = () => {
  const [toast, setToast] = useState<McpToastPayload | null>(null)

  useEffect(() => {
    toastListeners.add(setToast)
    return () => {
      toastListeners.delete(setToast)
    }
  }, [])

  if (!toast || typeof document === 'undefined') return null

  return createPortal(
    <div className="fixed top-14 left-1/2 -translate-x-1/2 z-[80] pointer-events-none">
      <div
        key={toast.id}
        className={clsx(
          'da-modal-enter inline-flex items-center gap-2 px-4 py-2.5 rounded-xl border text-[13px] font-medium shadow-modal backdrop-blur-xs',
          toast.tone === 'error'
            ? 'bg-rose-50 border-rose-200 text-rose-700'
            : toast.tone === 'warning'
              ? 'bg-amber-50 border-amber-200 text-amber-800'
              : toast.tone === 'success'
                ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                : 'bg-surface border-line text-ink'
        )}
      >
        {toast.tone === 'error' ? (
          <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
        ) : toast.tone === 'warning' ? (
          <AlertCircle className="w-4 h-4 text-amber-600 shrink-0" />
        ) : toast.tone === 'success' ? (
          <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
        ) : (
          <Check className="w-4 h-4 text-muted-ink shrink-0" />
        )}
        <span>{toast.text}</span>
      </div>
    </div>,
    document.body
  )
}

/** 实时检测并尝试切换单个 MCP 连接器：未安装弹「未检测到 xxx」顶部轻提示，已安装直接切换 */
export async function probeAndToggleConnector(
  conn: McpConnectorInfo,
  onToggle: (name: string, enabled: boolean) => void | Promise<void>,
  onRefresh?: (force?: boolean) => Promise<void>
): Promise<'toggled' | 'not-installed' | 'plugin-missing' | 'host-outdated'> {
  let latest = conn
  try {
    const fresh = await window.designAgent.mcp.listConnectors()
    const hit = fresh.find((x) => x.name === conn.name)
    if (hit) latest = hit
    if (
      hit &&
      (hit.hostInstalled !== conn.hostInstalled ||
        hit.hostRunning !== conn.hostRunning ||
        hit.available !== conn.available ||
        hit.pluginInstalled !== conn.pluginInstalled)
    ) {
      void Promise.resolve(onRefresh?.(false)).catch(() => {})
    }
  } catch {
    // ignore fallback to current prop
  }

  if (!latest.hostInstalled) {
    showMcpToast('error', `未检测到 ${latest.label}`)
    return 'not-installed'
  }
  if (latest.hostOutdated) {
    showMcpToast(
      'warning',
      `已安装 ${latest.label}${latest.hostVersion ? ` ${latest.hostVersion}` : ''}，低于支持的 ${latest.hostMinVersion ?? ''}，请升级后再启用`
    )
    return 'host-outdated'
  }
  if (!latest.available || latest.pluginInstalled === false) {
    showMcpToast('warning', `已检测到 ${latest.label}，但未安装宿主插件`)
    return 'plugin-missing'
  }
  const nextEnabled = !latest.enabled
  await onToggle(latest.name, nextEnabled)
  if (nextEnabled) {
    showMcpToast(
      'success',
      latest.name === 'computer-use'
        ? `已开启 ${latest.label}`
        : latest.hostRunning
          ? `已连接 ${latest.label}（运行中）`
          : `已开启 ${latest.label}（调用时自动连接）`
    )
  } else {
    showMcpToast('info', `已关闭 ${latest.label}`)
  }
  return 'toggled'
}

export interface McpConnectorTogglePanelProps {
  connectors: McpConnectorInfo[]
  onToggle: (name: string, enabled: boolean) => void | Promise<void>
  onRefresh?: (force?: boolean) => Promise<void>
  className?: string
  title?: string
}

/** 与截图一致的侧滑/弹出连接器卡片：软件图标 + 名称/版本说明 + 胶囊开关，点击未安装软件顶部弹轻提示 */
export const McpConnectorTogglePanel: React.FC<McpConnectorTogglePanelProps> = ({
  connectors,
  onToggle,
  onRefresh,
  className,
  title = '连接器'
}) => {
  const [refreshing, setRefreshing] = useState(false)
  const [busyName, setBusyName] = useState<string | null>(null)
  const [pluginHintName, setPluginHintName] = useState<string | null>(null)
  const [installingName, setInstallingName] = useState<string | null>(null)
  const [testingName, setTestingName] = useState<string | null>(null)
  const [checkingUpdates, setCheckingUpdates] = useState(false)
  const [quarantine, setQuarantine] = useState<McpQuarantineEntry[]>([])
  const [resumingName, setResumingName] = useState<string | null>(null)

  const refreshQuarantine = useCallback(async (): Promise<void> => {
    try {
      setQuarantine(await window.designAgent.mcp.getQuarantine())
    } catch {
      // 运行时尚未启动时查询会失败：保持当前展示即可
    }
  }, [])

  useEffect(() => {
    void refreshQuarantine()
    // 熔断有 10 分钟时效，面板打开期间定时刷新剩余时间；运行时推送则即时更新
    const timer = window.setInterval(() => {
      void refreshQuarantine()
    }, 15000)
    const off = window.designAgent.agent.onEvent((event) => {
      if (event.type === 'mcp_quarantine') setQuarantine(event.entries)
    })
    return () => {
      window.clearInterval(timer)
      off()
    }
  }, [refreshQuarantine])

  const handleRefresh = async (): Promise<void> => {
    if (!onRefresh) return
    setRefreshing(true)
    try {
      await onRefresh(true)
    } catch {
      showMcpToast('error', '刷新连接器状态失败')
    } finally {
      setRefreshing(false)
    }
  }

  const handleSwitch = async (conn: McpConnectorInfo): Promise<void> => {
    if (busyName) return
    setBusyName(conn.name)
    try {
      const outcome = await probeAndToggleConnector(conn, onToggle, onRefresh)
      if (outcome === 'plugin-missing') {
        setPluginHintName(conn.name)
      } else if (pluginHintName === conn.name) {
        setPluginHintName(null)
      }
    } finally {
      setBusyName(null)
    }
  }

  const handleTestConnection = async (conn: McpConnectorInfo): Promise<void> => {
    if (testingName) return
    setTestingName(conn.name)
    try {
      const res = await window.designAgent.mcp.checkConnection(conn.name)
      if (res.ok) {
        showMcpToast('success', `${conn.label} 连接正常，共 ${res.toolCount ?? 0} 个工具`)
      } else {
        showMcpToast('error', `${conn.label} 连接失败：${res.reason ?? '未知原因'}`)
      }
    } catch (err) {
      showMcpToast('error', `${conn.label} 连接失败：${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setTestingName(null)
      // 健康检查会绕过熔断并在成功后解除它：刷新一次让「已暂停」及时消失
      void refreshQuarantine()
    }
  }

  const handleResumeQuarantine = async (name: string): Promise<void> => {
    if (resumingName) return
    setResumingName(name)
    try {
      const entries = await window.designAgent.mcp.resetQuarantine(name)
      setQuarantine(entries)
      if (entries.some((e) => e.name === name)) {
        showMcpToast('error', '解除熔断失败，请稍后重试')
      } else {
        showMcpToast('success', `已恢复连接，下次调用时会重新握手`)
      }
    } catch (err) {
      showMcpToast('error', `解除熔断失败：${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setResumingName(null)
    }
  }

  const handleCheckUpdates = async (): Promise<void> => {
    setCheckingUpdates(true)
    try {
      const res = await window.designAgent.mcp.checkUpdates()
      if (!res.configured) {
        showMcpToast('info', '未配置更新源，暂无法检查连接器更新（如需启用请由管理员配置更新源）')
        return
      }
      if (res.error) {
        showMcpToast('error', `检查更新失败：${res.error}`)
        return
      }
      if (res.updates.length === 0) {
        showMcpToast('success', '所有连接器包均为最新')
        return
      }
      const text = res.updates
        .map((u) => `${u.label} ${u.current ?? '未安装'} → ${u.latest}`)
        .join('；')
      showMcpToast('info', `发现 ${res.updates.length} 项更新：${text}`)
    } finally {
      setCheckingUpdates(false)
    }
  }

  const handleInstallPlugin = async (name: string): Promise<void> => {
    setInstallingName(name)
    try {
      const res = await window.designAgent.mcp.installPlugin(name)
      showMcpToast(res.ok ? 'success' : 'error', res.message)
      if (res.ok) setPluginHintName(null)
      await handleRefresh()
    } finally {
      setInstallingName(null)
    }
  }

  return (
    <div
      className={clsx(
        'da-modal-enter w-[296px] rounded-modal border border-line bg-surface shadow-modal p-2 space-y-1 text-xs',
        className
      )}
    >
      <div className="flex items-center justify-between px-2.5 py-1.5">
        <span className="text-xs font-medium text-muted-ink">{title}</span>
        <div className="flex items-center gap-0.5">
          {onRefresh && (
            <button
              type="button"
              disabled={refreshing}
              onClick={() => void handleRefresh()}
              title="重新检测本机软件安装状态"
              className="p-1 rounded-control text-subtle-ink hover:text-ink hover:bg-surface-hover cursor-pointer transition-colors disabled:opacity-50"
            >
              <RefreshCw className={clsx('w-3.5 h-3.5', refreshing && 'animate-spin')} />
            </button>
          )}
          <button
            type="button"
            disabled={checkingUpdates}
            onClick={() => void handleCheckUpdates()}
            title="检查连接器包更新（只读，不下载）"
            className="p-1 rounded-control text-subtle-ink hover:text-ink hover:bg-surface-hover cursor-pointer transition-colors disabled:opacity-50"
          >
            <CloudDownload className={clsx('w-3.5 h-3.5', checkingUpdates && 'animate-pulse')} />
          </button>
        </div>
      </div>

      <div className="max-h-80 overflow-y-auto space-y-0.5 pr-0.5">
        {connectors.map((c) => {
          const theme = MCP_APP_THEME[c.name] ?? {
            bg: 'bg-shade-raised',
            short: c.label.slice(0, 2).toUpperCase(),
            fg: 'text-white'
          }
          const subText =
            c.name === 'computer-use'
              ? '操作浏览器，控制电脑屏幕'
              : c.requirement || c.description
          const isBusy = busyName === c.name
          const quarantineEntry = quarantine.find((e) => e.name === c.name)
          const showPluginAction =
            c.hostInstalled && !c.pluginInstalled && (c.canInstallPlugin || Boolean(c.pluginTargetDir))

          return (
            <div key={c.name} className="group rounded-xl hover:bg-surface-hover/80 transition-colors">
              <div
                onClick={() => void handleSwitch(c)}
                title={`${c.statusText}${c.packageVersion ? ` · 连接器包 v${c.packageVersion}` : ''}`}
                className="flex items-center justify-between gap-2.5 px-2.5 py-2 cursor-pointer select-none"
              >
                <div className="flex items-center gap-2.5 min-w-0 flex-1">
                  <span
                    className={clsx(
                      'w-8 h-8 rounded-lg flex items-center justify-center text-[11px] font-bold tracking-tight shrink-0 shadow-2xs',
                      theme.bg,
                      theme.fg
                    )}
                  >
                    {theme.short}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="text-[13px] font-semibold text-ink truncate leading-tight">
                      {c.label}
                    </div>
                    <div className="text-xs text-muted-ink truncate mt-0.5 leading-tight">
                      {subText}
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-1 shrink-0">
                  {c.canInstallPlugin && c.pluginInstalled && (
                    <button
                      type="button"
                      disabled={installingName === c.name}
                      onClick={(e) => {
                        e.stopPropagation()
                        void handleInstallPlugin(c.name)
                      }}
                      title="重装或更新宿主插件"
                      className="p-1 rounded-control text-subtle-ink opacity-0 group-hover:opacity-100 focus:opacity-100 hover:text-ink hover:bg-surface-hover cursor-pointer transition-all disabled:opacity-60"
                    >
                      {installingName === c.name ? (
                        <LoaderCircle className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Download className="w-3.5 h-3.5" />
                      )}
                    </button>
                  )}

                  <button
                    type="button"
                    disabled={testingName === c.name}
                    onClick={(e) => {
                      e.stopPropagation()
                      void handleTestConnection(c)
                    }}
                    title="测试连接（真实握手一次）"
                    className="p-1 rounded-control text-subtle-ink opacity-0 group-hover:opacity-100 focus:opacity-100 hover:text-ink hover:bg-surface-hover cursor-pointer transition-all disabled:opacity-60"
                  >
                    {testingName === c.name ? (
                      <LoaderCircle className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Activity className="w-3.5 h-3.5" />
                    )}
                  </button>

                  {/* 胶囊开关 */}
                  <button
                    type="button"
                    role="switch"
                    aria-checked={c.enabled}
                    disabled={isBusy}
                    onClick={(e) => {
                      e.stopPropagation()
                      void handleSwitch(c)
                    }}
                    className={clsx(
                      'relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors cursor-pointer disabled:opacity-60',
                      c.enabled ? 'bg-brand' : 'bg-line-strong/80'
                    )}
                  >
                    <span
                      className={clsx(
                        'inline-block h-4 w-4 rounded-full bg-white shadow-xs transition-transform',
                        c.enabled ? 'translate-x-[18px]' : 'translate-x-[2px]'
                      )}
                    />
                  </button>
                </div>
              </div>

              {quarantineEntry && (
                <div className="px-2.5 pb-2 pl-[52px] flex items-center justify-between gap-2">
                  <span className="text-xs text-amber-700">
                    连续连接失败，已暂停自动重连 · 约{' '}
                    {Math.max(1, Math.ceil((quarantineEntry.until - Date.now()) / 60000))} 分钟后重试
                  </span>
                  <button
                    type="button"
                    disabled={resumingName === c.name}
                    onClick={() => void handleResumeQuarantine(c.name)}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-control border border-amber-300 bg-amber-50 text-amber-800 hover:bg-amber-100 text-xs font-medium cursor-pointer shrink-0 disabled:opacity-60"
                  >
                    {resumingName === c.name ? (
                      <LoaderCircle className="w-3 h-3 animate-spin" />
                    ) : (
                      <RefreshCw className="w-3 h-3" />
                    )}
                    <span>立即恢复</span>
                  </button>
                </div>
              )}

              {showPluginAction && (
                <div className="px-2.5 pb-2 pl-[52px] flex items-center justify-between gap-2">
                  <span className="text-xs text-amber-700">已安装软件，缺少宿主插件</span>
                  <div className="flex items-center gap-1 shrink-0">
                    {c.pluginTargetDir && (
                      <button
                        type="button"
                        onClick={() => {
                          void window.designAgent.shell
                            .openPath(c.pluginTargetDir!)
                            .then((errMsg) => {
                              if (errMsg) showMcpToast('error', `无法打开插件目录：${errMsg}`)
                            })
                            .catch((err: unknown) => {
                              showMcpToast(
                                'error',
                                `打开插件目录失败：${err instanceof Error ? err.message : String(err)}`
                              )
                            })
                        }}
                        title={c.pluginTargetDir}
                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded-control border border-line bg-surface text-secondary-ink hover:bg-surface-hover text-xs font-medium cursor-pointer"
                      >
                        <FolderOpen className="w-3 h-3" />
                        <span>打开目录</span>
                      </button>
                    )}
                    {c.canInstallPlugin && (
                      <button
                        type="button"
                        disabled={installingName === c.name}
                        onClick={() => void handleInstallPlugin(c.name)}
                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded-control border border-brand-border bg-brand-soft text-brand hover:bg-brand-soft-hover text-xs font-medium cursor-pointer"
                      >
                        {installingName === c.name ? (
                          <LoaderCircle className="w-3 h-3 animate-spin" />
                        ) : (
                          <Download className="w-3 h-3" />
                        )}
                        <span>安装插件</span>
                      </button>
                    )}
                  </div>
                </div>
              )}
            </div>
          )
        })}
      </div>
    </div>
  )
}

export interface McpConnectorHeaderMenuProps {
  connectors: McpConnectorInfo[]
  onToggle: (name: string, enabled: boolean) => void | Promise<void>
  onRefresh?: (force?: boolean) => Promise<void>
}

/** 页头入口：一个图标按钮 + 与输入框共用的连接器面板 */
export const McpConnectorHeaderMenu: React.FC<McpConnectorHeaderMenuProps> = ({
  connectors,
  onToggle,
  onRefresh
}) => {
  const [open, setOpen] = useState(false)
  const rootRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    if (!open) return
    const onDown = (event: MouseEvent): void => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) setOpen(false)
    }
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  const enabledCount = connectors.filter((c) => c.enabled).length

  return (
    <div ref={rootRef} className="relative">
      <button
        type="button"
        onClick={() => {
          const next = !open
          setOpen(next)
          if (next) void onRefresh?.()
        }}
        title="连接器：连接本机设计软件"
        aria-label="连接器"
        aria-expanded={open}
        className={clsx(
          'inline-flex items-center gap-1 px-2 py-1.5 rounded-control text-muted-ink hover:text-ink hover:bg-surface/75 cursor-pointer transition-colors',
          open && 'text-ink bg-surface/75'
        )}
      >
        <Plug className="w-3.5 h-3.5" />
        {enabledCount > 0 && <span className="text-xs font-medium">{enabledCount}</span>}
      </button>
      {open && (
        <div className="absolute right-0 top-full mt-1 z-50">
          <McpConnectorTogglePanel
            connectors={connectors}
            onToggle={onToggle}
            onRefresh={onRefresh}
          />
        </div>
      )}
    </div>
  )
}
