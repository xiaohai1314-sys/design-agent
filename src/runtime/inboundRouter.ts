import { join } from 'node:path'
import type { PermissionMode, RuntimeInbound, RuntimeOutbound } from '@shared/protocol'
import { HumanMessage, type BaseMessage } from './modelAdapter'
import { DiagnosticRecorder } from './diagnostics'
import { directImageJobs, runDirectImage } from './directImage'
import { distillProjectMemory } from './distiller'
import type { ActiveTurnState } from './runtimeState'
import {
  checkSingleMcpServer,
  getMcpQuarantineSnapshot,
  resetMcpQuarantine
} from './tools/mcpBridge'

export interface InboundRouterDeps {
  onInbound: (handler: (msg: RuntimeInbound) => void) => void
  post: (msg: RuntimeOutbound) => void
  runTurn: (
    msg:
      | Extract<RuntimeInbound, { type: 'chat' }>
      | Extract<RuntimeInbound, { type: 'resume_suspended_turn' }>
  ) => Promise<void>
  runForceCompact: (msg: Extract<RuntimeInbound, { type: 'force_compact' }>) => Promise<void>
  runSideQuestion: (msg: Extract<RuntimeInbound, { type: 'side_question' }>) => Promise<void>
  shutdownMcpPool: () => void
  activeTurns: Map<string, ActiveTurnState>
  conversationHistories: Map<string, BaseMessage[]>
  pendingSteers: Map<string, string[]>
  asyncTaskCancellers: Map<string, (taskId: string) => void>
  rememberThread: <T>(map: Map<string, T>, threadId: string, value: T) => void
  forgetThread: (threadId: string) => void
  sessionPermissionGrants: Set<string>
  setGlobalPermissionMode: (mode: PermissionMode) => void
}

/** 运行时入站消息分发（原 index.ts 尾部 switch 外移）：只做路由与状态接线，业务在各 handler。 */
export function registerInboundHandlers(deps: InboundRouterDeps): void {
  deps.onInbound((msg) => {
    switch (msg.type) {
      case 'chat':
      case 'resume_suspended_turn':
        deps.runTurn(msg).catch((err: unknown) => {
          const message = err instanceof Error ? err.message : String(err)
          console.error('[runtime] executeTurn failed before start:', err)
          new DiagnosticRecorder(msg.rootDir).record({ kind: 'turn-error', message })
          deps.post({
            type: 'error',
            requestId: msg.requestId,
            threadId: msg.threadId,
            kind: 'execution-failed',
            message,
            userMessage: `任务启动失败：${message}`
          })
        })
        break
      case 'resume': {
        const turn = deps.activeTurns.get(msg.threadId)
        if (turn?.pendingApproval) {
          turn.pendingApproval.resolve(msg.decision)
        }
        break
      }
      case 'user_answer': {
        const turn = deps.activeTurns.get(msg.threadId)
        if (turn?.pendingClarification) {
          turn.pendingClarification.resolve(msg.answers)
        }
        break
      }
      case 'image_edit_answer': {
        const turn = deps.activeTurns.get(msg.threadId)
        if (turn?.pendingImageEdit) {
          turn.pendingImageEdit.resolve(msg.answer)
        }
        break
      }
      case 'perspective_calibration_answer': {
        const turn = deps.activeTurns.get(msg.threadId)
        if (turn?.pendingPerspectiveCalibration) {
          turn.pendingPerspectiveCalibration.resolve(msg.answer)
        }
        break
      }
      case 'plan_review_answer': {
        const turn = deps.activeTurns.get(msg.threadId)
        // 重新识别会连着弹好几轮审核框：对不上 id 的回复是上一轮迟到的，丢掉，别解掉这一轮的等待
        if (turn?.pendingPlanReview && turn.pendingPlanReview.id === msg.id) {
          turn.pendingPlanReview.resolve(msg.answer)
        }
        break
      }
      case 'set_permission_mode':
        deps.setGlobalPermissionMode(msg.permissionMode)
        // 全局降回 default 时撤销所有会话级授权；升 auto 走全局模式，各会话授权由其「始终允许」自行登记
        if (msg.permissionMode === 'default') deps.sessionPermissionGrants.clear()
        for (const turn of deps.activeTurns.values()) turn.permissionMode = msg.permissionMode
        break
      case 'forget_thread':
        deps.forgetThread(msg.threadId)
        break
      case 'cancel_async_task': {
        deps.asyncTaskCancellers.get(msg.threadId)?.(msg.taskId)
        break
      }
      case 'steer': {
        const text = msg.text.trim()
        if (!text) break
        // 加个来源标记，让模型知道这条用户消息来自 btw 侧问、由用户主动加入主对话
        const marked = `【btw 侧问 · 用户已加入主对话】${text}`
        const history = deps.conversationHistories.get(msg.threadId)
        if (deps.activeTurns.has(msg.threadId) && history) {
          // 回合进行中：先排队，等循环走到下一步、工具结果都落进 history 后再并入
          const queue = deps.pendingSteers.get(msg.threadId) ?? []
          queue.push(marked)
          deps.pendingSteers.set(msg.threadId, queue)
        } else if (history) {
          history.push(new HumanMessage(marked))
        } else {
          deps.rememberThread(deps.conversationHistories, msg.threadId, [new HumanMessage(marked)])
        }
        break
      }
      case 'abort': {
        const turn = deps.activeTurns.get(msg.threadId)
        if (turn) {
          turn.abortController.abort()
          turn.pendingApproval?.reject(new Error('Aborted'))
          turn.pendingClarification?.reject(new Error('Aborted'))
          turn.pendingImageEdit?.reject(new Error('Aborted'))
          turn.pendingPerspectiveCalibration?.reject(new Error('Aborted'))
          turn.pendingPlanReview?.reject(new Error('Aborted'))
        }
        break
      }
      case 'shutdown':
        // 主进程退出前先通知这里：关闭池化的 MCP 子进程再退出（Windows 上 kill 不会触发 SIGTERM）
        deps.shutdownMcpPool()
        break
      case 'mcp_check':
        void checkSingleMcpServer(msg.server)
          .then((res) => deps.post({ type: 'mcp_check_done', requestId: msg.requestId, ...res }))
          .catch((err: unknown) =>
            deps.post({
              type: 'mcp_check_done',
              requestId: msg.requestId,
              ok: false,
              reason: err instanceof Error ? err.message : String(err)
            })
          )
        break
      case 'mcp_quarantine_get':
        deps.post({ type: 'mcp_quarantine', requestId: msg.requestId, entries: getMcpQuarantineSnapshot() })
        break
      case 'mcp_quarantine_reset':
        resetMcpQuarantine(msg.name)
        deps.post({ type: 'mcp_quarantine', requestId: msg.requestId, entries: getMcpQuarantineSnapshot() })
        break
      case 'direct_image': {
        const ctrl = new AbortController()
        directImageJobs.set(msg.requestId, ctrl)
        void runDirectImage(msg, ctrl.signal, (progress) => {
          deps.post({ type: 'direct_image_progress', requestId: msg.requestId, progress })
        })
          .then((res) => deps.post({ type: 'direct_image_done', requestId: msg.requestId, ok: true, ...res }))
          .catch((err: unknown) =>
            deps.post({
              type: 'direct_image_done',
              requestId: msg.requestId,
              ok: false,
              error: ctrl.signal.aborted ? '已取消' : err instanceof Error ? err.message : String(err)
            })
          )
          .finally(() => directImageJobs.delete(msg.requestId))
        break
      }
      case 'direct_image_cancel':
        directImageJobs.get(msg.requestId)?.abort()
        break
      case 'force_compact':
        void deps.runForceCompact(msg).catch((err: unknown) => {
          deps.post({
            type: 'force_compact_done',
            requestId: msg.requestId,
            threadId: msg.threadId,
            ok: false,
            compacted: false,
            reason: err instanceof Error ? err.message : String(err)
          })
        })
        break
      case 'side_question':
        void deps.runSideQuestion(msg)
        break
      case 'distill_project':
        void distillProjectMemory({
          workspacesBase: process.env.DESIGN_AGENT_WORKSPACES_DIR || join(process.cwd(), '.design-agent-workspaces'),
          projectId: msg.projectId,
          conversationId: msg.conversationId,
          transcriptPath: msg.transcriptPath,
          modelProfile: msg.modelProfile
        })
          .then((updated) =>
            deps.post({
              type: 'distill_done',
              requestId: msg.requestId,
              projectId: msg.projectId,
              ok: true,
              updated
            })
          )
          .catch((err: unknown) => {
            console.error('[runtime] distill failed:', err)
            deps.post({
              type: 'distill_done',
              requestId: msg.requestId,
              projectId: msg.projectId,
              ok: false,
              updated: false
            })
          })
        break
    }
  })
}
