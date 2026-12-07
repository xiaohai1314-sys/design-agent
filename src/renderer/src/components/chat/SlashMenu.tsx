import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Check, ChevronRight, X } from 'lucide-react'
import clsx from 'clsx'
import type { ModelProviderProfile } from '@shared/protocol'
import type { PersistedTurnItem } from '@shared/ipc'
import {
  buildModelItems,
  buildRootItems,
  filterSlashItems,
  firstSelectableIndex,
  formatContextUsage,
  moveSlashSelection,
  parseSlashQuery,
  type SlashItem
} from '../../slashMenu'
import { useWorkspaceStore } from '../../store/useWorkspaceStore'
import { SideAskPanel } from './SideAskPanel'

export interface SlashMenuControllerOpts {
  inputText: string
  setInputText: React.Dispatch<React.SetStateAction<string>>
  hasApiKey: boolean
  activeProfile: ModelProviderProfile | undefined
  configuredProfiles: ModelProviderProfile[]
  /** 主会话发送（含排队机制）；旁问「追加到主任务」与普通发送共用这条既有通道 */
  handleSend: (overrideText?: string) => void | Promise<void>
}

/**
 * 斜杠菜单控制器：输入框以「/」开头（行首/空输入）时激活，继续打字过滤，
 * ↑↓ 选择、回车确认、Esc 返回/关闭，鼠标可点。
 * 菜单只装智能体特性（LI 裁定）：旁问、压缩上下文、上下文用量（信息行）、
 * 从上一轮回答分叉、换模型（子列表）。项目功能入口与历史查询不进菜单——
 * 历史查询只有 Ctrl+K 一个触发（见 ChatHistoryRail）。纯规则在 slashMenu.ts。
 */
export function useSlashMenuController(opts: SlashMenuControllerOpts): {
  handleKeyDown: (e: React.KeyboardEvent) => boolean
  ui: React.ReactNode
} {
  const { inputText, setInputText, hasApiKey, activeProfile, configuredProfiles, handleSend } = opts

  const activeTaskId = useWorkspaceStore((s) => s.activeTaskId)
  const activeSlice = useWorkspaceStore((s) => (s.activeTaskId ? s.slices[s.activeTaskId] : undefined))
  const setActiveProfileId = useWorkspaceStore((s) => s.setActiveProfileId)
  const activeProfileId = useWorkspaceStore((s) => s.modelSettings?.activeProfileId)
  const branchTask = useWorkspaceStore((s) => s.branchTask)

  const [level, setLevel] = useState<'root' | 'models'>('root')
  const [selected, setSelected] = useState(-1)
  const [dismissed, setDismissed] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const [sideAskOpen, setSideAskOpen] = useState(false)
  const [compactBusy, setCompactBusy] = useState(false)
  const noticeTimer = useRef(0)

  const showNotice = useCallback((text: string) => {
    setNotice(text)
    window.clearTimeout(noticeTimer.current)
    noticeTimer.current = window.setTimeout(() => setNotice(null), 7000)
  }, [])
  useEffect(() => () => window.clearTimeout(noticeTimer.current), [])

  const query = parseSlashQuery(inputText)
  const open = query !== null && !dismissed

  // 输入脱离斜杠态（发送/清空/改写）时复位层级与关闭标记
  useEffect(() => {
    if (query === null) {
      setDismissed(false)
      setLevel('root')
    }
  }, [query])

  const turns = activeSlice?.turns ?? []
  const running = Boolean(activeSlice?.running)

  const rootItems = useMemo<SlashItem[]>(() => {
    const lastAssistant = [...turns]
      .reverse()
      .find((t): t is Extract<PersistedTurnItem, { role: 'assistant' }> => t.role === 'assistant')
    const lastUsage = lastAssistant?.usage
    return buildRootItems({
      hasAssistantTurn: turns.some((t) => t.role === 'assistant'),
      hasApiKey,
      running,
      hasActiveTask: Boolean(activeTaskId),
      currentModelLabel: activeProfile?.model || activeProfile?.label,
      profileCount: configuredProfiles.length,
      contextUsageText: formatContextUsage(
        lastUsage?.lastInputTokens ?? lastUsage?.inputTokens,
        activeProfile?.contextWindowTokens
      )
    })
  }, [turns, hasApiKey, running, activeTaskId, activeProfile, configuredProfiles])

  const items = level === 'root' ? rootItems : buildModelItems(configuredProfiles, activeProfileId)
  const visible = useMemo(
    () => (open ? filterSlashItems(items, query ?? '') : []),
    [open, items, query]
  )
  const visibleRef = useRef(visible)
  visibleRef.current = visible

  // 过滤词或层级变化后，选中项重置到第一个可选条目
  const listKey = `${level}|${query ?? ''}`
  useEffect(() => {
    setSelected(firstSelectableIndex(visibleRef.current))
  }, [listKey])

  const closeMenu = useCallback(() => setInputText(''), [setInputText])

  const runItem = useCallback(
    (item: SlashItem): void => {
      if (item.kind === 'info' || item.disabledReason) return
      if (item.kind === 'drill' && item.drill) {
        setLevel(item.drill)
        setInputText('/')
        return
      }
      switch (item.action) {
        case 'side-ask':
          closeMenu()
          setSideAskOpen(true)
          break
        case 'compact-context': {
          if (!activeTaskId || compactBusy) return
          closeMenu()
          setCompactBusy(true)
          showNotice('Compacting context…')
          void window.designAgent.agent
            .forceCompact(activeTaskId)
            .then((res) => {
              if (res.compacted) {
                showNotice(
                  `Compacted early context${res.archivePath ? ` → ${res.archivePath}` : ''}; subsequent turns continue from the summary`
                )
              } else {
                showNotice(res.reason ?? (res.ok ? 'Nothing to compact this time' : 'Compaction failed'))
              }
            })
            .catch((err) => showNotice(`Compaction failed: ${err instanceof Error ? err.message : String(err)}`))
            .finally(() => setCompactBusy(false))
          break
        }
        case 'branch-fork': {
          if (!activeTaskId) return
          const lastAssistant = [...turns].reverse().find((t) => t.role === 'assistant')
          closeMenu()
          if (!lastAssistant) return
          void branchTask(activeTaskId, lastAssistant.id).then((created) => {
            if (!created) showNotice('Fork failed: no answer to fork from')
          })
          break
        }
        case 'switch-model':
          if (item.payload) void setActiveProfileId(item.payload)
          closeMenu()
          break
        default:
          break
      }
    },
    [activeTaskId, compactBusy, turns, branchTask, closeMenu, setInputText, setActiveProfileId, showNotice]
  )

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent): boolean => {
      if (!open) return false
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault()
        setSelected((cur) => moveSlashSelection(visibleRef.current, cur, e.key === 'ArrowDown' ? 1 : -1))
        return true
      }
      if (e.key === 'Enter' || e.key === 'Tab') {
        // 菜单开着时回车只确认菜单项，绝不把「/…」当消息发出去
        e.preventDefault()
        const item = visibleRef.current[selected]
        if (item) runItem(item)
        return true
      }
      if (e.key === 'Escape') {
        e.preventDefault()
        if (level !== 'root') {
          setLevel('root')
          setInputText('/')
        } else {
          setDismissed(true)
        }
        return true
      }
      return false
    },
    [open, level, selected, runItem, setInputText]
  )

  /** 旁问「追加到主任务」：走主会话既有发送通道（运行中自动排队），原话不改一字 */
  const appendSideRequest = useCallback(
    async (text: string): Promise<string> => {
      const wasRunning = running
      await handleSend(text)
      return wasRunning ? '已追加到主任务，将在本轮结束后自动发出' : '已追加到主任务'
    },
    [handleSend, running]
  )

  let lastHeader = ''
  const ui = (
    <>
      {open && (
        <div className="absolute inset-x-0 bottom-full z-40 mb-2 overflow-hidden rounded-2xl border border-line bg-surface shadow-xl">
          <div className="flex items-center justify-between border-b border-line px-3 py-1.5 text-[11px] text-subtle-ink">
            <span>{level === 'root' ? 'Slash menu · type to filter' : 'Switch model'}</span>
            <span className="flex items-center gap-2">
              <span>↑↓ select · Enter confirm · Esc {level === 'root' ? 'close' : 'back'}</span>
              <button
                type="button"
                aria-label="关闭菜单"
                onClick={() => (level === 'root' ? setDismissed(true) : setLevel('root'))}
                className="rounded p-0.5 hover:bg-surface-hover hover:text-ink cursor-pointer"
              >
                <X className="h-3 w-3" />
              </button>
            </span>
          </div>
          <div className="max-h-80 overflow-y-auto p-1.5">
            {visible.length === 0 && (
              <div className="px-3 py-4 text-center text-xs text-subtle-ink">
                No items match “{query}”
              </div>
            )}
            {visible.map((item, idx) => {
              const header = item.group
              const showHeader = header !== lastHeader
              lastHeader = header
              const isSelected = idx === selected
              const disabled = Boolean(item.disabledReason)
              return (
                <React.Fragment key={item.id}>
                  {showHeader && (
                    <div className="px-2.5 pb-0.5 pt-2 text-[10.5px] font-medium tracking-wide text-subtle-ink first:pt-0.5">
                      {header}
                    </div>
                  )}
                  <button
                    type="button"
                    disabled={item.kind === 'info'}
                    onMouseEnter={() => {
                      if (!disabled && item.kind !== 'info') setSelected(idx)
                    }}
                    onClick={() => runItem(item)}
                    className={clsx(
                      'flex w-full items-center justify-between gap-3 rounded-xl px-2.5 py-1.5 text-left',
                      item.kind === 'info'
                        ? 'cursor-default'
                        : disabled
                          ? 'cursor-not-allowed opacity-55'
                          : isSelected
                            ? 'bg-brand-soft cursor-pointer'
                            : 'hover:bg-surface-hover cursor-pointer'
                    )}
                  >
                    <span className="min-w-0">
                      <span className="flex items-center gap-1.5 text-[13px] text-ink">
                        {item.label}
                        {item.current && (
                          <span className="inline-flex items-center gap-0.5 text-[11px] text-brand">
                            <Check className="h-3 w-3" />
                            current
                          </span>
                        )}
                      </span>
                      {(item.disabledReason || item.hint) && (
                        <span className="block truncate text-[11px] text-subtle-ink">
                          {item.disabledReason ?? item.hint}
                        </span>
                      )}
                    </span>
                    <span className="flex shrink-0 items-center gap-1 text-[11.5px] text-muted-ink">
                      {item.detail}
                      {item.kind === 'drill' && <ChevronRight className="h-3.5 w-3.5 text-subtle-ink" />}
                    </span>
                  </button>
                </React.Fragment>
              )
            })}
          </div>
        </div>
      )}
      {!open && notice && (
        <div className="absolute inset-x-0 bottom-full z-40 mb-2 rounded-xl border border-line bg-surface px-3 py-2 text-[12px] text-secondary-ink shadow-lg">
          {notice}
        </div>
      )}
      <SideAskPanel
        open={sideAskOpen}
        onClose={() => setSideAskOpen(false)}
        onAppendRequest={appendSideRequest}
      />
    </>
  )

  return { handleKeyDown, ui }
}
