import type { PersistedTurnItem } from '@shared/ipc'

type AssistantTurn = Extract<PersistedTurnItem, { role: 'assistant' }>

const GENERIC_RESUME = '请从上次中断的步骤继续执行剩余任务。'
const RESUME_PREFIX = '【继续上次中断的任务】'
const LEGACY_RESUME = '请从上次中断的步骤继续执行剩余任务。'

/** 这条用户消息是不是「继续生成」生成的（含旧版通用文案） */
export function isResumeMessage(text?: string): boolean {
  const t = (text ?? '').trim()
  return t === LEGACY_RESUME || t.startsWith(RESUME_PREFIX)
}

/**
 * 找这次「继续」对应的原始中断回合，避免沿用中间续接时跑偏的待办。
 */
export function findResumeSource(
  turns: PersistedTurnItem[],
  idx: number
): AssistantTurn | null {
  const current = turns[idx]
  if (!current || current.role !== 'assistant') return null
  let source: AssistantTurn = current
  let i = idx
  while (i - 2 >= 0) {
    const prevUser = turns[i - 1]
    const prevAssistant = turns[i - 2]
    if (prevUser.role !== 'user' || !isResumeMessage(prevUser.text)) break
    if (prevAssistant.role !== 'assistant' || prevAssistant.status !== 'aborted') break
    source = prevAssistant
    i -= 2
  }
  return source
}

function shortLabel(value: string | undefined, max = 40): string {
  const text = (value ?? '').replace(/\s+/g, ' ').trim()
  if (!text) return ''
  return text.length > max ? `${text.slice(0, max)}…` : text
}

function toolCallLabel(tc: AssistantTurn['toolCalls'][number]): string {
  const detail = shortLabel(tc.delta || tc.message)
  return detail ? `${tc.name}（${detail}）` : tc.name
}

/**
 * 「继续生成」不是简单重发一句「请继续」：中断回合的待办、最近完成的工具、
 * 卡住的工具和上一轮最后说明都要带上，否则模型只能从残缺历史里猜，
 * 容易重做已完成步骤或接错任务（毛坯设计里就出现过重审已审图片、改去重出别的方案）。
 */
export function buildResumePrompt(turn: AssistantTurn, originalRequest?: string): string {
  const lines: string[] = ['【继续上次中断的任务】']

  const request = shortLabel(originalRequest, 600)
  if (request) lines.push(`原始用户需求：${request}`)

  const pending = (turn.todos ?? []).filter(
    (t) => t.status === 'in_progress' || t.status === 'pending'
  )
  if (pending.length > 0) {
    lines.push('未完成任务：')
    for (const t of pending) {
      lines.push(`- ${t.content}（${t.status === 'in_progress' ? '进行中' : '待办'}）`)
    }
  }

  const done = (turn.toolCalls ?? []).filter((t) => t.status === 'success').slice(-4)
  if (done.length > 0) {
    lines.push(`最近完成：${done.map(toolCallLabel).join('、')}`)
  }

  const stuck = [...(turn.toolCalls ?? [])]
    .reverse()
    .find((t) => t.status === 'error' || t.status === 'running')
  if (stuck) {
    lines.push(`中断时卡在：${toolCallLabel(stuck)}（${stuck.status === 'error' ? '失败' : '运行中'}）`)
  }

  const delivered = turn.deliverables ?? []
  if (delivered.length > 0) {
    lines.push(`已交付：${delivered.map((d) => d.title).join('、')}`)
  }

  const tail = shortLabel(turn.content, 240)
  // 有工具/待办锚点时不再复述上一轮正文：中断回合的正文可能本身就是跑偏的解释，
  // 复述它会把模型重新带回错误叙事（毛坯设计里继续后重审图片、改去重出别的方案）。
  if (tail && pending.length === 0 && done.length === 0 && !stuck && delivered.length === 0) {
    lines.push(`上一轮最后说明：${tail}`)
  }

  if (lines.length === 1) return GENERIC_RESUME

  lines.push(
    '请从中断处接着执行，不要重做已完成的步骤，也不要重新审查已经审查过的图片；如果卡在失败的那一步，先说明原因再重试。先简短说明从哪一步继续，然后直接调用工具。'
  )
  return lines.join('\n')
}
