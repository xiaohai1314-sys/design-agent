import React, { useEffect, useMemo, useRef, useState } from 'react'
import { CornerUpLeft, Loader2, SendHorizonal, X } from 'lucide-react'
import { buildSideAskContext, buildSideAskHistory, type SideAskEntry } from '../../sideAsk'
import { useWorkspaceStore } from '../../store/useWorkspaceStore'
import { MarkdownRenderer } from '../MarkdownRenderer'

/**
 * btw 侧问面板：与主任务有关联的侧支问答通道。
 * - 提问时把主会话只读上下文摘要（近期回合 + 待办进度 + 运行状态，拼装口径见 sideAsk.ts）
 *   随请求带给运行时的一次性模型调用，所以问「为什么这么做」「X 进展如何」答得上来；
 * - 问答只留在本面板：不写入主任务 turns、不改变主任务执行，主任务运行中也能问；
 * - 「Add to main conversation」是唯一的过桥动作：用户点某条侧问消息下的按钮后，
 *   这条原话直接加入主对话——运行中的回合在下一步就能看到，不排队；不点就永远只留在 btw 里。
 */
export const SideAskPanel: React.FC<{
  open: boolean
  onClose: () => void
  /** 把一条 btw 侧问原话加入主对话；返回给用户的状态文案（已加入 / 已发送） */
  onAppendRequest: (text: string) => Promise<string>
}> = ({ open, onClose, onAppendRequest }) => {
  const activeTaskId = useWorkspaceStore((s) => s.activeTaskId)
  const slice = useWorkspaceStore((s) => (s.activeTaskId ? s.slices[s.activeTaskId] : undefined))
  const activeTask = useWorkspaceStore((s) => s.tasks.find((t) => t.id === s.activeTaskId))

  const [entries, setEntries] = useState<SideAskEntry[]>([])
  const [input, setInput] = useState('')
  const [busy, setBusy] = useState(false)
  const [appendBusyId, setAppendBusyId] = useState<string | null>(null)
  const [statusLine, setStatusLine] = useState<string | null>(null)
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const inputRef = useRef<HTMLTextAreaElement | null>(null)
  // 请求序号：切任务时自增，旧任务在途的旁问回答返回后直接丢弃，不写进新任务面板
  const reqSeqRef = useRef(0)
  // 任务纪元：只在切换任务时递增，专供 append 使用——新提问不该让「追加到主任务」的
  // finally 跳过清空，否则按钮会永久停在禁用态
  const taskEpochRef = useRef(0)

  useEffect(() => {
    if (open) inputRef.current?.focus()
  }, [open ])

  // 旁问历史只属于发起它的任务：切换任务时清空并作废在途请求，避免上一任务的问答串到新任务里
  useEffect(() => {
    reqSeqRef.current += 1
    taskEpochRef.current += 1
    setEntries([])
    setInput('')
    setStatusLine(null)
    setAppendBusyId(null)
    setBusy(false)
  }, [activeTaskId])

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight })
  }, [entries, busy])

  const contextMeta = useMemo(() => {
    if (!slice) return null
    return buildSideAskContext(
      slice.turns.map((t) =>
        t.role === 'user'
          ? { role: 'user' as const, text: t.text }
          : {
              role: 'assistant' as const,
              content: t.content,
              reasoning: t.reasoning,
              toolCalls: t.toolCalls?.map((c) => ({ name: c.name })),
              status: t.status
            }
      ),
      slice.latestTodos,
      slice.running
    ).meta
  }, [slice])

  if (!open) return null

  const ask = async (): Promise<void> => {
    const question = input.trim()
    if (!question || busy) return
    const seq = ++reqSeqRef.current
    const userEntry: SideAskEntry = {
      id: `sa-${Date.now()}-${entries.length}`,
      role: 'user',
      text: question
    }
    const nextEntries = [...entries, userEntry]
    setEntries(nextEntries)
    setInput('')
    setBusy(true)
    setStatusLine(null)
    // 上下文摘要在发送瞬间按主会话最新状态拼装（主任务可能正在跑，待办/回合都在变）
    const digest = slice
      ? buildSideAskContext(
          slice.turns.map((t) =>
            t.role === 'user'
              ? { role: 'user' as const, text: t.text }
              : {
                  role: 'assistant' as const,
                  content: t.content,
                  reasoning: t.reasoning,
                  toolCalls: t.toolCalls?.map((c) => ({ name: c.name })),
                  status: t.status
                }
          ),
          slice.latestTodos,
          slice.running
        ).digest
      : undefined
    try {
      const res = await window.designAgent.agent.sideAsk({
        threadId: activeTaskId ?? '',
        question,
        history: buildSideAskHistory(entries),
        contextDigest: digest
      })
      if (seq !== reqSeqRef.current) return
      if (res.ok && res.text) {
        setEntries((prev) => [
          ...prev,
          { id: `sa-a-${Date.now()}`, role: 'assistant', text: res.text as string }
        ])
      } else {
        setStatusLine(`btw failed: ${res.error ?? 'the model returned no content'}`)
      }
    } catch (err) {
      if (seq !== reqSeqRef.current) return
      setStatusLine(`btw failed: ${err instanceof Error ? err.message : String(err)}`)
    } finally {
      if (seq === reqSeqRef.current) setBusy(false)
    }
  }

  const append = async (entry: SideAskEntry): Promise<void> => {
    const epoch = taskEpochRef.current
    setAppendBusyId(entry.id)
    try {
      const note = await onAppendRequest(entry.text)
      if (epoch !== taskEpochRef.current) return
      setEntries((prev) => prev.map((e) => (e.id === entry.id ? { ...e, appended: true } : e)))
      setStatusLine(note)
    } catch (err) {
      if (epoch !== taskEpochRef.current) return
      setStatusLine(`Append failed: ${err instanceof Error ? err.message : String(err)}`)
    } finally {
      if (epoch === taskEpochRef.current) setAppendBusyId(null)
    }
  }

  return (
    <div className="fixed right-4 bottom-24 z-50 flex max-h-[62vh] w-[348px] flex-col rounded-2xl border border-line bg-surface shadow-2xl">
      <div className="flex items-start justify-between gap-2 border-b border-line px-3.5 py-2.5">
        <div className="min-w-0">
          <div className="text-[13px] font-semibold text-ink">btw</div>
          <div className="mt-0.5 truncate text-[11px] text-subtle-ink" title={activeTask?.title}>
            {activeTask
              ? `Linked task: ${activeTask.title}`
              : 'No linked task (answers carry no main-session context)'}
          </div>
          {contextMeta && contextMeta.turnCount > 0 && (
            <div className="mt-0.5 text-[11px] text-subtle-ink">
              Answers include the last {contextMeta.turnCount} main-session turns
              {contextMeta.hasTodos ? ' + todo progress' : ''} (read-only, does not affect the main task)
            </div>
          )}
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close btw"
          className="shrink-0 rounded-lg p-1 text-muted-ink hover:bg-surface-hover hover:text-ink cursor-pointer"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      <div ref={scrollRef} className="min-h-0 flex-1 space-y-3 overflow-y-auto px-3.5 py-3">
        {entries.length === 0 && (
          <div className="text-[12px] leading-relaxed text-subtle-ink">
            Ask a side question about the main task's progress or decisions. Answers stay in this
            panel; click “Add to main conversation” under a message to put it into the main chat
            without queueing.
          </div>
        )}
        {entries.map((e) =>
          e.role === 'user' ? (
            <div key={e.id} className="flex flex-col items-end gap-1">
              <div className="max-w-[88%] rounded-2xl bg-brand-soft/85 border border-brand-border/70 px-3 py-2 text-[12.5px] leading-relaxed text-ink whitespace-pre-wrap break-words">
                {e.text}
              </div>
              {e.appended ? (
                <span className="text-[11px] text-emerald-600">Added to main conversation</span>
              ) : (
                <button
                  type="button"
                  disabled={appendBusyId !== null}
                  onClick={() => void append(e)}
                  className="inline-flex items-center gap-1 rounded-lg px-1.5 py-0.5 text-[11px] text-brand hover:bg-brand-soft disabled:opacity-50 cursor-pointer"
                  title="Put this text into the main conversation immediately, without queueing"
                >
                  <CornerUpLeft className="h-3 w-3" />
                  {appendBusyId === e.id ? 'Adding…' : 'Add to main conversation'}
                </button>
              )}
            </div>
          ) : (
            <div
              key={e.id}
              className="max-w-[94%] rounded-2xl bg-surface-muted border border-line/70 px-3 py-2 text-[12.5px] leading-relaxed text-ink"
            >
              <MarkdownRenderer content={e.text} />
            </div>
          )
        )}
        {busy && (
          <div className="flex items-center gap-1.5 text-[12px] text-subtle-ink">
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
            btw thinking…
          </div>
        )}
      </div>

      {statusLine && (
        <div className="border-t border-line px-3.5 py-1.5 text-[11.5px] text-secondary-ink">
          {statusLine}
        </div>
      )}

      <div className="flex items-end gap-2 border-t border-line px-3 py-2.5">
        <textarea
          ref={inputRef}
          rows={2}
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault()
              void ask()
            }
          }}
          placeholder="Ask about the main task's progress or decisions…"
          className="min-w-0 flex-1 resize-none bg-transparent text-[13px] text-ink placeholder:text-subtle-ink outline-none leading-relaxed"
        />
        <button
          type="button"
          disabled={!input.trim() || busy}
          onClick={() => void ask()}
          aria-label="Send side question"
          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-brand text-white hover:bg-brand-hover disabled:bg-line cursor-pointer disabled:cursor-not-allowed"
        >
          <SendHorizonal className="h-4 w-4" />
        </button>
      </div>
    </div>
  )
}
