import { describe, expect, it } from 'vitest'
import {
  TASK_WINDOW_QUERY_KEY,
  parseTaskWindowId,
  taskWindowTitle,
  withTaskWindowQuery
} from '../src/shared/taskWindow'

describe('parseTaskWindowId', () => {
  it('解析 ?taskWindow= 中的任务 id', () => {
    expect(parseTaskWindowId('?taskWindow=task-abc')).toBe('task-abc')
    expect(parseTaskWindowId('?foo=1&taskWindow=task-123&bar=2')).toBe('task-123')
  })

  it('没有参数或为空时返回 null', () => {
    expect(parseTaskWindowId('')).toBeNull()
    expect(parseTaskWindowId('?taskWindow=')).toBeNull()
    expect(parseTaskWindowId('?taskWindow=%20%20')).toBeNull()
    expect(parseTaskWindowId('?other=1')).toBeNull()
  })

  it('解码 URL 编码的任务 id', () => {
    expect(parseTaskWindowId('?taskWindow=task%20with%20space')).toBe('task with space')
  })
})

describe('withTaskWindowQuery', () => {
  it('无查询串时追加 ?', () => {
    expect(withTaskWindowQuery('http://localhost:5173/', 't1')).toBe(
      `http://localhost:5173/?${TASK_WINDOW_QUERY_KEY}=t1`
    )
  })

  it('已有查询串时追加 &', () => {
    expect(withTaskWindowQuery('http://localhost:5173/?a=1', 't1')).toBe(
      `http://localhost:5173/?a=1&${TASK_WINDOW_QUERY_KEY}=t1`
    )
  })

  it('保留 hash 并对任务 id 编码', () => {
    expect(withTaskWindowQuery('http://localhost:5173/?a=1#/chat', 'a b&c')).toBe(
      `http://localhost:5173/?a=1&${TASK_WINDOW_QUERY_KEY}=a%20b%26c#/chat`
    )
  })

  it('生成结果可被 parseTaskWindowId 还原', () => {
    const url = withTaskWindowQuery('file:///app/index.html?x=1', 'task/中文')
    const search = url.slice(url.indexOf('?'))
    expect(parseTaskWindowId(search)).toBe('task/中文')
  })
})

describe('taskWindowTitle', () => {
  it('带任务标题时拼接后缀', () => {
    expect(taskWindowTitle(' 客厅方案 ')).toBe('客厅方案 · 独立窗口')
  })

  it('标题为空时使用默认标题', () => {
    expect(taskWindowTitle('')).toBe('任务独立窗口')
    expect(taskWindowTitle(undefined)).toBe('任务独立窗口')
  })
})
