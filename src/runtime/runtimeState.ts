import type {
  AgentDecision,
  AskAnswer,
  Deliverable,
  ImageEditAnswer,
  PermissionMode,
  PerspectiveCalibrationAnswer,
  PlanReviewAnswer
} from '@shared/protocol'
import type { BaseMessage } from './modelAdapter'

/** 运行时进程的会话状态与回合槽位等待器（原 index.ts 顶部状态段外移，供 index 与各 handler 共用）。 */
export interface PendingApproval {
  resolve: (decision: AgentDecision) => void
  reject: (err: Error) => void
}

export interface PendingClarification {
  resolve: (answers: AskAnswer[]) => void
  reject: (err: Error) => void
}

export interface PendingPerspectiveCalibration {
  id: string
  resolve: (answer: PerspectiveCalibrationAnswer) => void
  reject: (err: Error) => void
}

export interface PendingImageEdit {
  id: string
  resolve: (answer: ImageEditAnswer) => void
  reject: (err: Error) => void
}

export interface PendingPlanReview {
  id: string
  resolve: (answer: PlanReviewAnswer) => void
  reject: (err: Error) => void
}

export interface ActiveTurnState {
  requestId: string
  threadId: string
  abortController: AbortController
  pendingApproval: PendingApproval | null
  pendingClarification: PendingClarification | null
  pendingImageEdit: PendingImageEdit | null
  pendingPerspectiveCalibration: PendingPerspectiveCalibration | null
  pendingPlanReview: PendingPlanReview | null
  deliverables: Deliverable[]
  /** 本轮权限模式：「全部允许」只提升当前这一轮，不影响其他会话 */
  permissionMode: PermissionMode
  /** 终态事件已发出、正在收尾（落盘 / 关 MCP）：此时新消息应等槽位释放，而不是报「已有任务在执行」 */
  finishing: boolean
}

/** 会话级授权：用户在某会话点过「始终允许」后，该会话后续轮次延续 auto，直到用户显式降回 default。
 *  与 turnState.permissionMode 的区别：那个只提升当前轮，这个跨轮保持（对齐知末 session-permission-grants）。 */
export const sessionPermissionGrants = new Set<string>()
export const conversationHistories = new Map<string, BaseMessage[]>()
export const turnCounters = new Map<string, number>()
export const activeTurns = new Map<string, ActiveTurnState>()
/** btw 侧问加入主对话：等回合走到下一步（工具结果已落历史）再并入，避免插进 tool_calls 与 ToolMessage 之间 */
export const pendingSteers = new Map<string, string[]>()
/** 每个会话当前轮的后台异步子任务取消器：前端卡片「取消」按 taskId 调用 */
export const asyncTaskCancellers = new Map<string, (taskId: string) => void>()
/** 回合收尾（落盘 / 关 MCP）期间到达的新消息：在此等槽位释放，避免误报「已有任务在执行」 */
export const turnDoneWaiters = new Map<string, Set<() => void>>()
/** 收尾有 10s 上限（见 turnOutcome.closeWithTimeout），等待留出余量 */
export const TURN_SLOT_WAIT_MS = 15_000

export function waitForTurnSlot(threadId: string, timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const waiters = turnDoneWaiters.get(threadId) ?? new Set<() => void>()
    const wake = (): void => {
      if (timer) clearTimeout(timer)
      waiters.delete(wake)
      if (waiters.size === 0) turnDoneWaiters.delete(threadId)
      resolve(true)
    }
    waiters.add(wake)
    turnDoneWaiters.set(threadId, waiters)
    timer = setTimeout(() => {
      waiters.delete(wake)
      if (waiters.size === 0) turnDoneWaiters.delete(threadId)
      resolve(false)
    }, timeoutMs)
  })
}

/**
 * 回合槽位预检：没有回合在跑直接放行；终态已发出、只剩收尾则等槽位释放；
 * 回合仍在真正执行（finishing=false）则立即拒绝，由界面排队。
 */
export async function canStartTurnInSlot(threadId: string): Promise<boolean> {
  const existingTurn = activeTurns.get(threadId)
  if (!existingTurn) return true
  if (!existingTurn.finishing) return false
  const released = await waitForTurnSlot(threadId, TURN_SLOT_WAIT_MS)
  return released && !activeTurns.has(threadId)
}

/** 最多缓存多少个会话的上下文；超出后淘汰最久未使用的 threadId */
export const MAX_CACHED_THREADS = 20

export function rememberThread<T>(map: Map<string, T>, threadId: string, value: T): void {
  map.delete(threadId)
  map.set(threadId, value)
  while (map.size > MAX_CACHED_THREADS) {
    const oldest = map.keys().next().value
    if (oldest === undefined || oldest === threadId) break
    map.delete(oldest)
  }
}

/** 任务被删除时由主进程通知，释放该会话的上下文与轮次计数 */
export function forgetThread(threadId: string): void {
  conversationHistories.delete(threadId)
  turnCounters.delete(threadId)
}
