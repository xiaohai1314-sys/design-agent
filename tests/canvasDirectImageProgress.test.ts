import { describe, expect, it } from 'vitest'
import { mergeDirectImageProgress } from '../src/renderer/src/components/canvas/canvasDirectImageProgress'

/**
 * 画布直连出图分步进度归并：并行模式下多个步骤同时 start、完成顺序不固定。
 */
describe('mergeDirectImageProgress', () => {
  it('并行三视图：三个 start 同时 active，按完成顺序累加 completed', () => {
    let state = mergeDirectImageProgress(undefined, {
      index: 1,
      total: 3,
      completed: 0,
      label: '正视图',
      state: 'start'
    })
    state = mergeDirectImageProgress(state, {
      index: 2,
      total: 3,
      completed: 0,
      label: '侧视图',
      state: 'start'
    })
    state = mergeDirectImageProgress(state, {
      index: 3,
      total: 3,
      completed: 0,
      label: '俯视图',
      state: 'start'
    })
    expect(state.active).toEqual(['正视图', '侧视图', '俯视图'])
    expect(state.done).toEqual([])
    expect(state.completed).toBe(0)

    // 侧视图先完成
    state = mergeDirectImageProgress(state, {
      index: 2,
      total: 3,
      completed: 1,
      label: '侧视图',
      state: 'done'
    })
    expect(state.active).toEqual(['正视图', '俯视图'])
    expect(state.done).toEqual(['侧视图'])
    expect(state.completed).toBe(1)

    state = mergeDirectImageProgress(state, {
      index: 1,
      total: 3,
      completed: 2,
      label: '正视图',
      state: 'done'
    })
    state = mergeDirectImageProgress(state, {
      index: 3,
      total: 3,
      completed: 3,
      label: '俯视图',
      state: 'done'
    })
    expect(state.active).toEqual([])
    expect(state.done).toEqual(['侧视图', '正视图', '俯视图'])
    expect(state.completed).toBe(3)
  })

  it('拼版阶段沿用同一 total，不会清空已完成数', () => {
    const doneViews = { total: 3, completed: 3, active: [], done: ['正视图', '侧视图', '俯视图'] }
    const state = mergeDirectImageProgress(doneViews, {
      index: 3,
      total: 3,
      completed: 3,
      label: '拼版',
      state: 'start'
    })
    expect(state.active).toEqual(['拼版'])
    expect(state.completed).toBe(3)
    expect(state.done).toEqual(['正视图', '侧视图', '俯视图'])
  })

  it('不同 total 视为新批次，重置旧进度', () => {
    const prev = { total: 4, completed: 3, active: ['正面'], done: ['正面', '左侧45°', '右侧45°'] }
    const state = mergeDirectImageProgress(prev, {
      index: 1,
      total: 2,
      completed: 0,
      label: '主体层',
      state: 'start'
    })
    expect(state).toEqual({ total: 2, completed: 0, active: ['主体层'], done: [] })
  })
})
