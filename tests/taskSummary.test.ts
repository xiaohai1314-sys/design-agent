import { describe, expect, it } from 'vitest'
import type { PersistedTurnItem } from '../src/shared/ipc'
import { buildRunSummary } from '../src/renderer/src/taskSummary'

/** 任务运行摘要回归：回合/Token/耗时聚合、渠道命中统计、工具时间线与失败点。 */

function userTurn(id: string, text = '问题'): PersistedTurnItem {
  return { id, role: 'user', text, createdAt: 1000 }
}

function assistantTurn(overrides: Partial<Extract<PersistedTurnItem, { role: 'assistant' }>> = {}): PersistedTurnItem {
  return {
    id: 'a1',
    role: 'assistant',
    requestId: 'r1',
    reasoning: '',
    content: '',
    toolCalls: [],
    todos: [],
    deliverables: [],
    status: 'completed',
    createdAt: 1000,
    finishedAt: 4000,
    ...overrides
  }
}

describe('基础聚合', () => {
  it('统计回合数、耗时与 Token', () => {
    const turns: PersistedTurnItem[] = [
      userTurn('u1'),
      assistantTurn({
        usage: {
          inputTokens: 100,
          outputTokens: 50,
          cacheReadTokens: 20,
          cacheCreationTokens: 10,
          totalTokens: 180,
          modelCalls: 3,
          model: 'gemini-4-neon'
        }
      }),
      userTurn('u2'),
      assistantTurn({ id: 'a2', createdAt: 5000, finishedAt: 8000, usage: {
        inputTokens: 200, outputTokens: 30, cacheReadTokens: 0, cacheCreationTokens: 0, totalTokens: 230, modelCalls: 2, model: 'gemini-4-neon'
      } })
    ]
    const s = buildRunSummary(turns)
    expect(s.turnCount).toBe(4)
    expect(s.userTurnCount).toBe(2)
    expect(s.assistantTurnCount).toBe(2)
    expect(s.totalDurationMs).toBe(3000 + 3000)
    expect(s.tokens).toMatchObject({ input: 300, output: 80, cacheRead: 20, cacheCreation: 10, total: 410, modelCalls: 5 })
    expect(s.models).toEqual(['gemini-4-neon'])
  })

  it('空回合列表返回全零', () => {
    const s = buildRunSummary([])
    expect(s.turnCount).toBe(0)
    expect(s.tools.total).toBe(0)
    expect(s.channelHits).toEqual([])
  })
})

describe('工具时间线与失败点', () => {
  it('工具按回合顺序进入时间线并统计成败', () => {
    const turns: PersistedTurnItem[] = [
      userTurn('u1'),
      assistantTurn({
        toolCalls: [
          { id: 't1', name: 'write_todos', message: '计划', status: 'success', toolData: { kind: 'write_todos', todos: [{ content: 'a' }, { content: 'b' }] } },
          { id: 't2', name: 'generate_image', message: '出图', status: 'success', toolData: { kind: 'generate_image', imagePath: 'C:/ws/renders/a.png', channelName: '方舟', model: 'seedream' } },
          { id: 't3', name: 'run_skill_script', message: '脚本', status: 'error', delta: 'Exit code: 1\nstderr: boom' }
        ]
      }),
      userTurn('u2'),
      assistantTurn({ id: 'a2', status: 'error', errorMessage: 'Connection error.' })
    ]
    const s = buildRunSummary(turns)
    expect(s.tools).toEqual({ total: 3, ok: 2, failed: 1, running: 0 })
    expect(s.toolTimeline.map((t) => `${t.turnNo}:${t.name}`)).toEqual(['1:write_todos', '1:generate_image', '1:run_skill_script'])
    expect(s.toolTimeline[0].detail).toBe('2 步')
    expect(s.toolTimeline[1].detail).toBe('a.png')
    expect(s.failures.map((f) => f.where)).toEqual(['第 1 轮 · run_skill_script', '第 2 轮回答'])
    expect(s.failures[1].message).toBe('Connection error.')
  })

  it('中止的回合记入失败点', () => {
    const s = buildRunSummary([userTurn('u1'), assistantTurn({ status: 'aborted' })])
    expect(s.failures).toEqual([{ where: '第 1 轮回答', message: '本轮被中止' }])
  })
})

describe('渠道命中统计', () => {
  it('按渠道+模型聚合出图/视频/改图调用', () => {
    const turns: PersistedTurnItem[] = [
      userTurn('u1'),
      assistantTurn({
        toolCalls: [
          { id: 't1', name: 'generate_image', message: '', status: 'success', toolData: { kind: 'generate_image', channelName: '方舟', model: 'seedream' } },
          { id: 't2', name: 'generate_image', message: '', status: 'success', toolData: { kind: 'generate_image', channelName: '方舟', model: 'seedream' } },
          { id: 't3', name: 'edit_image_with_ref', message: '', status: 'success', toolData: { kind: 'edit_image_with_ref', channelName: 'Banana 中转', model: 'banana-pro' } },
          { id: 't4', name: 'generate_video', message: '', status: 'success', toolData: { kind: 'generate_video', channelName: '方舟', model: 'seedream' } }
        ]
      })
    ]
    const s = buildRunSummary(turns)
    expect(s.channelHits).toHaveLength(2)
    expect(s.channelHits[0]).toMatchObject({ channelName: '方舟', model: 'seedream', count: 3 })
    expect(s.channelHits[0].kinds.sort()).toEqual(['generate_image', 'generate_video'])
    expect(s.channelHits[1]).toMatchObject({ channelName: 'Banana 中转', count: 1 })
  })

  it('无渠道归属的工具（规范检索等）不计入渠道命中', () => {
    const turns: PersistedTurnItem[] = [
      userTurn('u1'),
      assistantTurn({
        toolCalls: [
          { id: 't1', name: 'retrieve_regulation_chunks', message: '', status: 'success', toolData: { kind: 'regulation_chunks', total: 3 } }
        ]
      })
    ]
    const s = buildRunSummary(turns)
    expect(s.channelHits).toEqual([])
    expect(s.toolTimeline[0].detail).toBe('3 条')
  })
})
