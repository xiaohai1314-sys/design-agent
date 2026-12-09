import { describe, expect, it } from 'vitest'
import { topologicalRunOrder } from '../src/renderer/src/components/canvas/canvasWorkflow'
import type { CanvasEdge, CanvasNode } from '../src/renderer/src/components/canvas/canvasModel'

const node = (id: string, type: CanvasNode['type'] = 'generate'): CanvasNode => ({
  id,
  type,
  x: 0,
  y: 0,
  w: 100,
  h: 100,
  z: 0,
  createdAt: 0
})

const edge = (from: string, to: string): CanvasEdge => ({
  id: `${from}->${to}`,
  from,
  to,
  kind: 'ai'
})

const idx = (order: string[], id: string): number => order.indexOf(id)

describe('topologicalRunOrder · 画布工作流串联', () => {
  it('链式 A→B→C 按依赖顺序排列', () => {
    const order = topologicalRunOrder(
      [node('A'), node('B'), node('C')],
      [edge('A', 'B'), edge('B', 'C')],
      'A'
    )
    expect(order).toEqual(['A', 'B', 'C'])
  })

  it('菱形 A→B、A→C、B→D、C→D：D 必在上游之后', () => {
    const order = topologicalRunOrder(
      [node('A'), node('B'), node('C'), node('D')],
      [edge('A', 'B'), edge('A', 'C'), edge('B', 'D'), edge('C', 'D')],
      'A'
    )
    expect(idx(order, 'A')).toBe(0)
    expect(idx(order, 'B')).toBeLessThan(idx(order, 'D'))
    expect(idx(order, 'C')).toBeLessThan(idx(order, 'D'))
    expect(order).toHaveLength(4)
  })

  it('存在环时不跳过节点、也不死循环（按 BFS 序补齐）', () => {
    const order = topologicalRunOrder(
      [node('A'), node('B')],
      [edge('A', 'B'), edge('B', 'A')],
      'A'
    )
    expect(order.sort()).toEqual(['A', 'B'])
  })

  it('起点不是动作节点时返回空', () => {
    expect(
      topologicalRunOrder([node('A', 'image'), node('B')], [edge('A', 'B')], 'A')
    ).toEqual([])
  })

  it('只保留动作节点（图片节点不计入运行队列）', () => {
    const order = topologicalRunOrder(
      [node('A'), node('IMG', 'image'), node('B')],
      [edge('A', 'IMG'), edge('IMG', 'B')],
      'A'
    )
    expect(order).toEqual(['A', 'B'])
  })
})
