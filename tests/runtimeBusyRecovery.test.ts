import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useWorkspaceStore } from '../src/renderer/src/store/useWorkspaceStore'
import { emptySlice } from '../src/renderer/src/store/workspaceHelpers'

/**
 * 渲染层重载（HMR / 刷新）会丢掉 slices.running，但运行时仍在本轮里。
 * 此后发送会被运行时以「Turn already in flight」拒绝：
 * - 界面必须把 running 恢复回来，后续发送回到排队，而不是一直报错；
 * - 普通终态事件则要清掉 live 标记。
 */

const THREAD = 'thread-live'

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

describe('运行时并发拒绝后的状态恢复', () => {
  it('Turn already in flight 时恢复 running 并保留 live 标记', () => {
    useWorkspaceStore.getState().handleRuntimeEvent({
      type: 'error',
      requestId: 'req-busy',
      threadId: THREAD,
      kind: 'preflight',
      message: 'Turn already in flight',
      userMessage: '当前会话已有任务正在执行，请等待完成或先点击停止。'
    })
    const state = useWorkspaceStore.getState()
    expect(state.slices[THREAD].running).toBe(true)
    expect(state.liveThreadIds).toContain(THREAD)
  })

  it('正常 done 终态移除 running 与 live 标记', () => {
    useWorkspaceStore.setState({
      slices: { [THREAD]: { ...emptySlice(), running: true } },
      liveThreadIds: [THREAD]
    })
    useWorkspaceStore.getState().handleRuntimeEvent({
      type: 'done',
      requestId: 'req-done',
      threadId: THREAD,
      deliverables: []
    })
    const state = useWorkspaceStore.getState()
    expect(state.slices[THREAD].running).toBe(false)
    expect(state.liveThreadIds).not.toContain(THREAD)
  })

  it('普通执行错误不保留 live 标记', () => {
    useWorkspaceStore.setState({
      slices: { [THREAD]: { ...emptySlice(), running: true } },
      liveThreadIds: [THREAD]
    })
    useWorkspaceStore.getState().handleRuntimeEvent({
      type: 'error',
      requestId: 'req-fail',
      threadId: THREAD,
      kind: 'execution-failed',
      message: 'boom'
    })
    expect(useWorkspaceStore.getState().liveThreadIds).not.toContain(THREAD)
  })
})
