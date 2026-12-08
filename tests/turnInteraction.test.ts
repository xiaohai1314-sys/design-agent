import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import type { RuntimeOutbound } from '@shared/protocol'
import { createTurnInteractions, type TurnInteractionContext } from '../src/runtime/turnInteraction'

const roots: string[] = []

function makeTmp(): string {
  const dir = mkdtempSync(join(tmpdir(), 'turn-interaction-'))
  roots.push(dir)
  return dir
}

function makeCtx(posted: RuntimeOutbound[], activeCallId: string, transcriptPath: string, captured?: { value: unknown }): TurnInteractionContext {
  return {
    requestId: 'req-1',
    threadId: 'thread-1',
    turnId: 'turn-1',
    turnNum: 1,
    transcriptPath,
    history: [],
    signal: new AbortController().signal,
    permissionMode: () => 'default',
    setPermissionMode: () => {},
    grantSessionPermission: () => {},
    takeApprovedSuspendedCallId: () => false,
    isMainLoopCallId: () => true,
    getCurrentToolCallId: () => activeCallId,
    post: (msg) => posted.push(msg),
    pending: {
      setApproval: () => {},
      setClarification: () => {},
      setImageEdit: () => {},
      setPerspectiveCalibration: () => {},
      setPlanReview: (p) => {
        // 挂起登记时 checkpoint 已写入：此刻读取挂起状态，再模拟用户回应
        if (captured) {
          const cpPath = join(dirname(transcriptPath), 'runtime-history.json')
          try {
            captured.value = JSON.parse(readFileSync(cpPath, 'utf8'))
          } catch {
            captured.value = null
          }
        }
        // 模拟用户立即回应：立刻 resolve
        p?.resolve({ action: 'cancel' })
      }
    },
    runExclusive: <T,>(fn: () => Promise<T>) => fn()
  }
}

describe('waitForPlanReview 拆分展示 ID 与 checkpoint ID', () => {
  afterAll(() => {
    for (const dir of roots) rmSync(dir, { recursive: true, force: true })
  })

  it('多轮重提 _id 带 #r 后缀时：弹窗用 #r id，checkpoint 写真实模型 tool_call id', async () => {
    const transcriptPath = makeTmp()
    const posted: RuntimeOutbound[] = []
    const captured: { value: { pendingSuspension?: { kind: string; toolCallId: string } } | null } = { value: null }
    const ctx = makeCtx(posted, 'call_abc_123', transcriptPath, captured)
    const { waitForPlanReview } = createTurnInteractions(ctx)

    const answer = await waitForPlanReview('call_abc_123#r2', 'p/plan.json', 'p/review.json', 'hint')
    expect(answer.action).toBe('cancel')

    // 弹窗去重/展示 id：带后缀（迟到答复按它丢弃）
    const askEvent = posted.find((m) => m.type === 'ask_plan_review') as { id?: string } | undefined
    expect(askEvent?.id).toBe('call_abc_123#r2')
    // 挂起期间 checkpoint 的 toolCallId 必须是真实模型 tool_call id
    // （否则恢复时与 AIMessage.tool_calls[].id 不匹配 → LLM 400）
    const suspension = captured.value?.pendingSuspension
    expect(suspension?.kind).toBe('ask_plan_review')
    expect(suspension?.toolCallId).toBe('call_abc_123')
    expect(suspension?.toolCallId).not.toContain('#r')
  })

  it('无 _id 时展示与 checkpoint 都回退到当前活动 callId', async () => {
    const transcriptPath = makeTmp()
    const posted: RuntimeOutbound[] = []
    const captured: { value: { pendingSuspension?: { kind: string; toolCallId: string } } | null } = { value: null }
    const ctx = makeCtx(posted, 'call_xyz', transcriptPath, captured)
    const { waitForPlanReview } = createTurnInteractions(ctx)

    await waitForPlanReview('', 'p/plan.json', 'p/review.json', '')
    const askEvent = posted.find((m) => m.type === 'ask_plan_review') as { id?: string } | undefined
    expect(askEvent?.id).toBe('call_xyz')
    expect(captured.value?.pendingSuspension?.toolCallId).toBe('call_xyz')
  })
})
