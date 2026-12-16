import React, { useEffect, useState } from 'react'
import {
  AlertCircle,
  ArrowRight,
  BookOpen,
  Check,
  ChevronRight,
  Copy,
  GitFork,
  LoaderCircle,
  Quote,
  RotateCcw,
  Stethoscope,
  ThumbsDown,
  ThumbsUp
} from 'lucide-react'
import clsx from 'clsx'
import type { PersistedTurnItem, ToolCallRecord } from '@shared/ipc'
import type { RegulationChunk, RegulationToolData } from '@shared/protocol'
import { MarkdownRenderer } from './MarkdownRenderer'
import { RegulationReaderModal } from './RegulationReaderModal'
import {
  RegulationEvidenceDrawer,
  collectRegulationTurnData
} from './RegulationEvidenceDrawer'
import { RegulationBookView } from './RegulationBookView'
import { useWindowPresence } from '../hooks/useWindowPresence'
import { ToolCallItem } from './assistantTurn/ToolCallItem'
import { DeliverableCard } from './assistantTurn/DeliverableCard'
import type { PreviewDeliverableFn, ReuseImageMeta } from './assistantTurn/types'

export type { ReuseImageMeta } from './assistantTurn/types'

function formatDuration(ms?: number): string {
  if (ms === undefined || !Number.isFinite(ms) || ms < 0) return ''
  const totalSec = Math.max(1, Math.floor(ms / 1000))
  const m = Math.floor(totalSec / 60)
  const s = totalSec % 60
  if (m <= 0) return `${s}s`
  return `${m}m ${s}s`
}

const FEEDBACK_STORAGE_KEY = 'design-agent:turn-feedback'

/** 点赞/点踩记录在本地（按轮次 id），重渲染、切换会话后仍保留 */
function readTurnFeedback(turnId: string): 'up' | 'down' | null {
  try {
    const raw = localStorage.getItem(FEEDBACK_STORAGE_KEY)
    if (!raw) return null
    const map = JSON.parse(raw) as Record<string, 'up' | 'down'>
    return map[turnId] ?? null
  } catch {
    return null
  }
}

function writeTurnFeedback(turnId: string, value: 'up' | 'down' | null): void {
  try {
    const raw = localStorage.getItem(FEEDBACK_STORAGE_KEY)
    const map = raw ? (JSON.parse(raw) as Record<string, 'up' | 'down'>) : {}
    if (value) map[turnId] = value
    else delete map[turnId]
    localStorage.setItem(FEEDBACK_STORAGE_KEY, JSON.stringify(map))
  } catch {
    // 本地存储不可用时忽略
  }
}

interface AssistantTurnViewProps {
  turn: Extract<PersistedTurnItem, { role: 'assistant' }>
  /** 这是第几轮助手回复（从 1 开始），用于轮次标识与引用 */
  turnNumber?: number
  isLastTurn: boolean
  onPreviewDeliverable: PreviewDeliverableFn
  onPickSuggestion: (text: string) => void
  /** 「再来一张」：带上出图参数回填输入区（size/seed/负向词/强度 + 单次渠道） */
  onReuseImage?: (meta: ReuseImageMeta) => void
  onContinueInterrupted?: () => void
  onRetry?: () => void
  /** 追问分支：从当前回答分叉出一个继承上下文的新任务继续问 */
  onBranch?: () => void
  /** 打开错误诊断面板（读取工作区里落盘的结构化诊断） */
  onShowDiagnostics?: () => void
}

export const AssistantTurnView: React.FC<AssistantTurnViewProps> = ({
  turn,
  turnNumber,
  isLastTurn,
  onPreviewDeliverable,
  onPickSuggestion,
  onReuseImage,
  onContinueInterrupted,
  onRetry,
  onBranch,
  onShowDiagnostics
}) => {
  const [traceOpen, setTraceOpen] = useState(false)
  const [reasoningOpen, setReasoningOpen] = useState(false)
  const [copiedAnswer, setCopiedAnswer] = useState(false)
  const [feedback, setFeedback] = useState<'up' | 'down' | null>(() => readTurnFeedback(turn.id))
  const [copiedRef, setCopiedRef] = useState(false)
  const [nowTs, setNowTs] = useState(() => Date.now())
  // 正文 <source>cite</source> 引用芯片点开的规范原文阅读器
  const [bodyCite, setBodyCite] = useState<string | null>(null)
  // 规范引用抽屉与整本定位
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [bookTarget, setBookTarget] = useState<{ standardNo: string; clauseId: string } | null>(null)
  const regTurn = React.useMemo(() => collectRegulationTurnData(turn.toolCalls), [turn.toolCalls])
  /**
   * 后置门禁：本轮真正检索到过的条号。正文里 <source> 引了集合外的条号时，
   * 芯片会标成「未核实」——模型凭记忆补条号是规范问答最危险的幻觉。
   */
  const openPdfAtPage = React.useCallback(
    (path: string, page: number): void => {
      const title = path.split(/[\\/]/).pop() ?? 'PDF'
      onPreviewDeliverable(path, title)
      // 预览面板打开后按 path 匹配跳页，避免把别的文件的页码套上去
      window.dispatchEvent(new CustomEvent('design-agent:pdf-goto-page', { detail: { path, page } }))
      setBodyCite(null)
    },
    [onPreviewDeliverable]
  )

  const verifiedCites = React.useMemo(() => {
    const set = new Set<string>()
    for (const tc of turn.toolCalls) {
      const data = tc.toolData as
        | { kind?: string; retrievedChunks?: Array<{ cite?: string }> }
        | undefined
      if (data?.kind !== 'regulation_chunks' || !Array.isArray(data.retrievedChunks)) continue
      for (const chunk of data.retrievedChunks) {
        if (chunk?.cite) set.add(chunk.cite)
      }
    }
    return set
  }, [turn.toolCalls])

  const toggleFeedback = (next: 'up' | 'down'): void => {
    const value = feedback === next ? null : next
    setFeedback(value)
    writeTurnFeedback(turn.id, value)
  }

  const isStreaming = turn.status === 'streaming'
  const hasReasoning = turn.reasoning.trim().length > 0
  const hasProcess = turn.toolCalls.length > 0 || hasReasoning
  const processOpen = isStreaming || traceOpen

  // 流式秒表：窗口隐藏/失焦时暂停跳动（presence），回到前台立即恢复；耗时按 createdAt 计算，不受暂停影响
  const presence = useWindowPresence()
  useEffect(() => {
    if (!isStreaming || presence !== 'active') return
    setNowTs(Date.now())
    const timer = setInterval(() => setNowTs(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [isStreaming, presence])

  useEffect(() => {
    if (isStreaming) setTraceOpen(false)
  }, [isStreaming])

  const elapsedMs = isStreaming
    ? Math.max(0, nowTs - turn.createdAt)
    : turn.finishedAt && turn.finishedAt >= turn.createdAt
      ? turn.finishedAt - turn.createdAt
      : undefined
  const elapsedLabel = formatDuration(elapsedMs)

  const statusLabel = isStreaming
    ? '处理中'
    : turn.status === 'error'
      ? '失败'
      : turn.status === 'aborted'
        ? '已停止'
        : '已处理'
  const statusMeta =
    turn.status === 'error' ? '· 已中断' : elapsedLabel

  const imageDeliverables = (turn.deliverables ?? []).filter((d) => d.kind === 'image')
  const docDeliverables = (turn.deliverables ?? []).filter((d) => d.kind !== 'image')
  // 交付图卡快捷操作：按路径找回当时的生图提示词
  const genByPath = new Map<string, ReuseImageMeta>()
  for (const tc of turn.toolCalls ?? []) {
    const td = tc.toolData as
      | {
          kind?: string
          imagePath?: string
          imagePaths?: string[]
          prompt?: string
          size?: string
          seed?: number
          negativePrompt?: string
          strength?: number
          channelId?: string
        }
      | undefined
    if (td?.kind === 'generate_image' && td.prompt) {
      const meta: ReuseImageMeta = {
        prompt: td.prompt,
        ...(td.size ? { size: td.size } : {}),
        ...(td.seed !== undefined ? { seed: td.seed } : {}),
        ...(td.negativePrompt ? { negative: td.negativePrompt } : {}),
        ...(td.strength !== undefined ? { strength: td.strength } : {}),
        ...(td.channelId ? { channelId: td.channelId } : {})
      }
      // 批量出图时 imagePaths 含全部成图，逐张登记，让每张交付卡都能「再来一张 / 查看提示词」
      const paths = td.imagePaths?.length ? td.imagePaths : td.imagePath ? [td.imagePath] : []
      for (const p of paths) genByPath.set(p.replace(/\\/g, '/'), meta)
    }
  }

  const copyTurnRef = async (): Promise<void> => {
    const firstLine = turn.content.trim().split(/\r?\n/)[0] ?? ''
    const ref = `第 ${turnNumber ?? '?'} 轮${firstLine ? `：${firstLine.slice(0, 40)}` : ''}`
    try {
      await navigator.clipboard.writeText(ref)
      setCopiedRef(true)
      setTimeout(() => setCopiedRef(false), 1500)
    } catch {
      // ignore clipboard errors
    }
  }

  const copyAnswer = async (): Promise<void> => {
    const text = turn.content.trim()
    if (!text) return
    await navigator.clipboard.writeText(text)
    setCopiedAnswer(true)
    setTimeout(() => setCopiedAnswer(false), 1500)
  }

  return (
    <div className="space-y-3 text-[15px] text-ink">
      {/* 折叠式单行执行态摘要（TaskStatusRow：默认折叠为「已处理 5m 48s >」 / 「失败 · 已中断 >」） */}
      {hasProcess && (
        <div className="space-y-2.5">
          <button
            type="button"
            onClick={() => !isStreaming && setTraceOpen((v) => !v)}
            aria-expanded={processOpen}
            title={processOpen ? '收起处理过程' : '展开处理过程'}
            className={clsx(
              'inline-flex items-center gap-1.5 text-[13px] select-none transition-colors',
              !isStreaming && 'cursor-pointer hover:opacity-80'
            )}
          >
            {turnNumber ? (
              <span className="text-[11px] font-medium text-subtle-ink tabular-nums">#{turnNumber}</span>
            ) : null}
            <span className="font-semibold text-ink">{statusLabel}</span>
            {statusMeta && <span className="text-subtle-ink tabular-nums">{statusMeta}</span>}
            {!isStreaming && (
              <ChevronRight
                className={clsx(
                  'w-3.5 h-3.5 text-subtle-ink transition-transform',
                  processOpen && 'rotate-90'
                )}
              />
            )}
          </button>

          {processOpen && (
            <div className="ml-1.5 pl-4 border-l border-dashed border-line space-y-2">
              {hasReasoning && (
                <div className="space-y-1">
                  <button
                    type="button"
                    onClick={() => setReasoningOpen((v) => !v)}
                    className="inline-flex items-center gap-1.5 text-xs text-subtle-ink hover:text-secondary-ink cursor-pointer"
                  >
                    <span className="font-medium text-secondary-ink">
                      {isStreaming && !turn.content ? '深度思考中…' : '已深度思考'}
                    </span>
                    <ChevronRight
                      className={clsx(
                        'w-3.5 h-3.5 text-subtle-ink transition-transform',
                        reasoningOpen && 'rotate-90'
                      )}
                    />
                  </button>
                  {reasoningOpen && (
                    <div className="rounded-xl border border-line/70 bg-surface-muted/70 px-3 py-2 text-xs text-muted-ink whitespace-pre-wrap leading-relaxed max-h-64 overflow-y-auto">
                      {turn.reasoning}
                    </div>
                  )}
                </div>
              )}

              {turn.toolCalls.length > 0 && (
                <div className="space-y-1.5">
                  {turn.toolCalls.map((tc) => (
                    <ToolCallItem
                      key={tc.id}
                      tc={tc}
                      onPreviewDeliverable={onPreviewDeliverable}
                      turnStreaming={turn.status === 'streaming'}
                    />
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* 主回答内容（直接铺在白底，无边框/黑色头像框） */}
      {turn.content ? (
        <div className="design-agent-markdown text-[15px] leading-[1.7] text-ink">
          <MarkdownRenderer
            content={turn.content}
            onOpenCitation={setBodyCite}
            {...(verifiedCites.size > 0 ? { verifiedCites } : {})}
          />
        </div>
      ) : isStreaming && !hasProcess ? (
        <div className="inline-flex items-center gap-2 text-[13px] text-subtle-ink">
          <LoaderCircle className="w-3.5 h-3.5 animate-spin text-subtle-ink" />
          <span>思考中…</span>
        </div>
      ) : null}

      {/* 规范依据入口：打开引用抽屉看命中条文与证据登记状态 */}
      {(regTurn.chunks.length > 0 || regTurn.evidence) && (
        <div className="flex items-center gap-2 pt-1">
          <button
            type="button"
            onClick={() => setDrawerOpen(true)}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-emerald-200 bg-emerald-50 text-xs text-emerald-800 hover:bg-emerald-100 cursor-pointer"
          >
            <BookOpen className="w-3.5 h-3.5" />
            <span>
              规范依据 · 命中 {regTurn.chunks.length} 条
              {regTurn.verifiedCites.size > 0 ? ` · 已核验 ${regTurn.verifiedCites.size} 条` : ''}
              {regTurn.evidence
                ? regTurn.evidence.status === 'accepted'
                  ? ' · 证据已登记'
                  : regTurn.evidence.status === 'unverified' ? ' · 证据未核实' : ' · 证据待补证'
                : ''}
            </span>
          </button>
        </div>
      )}

      {/* 交付到成果区 · N 个文件 */}
      {turn.deliverables && turn.deliverables.length > 0 && (
        <div className="pt-1 space-y-2.5">
          <div className="text-xs font-medium text-subtle-ink">
            交付到成果区 · {turn.deliverables.length} 个文件
          </div>
          {docDeliverables.length > 0 && (
            <div className="space-y-2.5">
              {docDeliverables.map((item, idx) => (
                <DeliverableCard key={`doc-${idx}`} item={item} onPreview={onPreviewDeliverable} />
              ))}
            </div>
          )}
          {imageDeliverables.length > 0 && (
            <div
              className={clsx(
                'grid gap-2.5',
                imageDeliverables.length >= 3
                  ? 'grid-cols-1 sm:grid-cols-3'
                  : imageDeliverables.length === 2
                    ? 'grid-cols-1 sm:grid-cols-2'
                    : 'grid-cols-1'
              )}
            >
              {imageDeliverables.map((item, idx) => (
                <DeliverableCard
                  key={`img-${idx}`}
                  item={item}
                  onPreview={onPreviewDeliverable}
                  genMeta={genByPath.get(item.path.replace(/\\/g, '/'))}
                  onReuseImage={onReuseImage}
                  onReusePrompt={onPickSuggestion}
                />
              ))}
            </div>
          )}
        </div>
      )}

      {/* 错误横幅（红底/红字告警条 + 重试） */}
      {turn.status === 'error' && (
        <div className="space-y-2">
          <div className="flex items-start gap-2 rounded-xl border border-rose-200/80 bg-rose-50/70 px-3.5 py-2.5 text-[13px] text-rose-600">
            <AlertCircle className="w-4 h-4 text-rose-500 shrink-0 mt-0.5" />
            <span className="whitespace-pre-wrap leading-relaxed">
              {turn.errorMessage || '任务执行意外中断，请重试。'}
            </span>
          </div>
          {((isLastTurn && onRetry) || onShowDiagnostics) && (
            <div className="flex items-center gap-2.5">
              {isLastTurn && onRetry && (
                <>
                  <button
                    type="button"
                    onClick={onRetry}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-surface px-3 py-1 text-xs text-secondary-ink hover:bg-surface-hover cursor-pointer transition-colors"
                  >
                    <RotateCcw className="w-3.5 h-3.5 text-subtle-ink" />
                    <span>重试</span>
                  </button>
                  <span className="text-xs text-subtle-ink">将沿用本轮输入重新发送一条消息</span>
                </>
              )}
              {onShowDiagnostics && (
                <button
                  type="button"
                  onClick={onShowDiagnostics}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-surface px-3 py-1 text-xs text-secondary-ink hover:bg-surface-hover cursor-pointer transition-colors"
                >
                  <Stethoscope className="w-3.5 h-3.5 text-rose-500" />
                  <span>查看诊断</span>
                </button>
              )}
            </div>
          )}
        </div>
      )}

      {/* 中断态 */}
      {turn.status === 'aborted' && (
        <div className="inline-flex items-center gap-2 text-xs text-subtle-ink">
          <span>已停止</span>
          {isLastTurn && onContinueInterrupted && (
            <button
              type="button"
              onClick={onContinueInterrupted}
              className="inline-flex items-center gap-1 rounded-full border border-line bg-surface px-2.5 py-0.5 text-xs text-secondary-ink hover:bg-surface-hover cursor-pointer"
            >
              继续生成
            </button>
          )}
        </div>
      )}

      {/* 底部操作图标栏（复制 / 点赞 / 点踩） */}
      {turn.status === 'completed' && (turn.content.trim() || (turn.deliverables?.length ?? 0) > 0) && (
        <div className="flex items-center gap-1 pt-0.5 text-subtle-ink">
          <button
            type="button"
            onClick={() => void copyAnswer()}
            title="复制"
            aria-label="复制"
            className="p-1.5 rounded-lg hover:bg-surface-hover hover:text-secondary-ink cursor-pointer transition-colors"
          >
            {copiedAnswer ? (
              <Check className="w-4 h-4 text-emerald-600" />
            ) : (
              <Copy className="w-4 h-4" />
            )}
          </button>
          {turnNumber ? (
            <button
              type="button"
              onClick={() => void copyTurnRef()}
              title={`复制第 ${turnNumber} 轮的引用`}
              aria-label="复制轮次引用"
              className="p-1.5 rounded-lg hover:bg-surface-hover hover:text-secondary-ink cursor-pointer transition-colors"
            >
              {copiedRef ? <Check className="w-4 h-4 text-emerald-600" /> : <Quote className="w-4 h-4" />}
            </button>
          ) : null}
          {onBranch && (
            <button
              type="button"
              onClick={onBranch}
              title="从这条回答分叉出新任务继续追问（继承此前的对话上下文）"
              aria-label="追问分支"
              className="p-1.5 rounded-lg hover:bg-surface-hover hover:text-secondary-ink cursor-pointer transition-colors"
            >
              <GitFork className="w-4 h-4" />
            </button>
          )}
          <button
            type="button"
            onClick={() => toggleFeedback('up')}
            title="有帮助"
            aria-label="点赞"
            className={clsx(
              'p-1.5 rounded-lg hover:bg-surface-hover cursor-pointer transition-colors',
              feedback === 'up' ? 'text-ink' : 'hover:text-secondary-ink'
            )}
          >
            <ThumbsUp className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => toggleFeedback('down')}
            title="需改进"
            aria-label="点踩"
            className={clsx(
              'p-1.5 rounded-lg hover:bg-surface-hover cursor-pointer transition-colors',
              feedback === 'down' ? 'text-ink' : 'hover:text-secondary-ink'
            )}
          >
            <ThumbsDown className="w-4 h-4" />
          </button>
          {turn.usage && turn.usage.totalTokens > 0 && (() => {
            const netTokens = Math.max(0, turn.usage.totalTokens - turn.usage.cacheReadTokens)
            const fmtTok = (n: number): string => (n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n))
            const cachePct =
              turn.usage.inputTokens > 0
                ? Math.min(100, Math.round((turn.usage.cacheReadTokens / turn.usage.inputTokens) * 100))
                : 0
            return (
              <span
                className="ml-2 text-xs text-subtle-ink hover:text-muted-ink transition-colors"
                title={`本轮 ${turn.usage.modelCalls} 次模型调用 · 总输入 ${turn.usage.inputTokens.toLocaleString()}（缓存命中 ${turn.usage.cacheReadTokens.toLocaleString()}，省 ${cachePct}%）· 输出 ${turn.usage.outputTokens.toLocaleString()}`}
              >
                实耗 {fmtTok(netTokens)} tok{cachePct > 0 ? ` · 缓存 ${cachePct}%` : ''}
              </span>
            )
          })()}
        </div>
      )}

      {/* 下一步建议胶囊 */}
      {isLastTurn && turn.status === 'completed' && turn.suggestions && turn.suggestions.length > 0 && (
        <ul className="pt-1 flex flex-col items-start gap-1.5" aria-label="下一步建议">
          {turn.suggestions.map((item) => (
            <li key={item}>
              <button
                type="button"
                onClick={() => onPickSuggestion(item)}
                title="填入输入框"
                className="inline-flex items-center gap-2 px-3 py-1.5 rounded-xl border border-line bg-surface hover:border-line-strong hover:bg-surface-hover text-xs text-secondary-ink transition-all cursor-pointer"
              >
                <span>{item}</span>
                <ArrowRight className="w-3.5 h-3.5 text-subtle-ink" />
              </button>
            </li>
          ))}
        </ul>
      )}

      {/* 正文引用芯片点开的规范原文：优先用本轮工具结果里同 cite 的条文兜底，
          本地语料没有条文级结构时（fallback 为 null）阅读器仍会按 cite 现查 */}
      {bodyCite && (
        <RegulationReaderModal
          cite={bodyCite}
          fallback={findRegulationChunk(turn.toolCalls, bodyCite)}
          onClose={() => setBodyCite(null)}
          onOpenPdf={openPdfAtPage}
        />
      )}

      {/* 规范引用抽屉：命中条文 + 证据登记状态 */}
      {drawerOpen && (
        <RegulationEvidenceDrawer
          data={regTurn}
          onClose={() => setDrawerOpen(false)}
          onOpenClause={(chunk) => setBodyCite(chunk.cite)}
          onOpenBook={(standardNo, clauseId) => setBookTarget({ standardNo, clauseId })}
        />
      )}
      {bookTarget && (
        <RegulationBookView
          standardNo={bookTarget.standardNo}
          initialClauseId={bookTarget.clauseId}
          onClose={() => setBookTarget(null)}
          onOpenPdf={openPdfAtPage}
        />
      )}
    </div>
  )
}

/** 在本轮工具结果（regulation_chunks）里按 cite 找条文，供正文引用阅读器兜底 */
function findRegulationChunk(
  toolCalls: ToolCallRecord[],
  cite: string
): RegulationChunk | null {
  for (const tc of toolCalls) {
    const data = tc.toolData as RegulationToolData | undefined
    if (data && typeof data === 'object' && (data as { kind?: string }).kind === 'regulation_chunks') {
      const hit = data.retrievedChunks?.find((chunk) => chunk.cite === cite)
      if (hit) return hit
    }
  }
  return null
}
