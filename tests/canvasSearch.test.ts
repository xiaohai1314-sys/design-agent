import { describe, expect, it } from 'vitest'
import {
  computeFocusView,
  searchCanvasNodes
} from '../src/renderer/src/components/canvas/canvasSearch'
import type { CanvasNode } from '../src/renderer/src/components/canvas/canvasModel'

const node = (patch: Partial<CanvasNode>): CanvasNode => ({
  id: 'n1',
  type: 'image',
  x: 0,
  y: 0,
  w: 200,
  h: 150,
  z: 1,
  createdAt: 1,
  ...patch
})

describe('searchCanvasNodes 板上搜索匹配', () => {
  const nodes = [
    node({ id: 'a', title: '南立面效果图', path: 'C:/renders/south_elevation.png' }),
    node({ id: 'b', type: 'generate', title: '生图节点', prompt: '把外墙换成干挂石材' }),
    node({ id: 'c', type: 'agent', title: '建模节点', goal: '按平面图建三层框架' }),
    node({ id: 'd', type: 'note', title: '设计备注', note: '业主确认：石材用浅灰色' }),
    node({ id: 'e', title: '生成中', status: 'generating' })
  ]

  it('空关键词不命中', () => {
    expect(searchCanvasNodes(nodes, '  ')).toEqual([])
  })

  it('按标题命中（不区分大小写）', () => {
    const hits = searchCanvasNodes(nodes, '南立面')
    expect(hits.map((h) => h.node.id)).toEqual(['a'])
    expect(hits[0].field).toBe('title')
  })

  it('按提示词/目标/备注命中并标注字段', () => {
    expect(searchCanvasNodes(nodes, '干挂石材')[0].field).toBe('prompt')
    expect(searchCanvasNodes(nodes, '三层框架')[0].field).toBe('goal')
    const noteHit = searchCanvasNodes(nodes, '浅灰色')
    expect(noteHit.map((h) => h.node.id)).toEqual(['d'])
    expect(noteHit[0].field).toBe('note')
  })

  it('按文件名命中', () => {
    const hits = searchCanvasNodes(nodes, 'SOUTH_ELEVATION')
    expect(hits.map((h) => h.node.id)).toEqual(['a'])
    expect(hits[0].field).toBe('path')
  })

  it('多字段可命中时取首个字段（标题优先）', () => {
    const hits = searchCanvasNodes(nodes, '石材')
    // b 的提示词与 d 的备注都含「石材」；a 标题不含 → 按节点顺序 b 先、d 后
    expect(hits.map((h) => h.node.id)).toEqual(['b', 'd'])
  })

  it('生成中占位节点不参与搜索', () => {
    expect(searchCanvasNodes(nodes, '生成中')).toEqual([])
  })
})

describe('computeFocusView 定位视图', () => {
  it('节点中心对齐视口中心，保持缩放', () => {
    const v = computeFocusView({ x: 100, y: 200, w: 200, h: 100 }, { w: 1000, h: 800 }, 1.5)
    // 中心 (200, 250)；x = 500 - 200*1.5 = 200；y = 400 - 250*1.5 = 25
    expect(v).toEqual({ scale: 1.5, x: 200, y: 25 })
  })
})
