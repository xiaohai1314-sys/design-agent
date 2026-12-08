import { randomUUID } from 'node:crypto'
import type {
  AgentDecision,
  AskAnswer,
  AskQuestion,
  ImageEditAnswer,
  PlanReviewAnswer,
  RuntimeOutbound,
  PerspectiveCalibrationAnswer
} from '@shared/protocol'
import { saveRuntimeCheckpoint, type PendingSuspension } from './checkpoint'
import { approvalDelta, splitMcpToolName, toolLabel } from './toolMeta'
import { APPROVAL_GATED_TOOL_NAMES } from './tools/toolNames'

export class PermissionRejectedError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'PermissionRejectedError'
  }
}

export interface TurnInteractionContext {
  requestId: string
  threadId: string
  turnId: string
  turnNum: number
  transcriptPath: string | undefined
  history: unknown[]
  signal: AbortSignal
  /** 当前权限模式（auto 时跳过审批） */
  permissionMode: () => 'default' | 'auto'
  setPermissionMode: (mode: 'default' | 'auto') => void
  /** 会话级授权登记（「始终允许」） */
  grantSessionPermission: () => void
  /** 本轮恢复的挂起调用 ID：命中则本次放行并清空（恢复轮不再重复审批） */
  takeApprovedSuspendedCallId: (callId: string) => boolean
  /** 主循环发起的工具调用 ID（只有这些可跨重启恢复） */
  isMainLoopCallId: (callId: string) => boolean
  getCurrentToolCallId: () => string
  post: (msg: RuntimeOutbound) => void
  /** 各类人工交互的挂起解析器，由 executeTurn 的 turnState 承载 */
  pending: {
    setApproval: (p: { resolve: (d: AgentDecision) => void; reject: (e: unknown) => void } | null) => void
    setClarification: (p: { resolve: (a: AskAnswer[]) => void; reject: (e: unknown) => void } | null) => void
    setImageEdit: (p: { id: string; resolve: (a: ImageEditAnswer) => void; reject: (e: unknown) => void } | null) => void
    setPerspectiveCalibration: (
      p: {
        id: string
        resolve: (a: PerspectiveCalibrationAnswer) => void
        reject: (e: unknown) => void
      } | null
    ) => void
    setPlanReview: (p: { id: string; resolve: (a: PlanReviewAnswer) => void; reject: (e: unknown) => void } | null) => void
  }
  /** 同一轮内的人工交互串行排队（R1：避免并发子任务互相覆盖挂起位） */
  runExclusive: <T>(fn: () => Promise<T>) => Promise<T>
}

/**
 * executeTurn 的人工交互编排（审批 / 追问 / 图片标注 / 平面审核）。
 * 统一模式：登记断点 → post 交互事件 → await 挂起解析 → 落回断点。
 * 与原 executeTurn 内联闭包逐行等价，仅外移成工厂；行为锁由 verify-runtime
 * 的挂起/恢复与权限场景（scenarioSessionPermissionGrant 等）承担。
 */
export function createTurnInteractions(ctx: TurnInteractionContext) {
  const saveCheckpoint = (suspension?: PendingSuspension): void => {
    saveRuntimeCheckpoint(
      ctx.transcriptPath,
      ctx.threadId,
      ctx.turnNum,
      ctx.history as never,
      suspension
    )
  }

  const requireApproval = async (
    toolName: string,
    args: Record<string, unknown>,
    _id: string
  ): Promise<void> => {
    const callId = _id || ctx.getCurrentToolCallId()
    // 挂起恢复轮：该调用已获用户批准，放行并清空，不再重复弹审批
    if (ctx.takeApprovedSuspendedCallId(callId)) return
    const isMcpTool = Boolean(splitMcpToolName(toolName))
    if (!APPROVAL_GATED_TOOL_NAMES.has(toolName as never) && !isMcpTool) return
    return ctx.runExclusive(async () => {
      ctx.signal.throwIfAborted()
      if (ctx.permissionMode() === 'auto') return
      const resumable = ctx.isMainLoopCallId(callId)
      const authRequestId = randomUUID()
      if (resumable) {
        saveCheckpoint({
          kind: 'interrupt',
          toolCallId: callId,
          toolName,
          args,
          requestId: ctx.requestId,
          turnNum: ctx.turnNum
        })
      }
      ctx.post({
        type: 'interrupt',
        requestId: ctx.requestId,
        threadId: ctx.threadId,
        actions: [{ name: toolName, args, toolCallId: callId }],
        authorization: {
          authRequestId,
          toolCallId: callId,
          messageId: ctx.turnId,
          turnNum: ctx.turnNum
        },
        message: toolLabel(toolName),
        delta: approvalDelta(toolName, args)
      })

      const decision = await new Promise<AgentDecision>((resolveDecision, rejectDecision) => {
        ctx.pending.setApproval({ resolve: resolveDecision, reject: rejectDecision })
      })
      ctx.pending.setApproval(null)
      if (resumable) saveCheckpoint()

      if (decision.type === 'approve') {
        if (decision.scope === 'all') {
          ctx.setPermissionMode('auto')
          ctx.grantSessionPermission()
        }
        return
      }
      throw new PermissionRejectedError(decision.message || '用户拒绝了该操作')
    })
  }

  const waitForUserAnswer = async (
    _id: string,
    questions: AskQuestion[],
    interaction?: 'host-readiness',
    fallbackPrompt?: string
  ): Promise<AskAnswer[]> =>
    ctx.runExclusive(async () => {
      ctx.signal.throwIfAborted()
      const callId = _id || ctx.getCurrentToolCallId()
      saveCheckpoint({
        kind: 'ask_user',
        toolCallId: callId,
        toolName: interaction === 'host-readiness' ? '__host_readiness__' : 'ask_user',
        args: {
          questions,
          ...(interaction ? { interaction } : {}),
          ...(fallbackPrompt ? { fallbackPrompt } : {})
        },
        requestId: ctx.requestId,
        turnNum: ctx.turnNum
      })
      ctx.post({
        type: 'ask_user',
        requestId: ctx.requestId,
        threadId: ctx.threadId,
        id: callId,
        questions,
        ...(interaction ? { interaction } : {})
      })
      const answers = await new Promise<AskAnswer[]>((resolveAns, rejectAns) => {
        ctx.pending.setClarification({ resolve: resolveAns, reject: rejectAns })
      })
      ctx.pending.setClarification(null)
      saveCheckpoint()
      return answers
    })

  const waitForImageEdit = async (
    _id: string,
    imagePath: string,
    hint: string
  ): Promise<ImageEditAnswer> =>
    ctx.runExclusive(async () => {
      ctx.signal.throwIfAborted()
      const callId = _id || ctx.getCurrentToolCallId()
      saveCheckpoint({
        kind: 'ask_image_edit',
        toolCallId: callId,
        toolName: 'ask_image_edit',
        args: { image_path: imagePath, hint },
        requestId: ctx.requestId,
        turnNum: ctx.turnNum
      })
      ctx.post({
        type: 'ask_image_edit',
        requestId: ctx.requestId,
        threadId: ctx.threadId,
        id: callId,
        hint,
        imagePath
      })
      const answer = await new Promise<ImageEditAnswer>((resolveEdit, rejectEdit) => {
        ctx.pending.setImageEdit({ id: callId, resolve: resolveEdit, reject: rejectEdit })
      })
      ctx.pending.setImageEdit(null)
      saveCheckpoint()
      return answer
    })

  const waitForPerspectiveCalibration = async (
    _id: string,
    imagePath: string,
    hint: string
  ): Promise<PerspectiveCalibrationAnswer> =>
    ctx.runExclusive(async () => {
      ctx.signal.throwIfAborted()
      const callId = _id || ctx.getCurrentToolCallId()
      saveCheckpoint({
        kind: 'ask_perspective_calibration',
        toolCallId: callId,
        toolName: 'ask_perspective_calibration',
        args: { image_path: imagePath, hint },
        requestId: ctx.requestId,
        turnNum: ctx.turnNum
      })
      ctx.post({
        type: 'ask_perspective_calibration',
        requestId: ctx.requestId,
        threadId: ctx.threadId,
        id: callId,
        hint,
        imagePath
      })
      const answer = await new Promise<PerspectiveCalibrationAnswer>((resolveCal, rejectCal) => {
        ctx.pending.setPerspectiveCalibration({ id: callId, resolve: resolveCal, reject: rejectCal })
      })
      ctx.pending.setPerspectiveCalibration(null)
      saveCheckpoint()
      return answer
    })

  const waitForPlanReview = async (
    _id: string,
    planPath: string,
    prepPath: string,
    hint: string
  ): Promise<PlanReviewAnswer> =>
    ctx.runExclusive(async () => {
      ctx.signal.throwIfAborted()
      // _id 可能是带 #r{n} 后缀的多轮重提展示 ID（planTools review_plan 逐轮换 id 防迟到答复），
      // 只能用于弹窗去重/展示；写入 checkpoint 的必须是真实模型 tool_call id，否则重启恢复时
      // 与 AIMessage.tool_calls[].id 不匹配，LLM 侧会报 HTTP 400。
      const displayId = _id || ctx.getCurrentToolCallId()
      const callId = ctx.getCurrentToolCallId() || _id
      saveCheckpoint({
        kind: 'ask_plan_review',
        toolCallId: callId,
        toolName: 'review_plan',
        args: { plan_path: planPath, prep_path: prepPath, hint },
        requestId: ctx.requestId,
        turnNum: ctx.turnNum
      })
      ctx.post({
        type: 'ask_plan_review',
        requestId: ctx.requestId,
        threadId: ctx.threadId,
        id: displayId,
        hint,
        planPath,
        prepPath
      })
      const answer = await new Promise<PlanReviewAnswer>((resolveReview, rejectReview) => {
        ctx.pending.setPlanReview({ id: displayId, resolve: resolveReview, reject: rejectReview })
      })
      ctx.pending.setPlanReview(null)
      saveCheckpoint()
      return answer
    })

  return {
    requireApproval,
    waitForUserAnswer,
    waitForImageEdit,
    waitForPerspectiveCalibration,
    waitForPlanReview
  }
}
