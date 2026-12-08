import { describe, expect, it } from 'vitest'
import {
  createActionNode,
  createNodeFromPath,
  type CanvasEdge,
  type CanvasNode
} from '../src/renderer/src/components/canvas/canvasModel'
import { dropStaleGeneratingNodes } from '../src/renderer/src/components/canvas/canvasNodeSweep'

/**
 * 载入画布时清理「生成中」残留占位卡：
 * 任务登记不跨载入/任务切换存活，占位卡不会再有结果回填，必须清掉以免永远转圈。
 */
describe('dropStaleGeneratingNodes', () => {
  const img = createNodeFromPath('C:/proj/白模.png', '白模', 0, 0, 1)
  const gen = createActionNode('generate', 400, 0, 2)
  const stale: CanvasNode = {
    id: 'ph-1',
    type: 'image',
    status: 'generating',
    x: 600,
    y: 0,
    w: 280,
    h: 200,
    z: 3,
    title: 'AI 生成中…',
    createdAt: Date.now()
  }
  const nodes: CanvasNode[] = [img, gen, stale]
  const edges: CanvasEdge[] = [
    { id: 'e1', from: img.id, to: gen.id, kind: 'manual' },
    { id: 'e2', from: gen.id, to: stale.id, kind: 'ai' },
    { id: 'e3', from: img.id, to: stale.id, kind: 'ai' }
  ]

  it('没有生成中节点时原样返回，不产生新引用', () => {
    const res = dropStaleGeneratingNodes([img, gen], edges.slice(0, 1))
    expect(res.removed).toBe(0)
    expect(res.nodes).toHaveLength(2)
    expect(res.edges).toHaveLength(1)
  })

  it('移除占位卡及与之相连的边，保留其余节点与连线', () => {
    const res = dropStaleGeneratingNodes(nodes, edges)
    expect(res.removed).toBe(1)
    expect(res.nodes.map((n) => n.id)).toEqual([img.id, gen.id])
    // e2 / e3 连到占位卡 → 删除；e1 与占位卡无关 → 保留
    expect(res.edges.map((e) => e.id)).toEqual(['e1'])
  })

  it('多个残留占位卡一并清理并计数', () => {
    const stale2: CanvasNode = { ...stale, id: 'ph-2' }
    const res = dropStaleGeneratingNodes([...nodes, stale2], edges)
    expect(res.removed).toBe(2)
    expect(res.nodes.some((n) => n.status === 'generating')).toBe(false)
  })
})
