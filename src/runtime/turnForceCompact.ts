import type { RuntimeInbound, RuntimeOutbound } from '@shared/protocol'
import type { BaseMessage } from './modelAdapter'
import {
  compactHistoryIfNeeded,
  loadRuntimeCheckpoint,
  saveRuntimeCheckpoint,
  type PendingSuspension
} from './checkpoint'

export interface ForceCompactDeps {
  post: (msg: RuntimeOutbound) => void
  isTurnActive: (threadId: string) => boolean
  getHistory: (threadId: string) => BaseMessage[] | undefined
  getTurnCount: (threadId: string) => number | undefined
  rememberHistory: (threadId: string, history: BaseMessage[]) => void
}

/**
 * 手动强制压缩（斜杠菜单「压缩上下文」）：复用回合内同款 compactHistoryIfNeeded（force），
 * 目标 history 取内存中的活历史；内存里没有（任务未在本进程跑过）则从 checkpoint 读入。
 * 任务正在运行中时拒绝——压缩会原地改写 history 数组，与运行中的回合循环并发会互相踩。
 * 压缩后写回 checkpoint，保证后续回合与重启恢复都接着压缩后的历史走。
 */
export async function handleForceCompact(
  msg: Extract<RuntimeInbound, { type: 'force_compact' }>,
  deps: ForceCompactDeps
): Promise<void> {
  const { requestId, threadId } = msg
  const done = (r: { ok: boolean; compacted: boolean; archivePath?: string; reason?: string }): void =>
    deps.post({ type: 'force_compact_done', requestId, threadId, ...r })
  if (deps.isTurnActive(threadId)) {
    done({ ok: false, compacted: false, reason: '该任务正在运行中，等本轮结束后再压缩' })
    return
  }
  let history = deps.getHistory(threadId)
  let turnCount = deps.getTurnCount(threadId) ?? 0
  let pendingSuspension: PendingSuspension | undefined
  if (!history && msg.transcriptPath) {
    const restored = loadRuntimeCheckpoint(msg.transcriptPath)
    history = restored.history
    turnCount = restored.turnCount
    pendingSuspension = restored.pendingSuspension
  }
  if (!history || history.length === 0) {
    done({ ok: true, compacted: false, reason: '该任务还没有可压缩的历史' })
    return
  }
  const res = await compactHistoryIfNeeded({
    rootDir: msg.rootDir,
    systemPrompt: '',
    history,
    profile: msg.modelProfile,
    force: true
  })
  if (!res.compacted) {
    done({
      ok: true,
      compacted: false,
      reason: '历史还不够长（压缩至少保留最近 3 轮完整对话），这次没有可压缩的内容'
    })
    return
  }
  deps.rememberHistory(threadId, history)
  saveRuntimeCheckpoint(msg.transcriptPath, threadId, turnCount, history, pendingSuspension)
  done({ ok: true, compacted: true, archivePath: res.archivePath })
}
