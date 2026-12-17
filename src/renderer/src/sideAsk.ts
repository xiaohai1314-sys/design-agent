/**
* 旁问上下文拼装（纯逻辑）：把主会话的近期回合、待办进度与运行状态浓缩成一段
* 只读摘要文本，随旁问请求一起发给运行时的一次性模型调用，让旁问答得上
* 「你为什么这么做」「X 那块怎么样了」。摘要只读旁问面板，不写回主会话。
*
* 取材口径（与交付说明一致）：
* - 最近 8 条持久化回合（约 4 个问答轮次），按时间正序；
* - 用户回合：正文截断 500 字；
* - 助手回合：正文截断 800 字、思考（reasoning）截断 400 字、工具调用只记工具名；
* - 待办：当前待办清单全量（标题 + 状态）；
* - 运行状态：主任务是否运行中（运行中注明以最近一条助手回合是否 streaming 为准）。
*/

export interface SideAskTurnLike {
role: 'user' | 'assistant'
text?: string
content?: string
reasoning?: string
toolCalls?: Array<{ name: string}>
status?: string
}

export interface SideAskTodoLike {
content: string
status: 'pending' | 'in_progress' | 'completed'
}

export interface SideAskContextMeta {
/** 实际带入的回合条数 */
turnCount: number
/** 是否带入了待办清单 */
hasTodos: boolean
/** 主任务是否正在运行 */
running: boolean
}

const MAX_TURNS = 8
const USER_TEXT_LIMIT = 500
const ASSISTANT_TEXT_LIMIT = 800
const REASONING_LIMIT = 400

function trunc(text: string, limit: number): string {
const t = text.replace(/\s+/g, ' ').trim()
return t.length > limit? `${t.slice(0, limit)}…`: t
}

const TODO_STATUS_LABEL: Record<SideAskTodoLike['status'], string> = {
pending: 'Pending',
in_progress: 'In progress',
completed: 'Completed'
}

export function buildSideAskContext(
turns: SideAskTurnLike[],
todos: SideAskTodoLike[],
running: boolean
): { digest: string; meta: SideAskContextMeta} {
const recent = turns.slice(-MAX_TURNS)
const lines: string[] = []
lines.push(`Main task status: ${running? 'running (side question while the agent is working)': 'idle (no turn is running)'}`)
if (todos.length > 0) {
lines.push('Main task todos:')
for (const t of todos) lines.push(`- [${TODO_STATUS_LABEL[t.status]}] ${t.content}`)
}
if (recent.length > 0) {
lines.push('Recent main-session turns:')
for (const t of recent) {
if (t.role === 'user') {
lines.push(`User: ${trunc(t.text?? '', USER_TEXT_LIMIT)}`)
} else {
const parts: string[] = []
if (t.reasoning) parts.push(`Reasoning: ${trunc(t.reasoning, REASONING_LIMIT)}`)
if (t.toolCalls && t.toolCalls.length > 0) {
parts.push(`Tools called: ${t.toolCalls.map((c) => c.name).join(', ')}`)
}
if (t.content) parts.push(`Reply: ${trunc(t.content, ASSISTANT_TEXT_LIMIT)}`)
if (t.status === 'streaming') parts.push('(this reply is still streaming)')
lines.push(`Assistant: ${parts.join('; ') || '(no content)'}`)
}
}
}
return {
digest: lines.join('\n'),
meta: { turnCount: recent.length, hasTodos: todos.length > 0, running}
}
}

/** 旁问面板里一条问答记录；appendedAt 标记该条用户要求是否已通过按钮追加进主任务 */
export interface SideAskEntry {
id: string
role: 'user' | 'assistant'
text: string
appended?: boolean
}

/** 只带入已完成的旁问历史。当前输入由请求的 question 字段单独追加。 */
export function buildSideAskHistory(entries: readonly SideAskEntry[]) {
  return entries.slice(-12).map(({ role, text }) => ({ role, text }))
}
