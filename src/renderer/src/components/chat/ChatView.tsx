import React, { useEffect, useMemo, useRef, useState } from 'react'
import { Activity, ChevronDown, FileText, PanelRight, X } from 'lucide-react'
import { Button } from '../ui/Button'
import { McpConnectorHeaderMenu } from '../McpConnectorMenu'
import { DeliveryPopover } from '../DeliveryPopover'
import { AssistantTurnView } from '../AssistantTurnView'
import { TodoBar } from '../TodoBar'
import { ChatHistoryRail } from './ChatHistoryRail'
import { TaskRunSummaryModal } from './TaskRunSummaryModal'
import { InterruptCard } from '../InterruptCard'
import { ClarifyCard } from '../ClarifyCard'
import type { AgentAttachment, Deliverable } from '@shared/protocol'
import type { TaskSummary, McpConnectorInfo, PersistedTurnItem } from '@shared/ipc'
import type { PendingInterruptState, PendingAskUserState } from '../../store/workspaceState'
import type { TodoItem, AskAnswer } from '@shared/protocol'
import { useWorkspaceStore } from '../../store/useWorkspaceStore'
import { applyImageGenParams } from '../../imageGenParams'

const EMPTY_TURNS: PersistedTurnItem[] = []

/**
 * 会话主面板（chat 视图）：header + 消息流 + 底部（错误条 / TodoBar / 打断卡 / 提问卡 / 输入卡）。
 * 原 App.tsx chat 分支整体外移，只搬家不改行为。首页空会话分支见 home/HomeView。
 */
export const ChatView: React.FC<{
  activeTask: TaskSummary | null
  activeTaskId: string | null
  mcpConnectors: McpConnectorInfo[]
  toggleMcpConnector: (name: string, enabled?: boolean) => void
  refreshMcpConnectors: (force?: boolean) => Promise<void> | void
  running: boolean
  pendingInterrupt: PendingInterruptState | null
  resolveInterrupt: (taskId: string, decision: import('@shared/protocol').AgentDecision) => void
  pendingAskUser: PendingAskUserState | null
  submitUserAnswer: (taskId: string, answers: AskAnswer[]) => void
  composerCard: React.ReactNode
  sendError: string | null
  setSendError: (v: string | null) => void
  setDiagnosticsOpen: (v: boolean) => void
  todoOpen: boolean
  setTodoOpen: (v: boolean) => void
  latestTodos: TodoItem[]
  replacesComposer: boolean
  workbenchOpen: boolean
  setWorkbenchOpen: (v: boolean) => void
  openFilesManager: () => void
  handleOpenCharter: () => void
  openFilePreview: (path: string, title: string, opts?: { compareBeforePath?: string; compareMode?: boolean }) => void
  setInputText: (v: string) => void
  handleSend: (overrideText?: string) => void
  dispatchSend: (payload: {
    text: string
    attachments?: import('@shared/protocol').AgentAttachment[]
    annotations?: import('@shared/protocol').ModelAnnotationRef[]
    conversationRefs?: import('@shared/protocol').ConversationRef[]
    sceneParam?: import('@shared/protocol').SceneParam
    restore: () => void
  }) => void
  handleBranchTurn: (turnId: string) => void
}> = (props) => {
  const {
    activeTask,
    activeTaskId,
    mcpConnectors,
    toggleMcpConnector,
    refreshMcpConnectors,
    running,
    pendingInterrupt,
    resolveInterrupt,
    pendingAskUser,
    submitUserAnswer,
    composerCard,
    sendError,
    setSendError,
    setDiagnosticsOpen,
    todoOpen,
    setTodoOpen,
    latestTodos,
    replacesComposer,
    workbenchOpen,
    setWorkbenchOpen,
    openFilesManager,
    handleOpenCharter,
    openFilePreview,
    setInputText,
    handleSend,
    dispatchSend,
    handleBranchTurn
  } = props

  // 活动轮的 turns 由本组件直接订阅：流式 token 只让 ChatView 重渲染，不波及 App 整棵树
  const turns = useWorkspaceStore((s) =>
    s.activeTaskId ? (s.slices[s.activeTaskId]?.turns ?? EMPTY_TURNS) : EMPTY_TURNS
  )

  const scrollContainerRef = useRef<HTMLDivElement | null>(null)
  const historyMarks = useMemo(() => {
    let userNo = 0
    return turns.map((t) =>
      t.role === 'user'
        ? { id: t.id, kind: 'user' as const, text: t.text ?? '', turnNo: (userNo += 1) }
        : { id: t.id, kind: 'assistant' as const, text: t.content ?? '', turnNo: userNo || undefined }
    )
  }, [turns])
  const scrollBottomRef = useRef<HTMLDivElement | null>(null)
  const atBottomRef = useRef(true)
  const [atBottom, setAtBottom] = useState(true)
  const [summaryOpen, setSummaryOpen] = useState(false)

  // 新消息 / 交互卡出现：强制回底（用户需要看到最新内容或待办）。
  // 注意 atBottom 不进依赖：否则用户上翻时 effect 重跑会把滚动条拽回底部，形成死锁。
  useEffect(() => {
    scrollBottomRef.current?.scrollIntoView({ behavior: 'smooth' })
    atBottomRef.current = true
    setAtBottom(true)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [turns.length, pendingInterrupt, pendingAskUser])

  // 流式增量：只有用户本来就在底部时才跟随；用 auto 避免 smooth 动画追不上高频 token
  useEffect(() => {
    if (!atBottomRef.current) return
    scrollBottomRef.current?.scrollIntoView({ behavior: 'auto' })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [turns[turns.length - 1]])

  const errorBar = sendError && (
    <div className="px-4 pb-2">
      <div className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2 text-xs text-rose-700 flex items-center justify-between gap-2">
        <span>{sendError}</span>
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => setDiagnosticsOpen(true)}
            className="text-rose-600 hover:text-rose-800 underline underline-offset-2 cursor-pointer"
          >
            查看诊断
          </button>
          <button
            type="button"
            onClick={() => setSendError(null)}
            className="text-rose-500 hover:text-rose-800 cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>
    </div>
  )

  return (
    <>
      <header className="h-12 px-4 border-b border-line bg-surface/90 backdrop-blur-xs flex items-center justify-between gap-3 shrink-0">
        <div className="min-w-0 flex items-center gap-2.5">
          <h2 className="text-[14px] font-semibold text-ink truncate">
            {activeTask?.title ?? '空间设计工作台'}
          </h2>
          {activeTask?.rootDir && (
            <button
              type="button"
              onClick={() => void window.designAgent.shell.openPath(activeTask.rootDir)}
              title={`点击打开工作目录：${activeTask.rootDir}`}
              className="hidden sm:inline-block max-w-64 truncate px-2 py-0.5 rounded-chip bg-surface-hover border border-line/70 text-xs font-mono text-muted-ink hover:text-ink cursor-pointer transition-colors"
            >
              {activeTask.rootDir}
            </button>
          )}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {turns.some((t) => t.role === 'assistant') && (
            <Button onClick={() => setSummaryOpen(true)} title="运行摘要：模型/渠道/Token/工具时间线与失败点">
              <Activity className="w-3.5 h-3.5 text-muted-ink" />
              <span>运行摘要</span>
            </Button>
          )}
          <McpConnectorHeaderMenu
            connectors={mcpConnectors}
            onToggle={toggleMcpConnector}
            onRefresh={(force) => Promise.resolve(refreshMcpConnectors(force))}
          />
          <DeliveryPopover
            turns={turns}
            onPreviewDeliverable={(path, title) => openFilePreview(path, title)}
            onOpenFilesManager={openFilesManager}
          />
          {activeTask?.rootDir && (
            <Button onClick={handleOpenCharter} title="编辑工作区项目宪章 (DESIGN-AGENT.md)">
              <FileText className="w-3.5 h-3.5 text-muted-ink" />
              <span>项目宪章</span>
            </Button>
          )}
          <Button
            onClick={() => setWorkbenchOpen(!workbenchOpen)}
            title={workbenchOpen ? '收起工作台' : '打开工作台'}
            variant={workbenchOpen ? 'primary' : 'secondary'}
          >
            <PanelRight className="w-3.5 h-3.5" />
            <span>{workbenchOpen ? '收起工作台' : '打开工作台'}</span>
          </Button>
        </div>
      </header>

      <div className="flex-1 min-h-0 relative flex flex-col">
        {/* 消息流与历史定位条并排成行：定位条占固定宽布局列，不覆盖消息内容 */}
        <div className="flex-1 min-h-0 relative flex">
          <div
            ref={scrollContainerRef}
            onScroll={(e) => {
              const el = e.currentTarget
              const bottom = el.scrollHeight - el.scrollTop - el.clientHeight < 64
              atBottomRef.current = bottom
              setAtBottom(bottom)
            }}
            className="flex-1 min-w-0 min-h-0 overflow-y-auto px-4 py-6"
          >
            <div className="max-w-[780px] mx-auto space-y-6">
              {turns.map((item, idx) =>
                item.role === 'user' ? (
                  <div key={item.id} data-turn-id={item.id} className="flex flex-col items-end gap-2">
                    {((item.attachments && item.attachments.length > 0) ||
                      (item.annotations && item.annotations.length > 0) ||
                      (item.conversationRefs && item.conversationRefs.length > 0) ||
                      (item.mcp && item.mcp.length > 0)) && (
                      <div className="flex flex-wrap justify-end gap-1.5 max-w-[78%]">
                        {item.mcp?.map((m, i) => (
                          <span
                            key={`m_${i}`}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-50 border border-emerald-200 text-xs text-emerald-800"
                          >
                            🔌 {m.label}
                          </span>
                        ))}
                        {item.conversationRefs?.map((c, i) => (
                          <span
                            key={`c_${i}`}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-indigo-50 border border-indigo-200 text-xs text-indigo-800"
                          >
                            💬 引用：{c.title}
                          </span>
                        ))}
                        {item.annotations?.map((ann, i) => (
                          <span
                            key={`ann_${i}`}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-brand-soft border border-brand-border text-xs text-brand-deep"
                          >
                            📍 {ann.title} · {ann.count} 条批注
                          </span>
                        ))}
                        {item.attachments?.map((att, i) => (
                          <button
                            key={`att_${i}`}
                            type="button"
                            onClick={() => openFilePreview(att.path, att.name)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-surface border border-line text-xs text-secondary-ink hover:border-brand-border hover:text-brand cursor-pointer transition-colors"
                          >
                            📎 {att.name}
                          </button>
                        ))}
                      </div>
                    )}
                    {item.text && (
                      <div className="max-w-[78%] rounded-2xl bg-brand-soft/85 border border-brand-border/70 text-ink px-4 py-3 text-[14px] leading-relaxed shadow-2xs">
                        <div className="whitespace-pre-wrap break-words">{item.text}</div>
                      </div>
                    )}
                  </div>
                ) : (
                  <div key={item.id} data-turn-id={item.id}>
                  <AssistantTurnView
                    turn={item as Extract<PersistedTurnItem, { role: 'assistant' }>}
                    turnNumber={turns.slice(0, idx + 1).filter((t) => t.role === 'assistant').length}
                    isLastTurn={idx === turns.length - 1}
                    onPreviewDeliverable={(path, title, opts) => openFilePreview(path, title, opts)}
                    onPickSuggestion={(sugText) => setInputText(sugText)}
                    onReuseImage={(meta) => {
                      // 再来一张：提示词 + 画幅/种子/负向词/重绘强度一并回填，并恢复当次渠道
                      setInputText(
                        applyImageGenParams(meta.prompt, {
                          size: meta.size,
                          seed: meta.seed,
                          negative: meta.negative,
                          strength: meta.strength
                        })
                      )
                      useWorkspaceStore.getState().setPendingImageChannelId(meta.channelId ?? null)
                    }}
                    onContinueInterrupted={() => handleSend('请从上次中断的步骤继续执行剩余任务。')}
                    onRetry={() => {
                      if (running) {
                        setSendError('当前回合正在运行，请等它结束后再重试')
                        return
                      }
                      const prevUser = [...turns.slice(0, idx)]
                        .reverse()
                        .find((t) => t.role === 'user')
                      if (!prevUser || prevUser.role !== 'user') {
                        setSendError('没有找到可重试的用户消息')
                        return
                      }
                      dispatchSend({
                        text: prevUser.text,
                        attachments: prevUser.attachments,
                        annotations: prevUser.annotations,
                        conversationRefs: prevUser.conversationRefs,
                        sceneParam: prevUser.sceneParam,
                        restore: () => setInputText(prevUser.text)
                      })
                    }}
                    onShowDiagnostics={() => setDiagnosticsOpen(true)}
                    onBranch={() => handleBranchTurn(item.id)}
                  />
                  </div>
                )
              )}
              <div ref={scrollBottomRef} />
            </div>
          </div>

          <ChatHistoryRail containerRef={scrollContainerRef} marks={historyMarks} />

          {!atBottom && turns.length > 0 && (
            <button
              type="button"
              onClick={() => scrollBottomRef.current?.scrollIntoView({ behavior: 'smooth' })}
              aria-label="回到底部"
              className="absolute left-1/2 -translate-x-1/2 bottom-3 z-20 w-8 h-8 rounded-full border border-line bg-surface text-secondary-ink hover:bg-surface-hover shadow-sm flex items-center justify-center cursor-pointer transition-colors"
            >
              <ChevronDown className="w-4 h-4" />
            </button>
          )}
        </div>

        <TaskRunSummaryModal
        open={summaryOpen}
        onClose={() => setSummaryOpen(false)}
        turns={turns}
        taskTitle={activeTask?.title}
      />

      <div className="max-w-[780px] w-full mx-auto">
          {errorBar}

          {latestTodos.length > 0 && !pendingInterrupt && !replacesComposer && !sendError && (
            <TodoBar
              todos={latestTodos}
              running={running}
              attached={!replacesComposer}
              open={todoOpen}
              onOpenChange={setTodoOpen}
            />
          )}

          {pendingInterrupt && activeTaskId && (
            <InterruptCard
              message={pendingInterrupt.message}
              delta={pendingInterrupt.delta}
              actions={pendingInterrupt.actions}
              onDecide={(decision) => resolveInterrupt(activeTaskId, decision)}
            />
          )}

          {pendingAskUser && activeTaskId && (
            <ClarifyCard
              key={pendingAskUser.id ?? pendingAskUser.requestId}
              questions={pendingAskUser.questions}
              interaction={pendingAskUser.interaction}
              onSubmit={(answers) => submitUserAnswer(activeTaskId, answers)}
            />
          )}

          {composerCard}
        </div>
      </div>
    </>
  )
}
