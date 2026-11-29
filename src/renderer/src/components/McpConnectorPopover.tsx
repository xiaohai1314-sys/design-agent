import React, { useState } from 'react'
import {
  Activity,
  CheckCircle2,
  Download,
  LoaderCircle,
  Plug,
  RefreshCw,
  XCircle
} from 'lucide-react'
import clsx from 'clsx'
import type { McpConnectorInfo } from '@shared/ipc'

interface McpConnectorPopoverProps {
  connectors: McpConnectorInfo[]
  onToggle: (name: string, enabled: boolean) => Promise<void>
  onRefresh: () => Promise<void>
  /** 面板展开方向：向上（底部工具栏）或向下（顶部标题栏） */
  placement?: 'up' | 'down'
}

export const McpConnectorPopover: React.FC<McpConnectorPopoverProps> = ({
  connectors,
  onToggle,
  onRefresh,
  placement = 'up'
}) => {
  const [open, setOpen] = useState(false)
  const [checkingName, setCheckingName] = useState<string | null>(null)
  const [installingName, setInstallingName] = useState<string | null>(null)
  const [actionMsg, setActionMsg] = useState<Record<string, { ok: boolean; text: string }>>({})

  const enabledCount = connectors.filter((c) => c.enabled).length

  const handleCheck = async (name: string): Promise<void> => {
    setCheckingName(name)
    try {
      const res = await window.designAgent.mcp.checkConnection(name)
      setActionMsg((prev) => ({
        ...prev,
        [name]: res.ok
          ? { ok: true, text: `握手成功 (${res.toolCount ?? 0} 个工具)` }
          : { ok: false, text: res.reason || '连接失败' }
      }))
    } finally {
      setCheckingName(null)
    }
  }

  const handleInstall = async (name: string): Promise<void> => {
    setInstallingName(name)
    try {
      const res = await window.designAgent.mcp.installPlugin(name)
      setActionMsg((prev) => ({
        ...prev,
        [name]: { ok: res.ok, text: res.message }
      }))
      await onRefresh()
    } finally {
      setInstallingName(null)
    }
  }

  return (
    <div className="relative">
      <button
        type="button"
        onClick={() => {
          const next = !open
          setOpen(next)
          if (next) void onRefresh()
        }}
        className={clsx(
          'inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs border transition-colors cursor-pointer',
          enabledCount > 0
            ? 'border-emerald-300 bg-emerald-50 text-emerald-800 font-medium'
            : 'border-line text-muted-ink hover:bg-surface-hover'
        )}
      >
        <Plug className="w-3.5 h-3.5" />
        <span>软件连接器{enabledCount > 0 ? ` (${enabledCount})` : ''}</span>
      </button>

      {open && (
        <>
          <div className="fixed inset-0 z-30" onClick={() => setOpen(false)} />
          <div
            className={clsx(
              'absolute z-40 w-[420px] rounded-2xl border border-line bg-surface shadow-xl p-3 space-y-2',
              placement === 'down' ? 'right-0 top-9' : 'left-0 bottom-9'
            )}
          >
            <div className="flex items-center justify-between pb-2 border-b border-line">
              <div>
                <div className="text-xs font-semibold text-ink">本机设计软件 MCP 连接器</div>
                <div className="text-xs text-subtle-ink">
                  支持一键铺设宿主插件，启用后智能体可直接控制对应软件
                </div>
              </div>
              <button
                type="button"
                onClick={() => void onRefresh()}
                title="刷新宿主软件运行状态"
                className="p-1.5 rounded-lg text-subtle-ink hover:bg-surface-hover cursor-pointer"
              >
                <RefreshCw className="w-3.5 h-3.5" />
              </button>
            </div>

            <div className="max-h-80 overflow-y-auto divide-y divide-line">
              {connectors.map((c) => {
                const msg = actionMsg[c.name]
                return (
                  <div key={c.name} className="py-2.5 flex items-start justify-between gap-2.5">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className="text-xs font-semibold text-ink">{c.label}</span>
                        <span
                          className={clsx(
                            'px-1.5 py-0.5 rounded-chip text-xs font-medium border',
                            c.hostRunning && !c.hostOutdated
                              ? 'bg-emerald-50 text-emerald-700 border-emerald-200/80'
                              : c.hostOutdated
                                ? 'bg-amber-50 text-amber-800 border-amber-200/80'
                                : c.hostInstalled
                                  ? 'bg-brand-soft text-brand border-brand-border'
                                  : 'bg-rose-50 text-rose-700 border-rose-200/80'
                          )}
                        >
                          {c.hostOutdated
                            ? `版本过低${c.hostVersion ? ` · ${c.hostVersion}` : ''}`
                            : c.hostRunning
                              ? '运行中'
                              : c.hostInstalled
                                ? '已安装'
                                : '未安装此软件'}
                        </span>
                        <span className="text-xs text-subtle-ink">{c.requirement}</span>
                      </div>
                      <div className="text-xs text-subtle-ink mt-0.5 flex items-center gap-1.5">
                        <span
                          className={clsx(
                            'w-1.5 h-1.5 rounded-full shrink-0',
                            c.hostRunning
                              ? 'bg-emerald-500'
                              : c.available
                                ? 'bg-amber-400'
                                : 'bg-line-strong'
                          )}
                        />
                        <span className="truncate">{c.statusText}</span>
                      </div>
                      {msg && (
                        <div
                          className={clsx(
                            'mt-1 flex items-start gap-1 text-xs leading-snug',
                            msg.ok ? 'text-emerald-600' : 'text-rose-600'
                          )}
                        >
                          {msg.ok ? (
                            <CheckCircle2 className="w-3 h-3 shrink-0 mt-0.5" />
                          ) : (
                            <XCircle className="w-3 h-3 shrink-0 mt-0.5" />
                          )}
                          <span>{msg.text}</span>
                        </div>
                      )}
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0 pt-0.5">
                      {c.canInstallPlugin && (
                        <button
                          type="button"
                          disabled={installingName === c.name}
                          onClick={() => void handleInstall(c.name)}
                          className={clsx(
                            'inline-flex items-center gap-1 px-2 py-1 rounded-md border text-xs cursor-pointer',
                            c.pluginInstalled
                              ? 'border-line text-muted-ink hover:bg-surface-hover'
                              : 'border-brand-border bg-brand-soft text-brand hover:bg-brand-soft-hover'
                          )}
                          title={c.pluginInstalled ? '重新安装或更新宿主插件' : '一键安装插件到本机设计软件'}
                        >
                          {installingName === c.name ? (
                            <LoaderCircle className="w-3 h-3 animate-spin" />
                          ) : (
                            <Download className="w-3 h-3" />
                          )}
                          <span>{c.pluginInstalled ? '重装插件' : '安装插件'}</span>
                        </button>
                      )}

                      {c.available && (
                        <button
                          type="button"
                          disabled={checkingName === c.name}
                          onClick={() => void handleCheck(c.name)}
                          className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-line text-xs text-muted-ink hover:bg-surface-hover cursor-pointer"
                        >
                          {checkingName === c.name ? (
                            <LoaderCircle className="w-3 h-3 animate-spin" />
                          ) : (
                            <Activity className="w-3 h-3" />
                          )}
                          <span>检测</span>
                        </button>
                      )}

                      <input
                        type="checkbox"
                        disabled={!c.available || !c.hostInstalled || Boolean(c.hostOutdated)}
                        checked={c.enabled}
                        onChange={(e) => void onToggle(c.name, e.target.checked)}
                        className="w-4 h-4 rounded accent-[#1F4E5F] cursor-pointer disabled:opacity-35"
                      />
                    </div>
                  </div>
                )
              })}
            </div>
          </div>
        </>
      )}
    </div>
  )
}
