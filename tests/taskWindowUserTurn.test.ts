import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useWorkspaceStore } from '../src/renderer/src/store/useWorkspaceStore'
import { emptySlice } from '../src/renderer/src/store/workspaceHelpers'

/**
 * 任务二级窗口（双屏）同步：其它窗口发起新一轮用户消息时，
 * 主进程广播 user_turn，本窗口补上用户轮与助手占位，后续流式事件照常落位。
 */
const THREAD = 'thread-dual'

beforeEach(() => {
  vi.stubGlobal('window', {
    designAgent: { recentFiles: { list: async () => [] } }
  })
  useWorkspaceStore.setState({
    slices: { [THREAD]: emptySlice() },
    liveThreadIds: []
  })
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('user_turn 跨窗口同步', () => {
  it('追加用户轮与流式助手占位并标记 running', () => {
    useWorkspaceStore.getState().handleRuntimeEvent({
      type: 'user_turn',
      requestId: 'req-1',
      threadId: THREAD,
      text: '把客厅改成新中式',
      createdAt: 1000
    })
    const slice = useWorkspaceStore.getState().slices[THREAD]
    expect(slice.running).toBe(true)
    expect(slice.turns.map((t) => t.id)).toEqual(['user_req-1', 'asst_req-1'])
    const [userTurn, assistantTurn] = slice.turns
    if (userTurn.role !== 'user' || assistantTurn.role !== 'assistant') {
      throw new Error('unexpected turn roles')
    }
    expect(userTurn.text).toBe('把客厅改成新中式')
    expect(assistantTurn.status).toBe('streaming')
  })

  it('steer_turn 只追加用户消息，不新起助手占位', () => {
    useWorkspaceStore.setState({
      slices: { [THREAD]: { ...emptySlice(), running: true } },
      liveThreadIds: [THREAD]
    })
    const event = {
      type: 'steer_turn' as const,
      requestId: 'steer-1',
      threadId: THREAD,
      text: '再加一盏落地灯',
      createdAt: 3000
    }
    useWorkspaceStore.getState().handleRuntimeEvent(event)
    useWorkspaceStore.getState().handleRuntimeEvent(event)
    const slice = useWorkspaceStore.getState().slices[THREAD]
    expect(slice.running).toBe(true)
    expect(slice.turns.map((t) => t.id)).toEqual(['user_steer-1'])
    const [turn] = slice.turns
    if (turn.role !== 'user') throw new Error('expected user turn')
    expect(turn.text).toBe('再加一盏落地灯')
  })

  it('同一 requestId 重复广播不重复追加', () => {
    const event = {
      type: 'user_turn' as const,
      requestId: 'req-2',
      threadId: THREAD,
      text: '重复广播',
      createdAt: 2000
    }
    useWorkspaceStore.getState().handleRuntimeEvent(event)
    useWorkspaceStore.getState().handleRuntimeEvent(event)
    const slice = useWorkspaceStore.getState().slices[THREAD]
    expect(slice.turns.filter((t) => t.id === 'user_req-2')).toHaveLength(1)
    expect(slice.turns).toHaveLength(2)
  })
})
