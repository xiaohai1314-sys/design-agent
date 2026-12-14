import type { RuntimeOutbound, TurnUsageStats } from '@shared/protocol'
import { clearLastError } from './diagnostics'
import { saveRuntimeCheckpoint, sanitizeHistoryForResume } from './checkpoint'
import { PermissionRejectedError } from './turnInteraction'
import type { DiagnosticRecorder } from './diagnostics'
import { generateNextSuggestions } from './distiller'
import type { ModelProviderProfile } from '@shared/protocol'
import type { BaseMessage } from './modelAdapter'

export interface TurnOutcomeContext {
  requestId: string
  threadId: string
  turnId: string
  rootDir: string
  transcriptPath: string | undefined
  turnNum: number
  history: BaseMessage[]
  deliverables: Array<{ path: string; title: string }>
  post: (msg: RuntimeOutbound) => void
  modelProfile: ModelProviderProfile
  turnDiagnostics: DiagnosticRecorder
  getUsage: () => TurnUsageStats
  hasModelCalls: () => boolean
  signal: AbortSignal
  cancelAsyncJobs: () => void
  closeMcp: () => Promise<void>
}

/**
 * executeTurn 的收尾编排（原内联 catch/finally 逐行等价）：
 * 终态事件（aborted/done/error）、下一步建议旁路、断点落盘与资源清理。
 */
export async function finishTurnNaturally(ctx: TurnOutcomeContext): Promise<void> {
  const usage = ctx.hasModelCalls() ? { ...ctx.getUsage() } : undefined
  ctx.post({
    type: 'done',
    requestId: ctx.requestId,
    threadId: ctx.threadId,
    turnId: ctx.turnId,
    deliverables: ctx.deliverables as never,
    ...(usage ? { usage } : {})
  })
  clearLastError(ctx.rootDir)

  // 异步旁路生成「下一步建议」（不阻塞 done，对齐原版 YKs scheduleNextSuggestions）
  if (process.env.DESIGN_AGENT_NEXT_SUGGESTIONS !== '0') {
    void generateNextSuggestions({
      profile: ctx.modelProfile,
      history: ctx.history,
      deliverables: ctx.deliverables.map((d) => d.title)
    }).then((items: string[]) => {
      if (items.length > 0) {
        ctx.post({
          type: 'suggestions',
          requestId: ctx.requestId,
          threadId: ctx.threadId,
          turnId: ctx.turnId,
          items
        })
      }
    })
  }
}

export function abortTurnByStepLimit(ctx: TurnOutcomeContext, notifyDelta: string): void {
  const usage = ctx.hasModelCalls() ? { ...ctx.getUsage() } : undefined
  ctx.post({ type: 'token', requestId: ctx.requestId, threadId: ctx.threadId, delta: notifyDelta })
  ctx.post({
    type: 'aborted',
    requestId: ctx.requestId,
    threadId: ctx.threadId,
    turnId: ctx.turnId,
    deliverables: ctx.deliverables as never,
    ...(usage ? { usage } : {})
  })
}

export function reportTurnError(ctx: TurnOutcomeContext, err: unknown): void {
  const usage = ctx.hasModelCalls() ? { ...ctx.getUsage() } : undefined
  if (ctx.signal.aborted) {
    ctx.post({
      type: 'aborted',
      requestId: ctx.requestId,
      threadId: ctx.threadId,
      turnId: ctx.turnId,
      deliverables: ctx.deliverables as never,
      ...(usage ? { usage } : {})
    })
  } else if (err instanceof PermissionRejectedError) {
    ctx.post({
      type: 'error',
      requestId: ctx.requestId,
      threadId: ctx.threadId,
      turnId: ctx.turnId,
      kind: 'permission-rejected',
      message: err.message,
      userMessage: err.message,
      ...(usage ? { usage } : {})
    })
  } else {
    const errMsg = err instanceof Error ? err.message : String(err)
    ctx.turnDiagnostics.record({ kind: 'turn-error', message: errMsg })
    ctx.post({
      type: 'error',
      requestId: ctx.requestId,
      threadId: ctx.threadId,
      turnId: ctx.turnId,
      kind: 'execution-failed',
      message: errMsg,
      userMessage: `执行出错：${errMsg}`,
      deliverables: ctx.deliverables as never,
      ...(usage ? { usage } : {})
    })
  }
}

export async function cleanupTurn(ctx: TurnOutcomeContext): Promise<void> {
  try {
    const cleanHist = sanitizeHistoryForResume(ctx.history)
    ctx.history.splice(0, ctx.history.length, ...cleanHist)
    saveRuntimeCheckpoint(ctx.transcriptPath, ctx.threadId, ctx.turnNum, ctx.history)
    ctx.cancelAsyncJobs()
    await closeWithTimeout(ctx.closeMcp, MCP_CLOSE_TIMEOUT_MS)
  } catch (cleanupErr) {
    console.error('[runtime] turn cleanup failed:', cleanupErr)
  }
}

/** 关闭 MCP 不能无限等：某个连接器卡死会一直占着回合槽位，界面点「继续」永远被拒 */
const MCP_CLOSE_TIMEOUT_MS = 10_000

async function closeWithTimeout(close: () => Promise<void>, timeoutMs: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<void>((resolve) => {
    timer = setTimeout(() => {
      console.warn('[runtime] MCP close timed out; releasing turn slot anyway')
      resolve()
    }, timeoutMs)
  })
  try {
    await Promise.race([
      close().catch((err) => {
        console.error('[runtime] MCP close failed:', err)
      }),
      timeout
    ])
  } finally {
    if (timer) clearTimeout(timer)
  }
}
