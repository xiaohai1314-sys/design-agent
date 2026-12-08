import { afterEach, describe, expect, it } from 'vitest'
import {
  planDeliverableReconcile,
  readReconcileMarker,
  reconcileAnchor,
  writeReconcileMarker
} from '../src/renderer/src/components/canvas/canvasReconcile'
import { createNodeFromPath, type CanvasNode } from '../src/renderer/src/components/canvas/canvasModel'

/**
 * 交付图补位：离开画布/切换任务期间生成的图，回到该任务时补进画布。
 * 关键约束是幂等——只补标记之后的新回合，且绝不重复已落位/已对账的内容。
 */

const deliverable = (path: string, turnNumber: number, title = '图') => ({
  path,
  title,
  kind: 'image' as const,
  turnNumber
})

const node = (path: string): CanvasNode => createNodeFromPath(path, 'n', 0, 0, 1)

describe('planDeliverableReconcile', () => {
  it('首次对账只记基线，不回溯历史', () => {
    const plan = planDeliverableReconcile({
      deliverables: [deliverable('C:/p/1.png', 1), deliverable('C:/p/2.png', 2)],
      nodes: [],
      marker: null
    })
    expect(plan.baseline).toBe(true)
    expect(plan.add).toEqual([])
    expect(plan.marker).toBe(2)
  })

  it('只补标记之后的新回合，且按回合升序', () => {
    const plan = planDeliverableReconcile({
      deliverables: [
        deliverable('C:/p/3.png', 3),
        deliverable('C:/p/1.png', 1),
        deliverable('C:/p/2.png', 2)
      ],
      nodes: [],
      marker: 1
    })
    expect(plan.add.map((a) => a.path)).toEqual(['C:/p/2.png', 'C:/p/3.png'])
    expect(plan.marker).toBe(3)
  })

  it('已在画布上的路径不重复补位', () => {
    const plan = planDeliverableReconcile({
      deliverables: [deliverable('C:/p/1.png', 1), deliverable('C:/p/2.png', 2)],
      nodes: [node('C:/p/1.png')],
      marker: 0
    })
    expect(plan.add.map((a) => a.path)).toEqual(['C:/p/2.png'])
  })

  it('对比卡的前后图都算已落位', () => {
    const compare: CanvasNode = {
      ...node('C:/p/after.png'),
      compare: { beforePath: 'C:/p/before.png', afterPath: 'C:/p/after.png' }
    }
    const plan = planDeliverableReconcile({
      deliverables: [deliverable('C:/p/before.png', 1), deliverable('C:/p/after.png', 1)],
      nodes: [compare],
      marker: 0
    })
    expect(plan.add).toEqual([])
  })

  it('非图片交付（视频/文档）不进画布', () => {
    const plan = planDeliverableReconcile({
      deliverables: [
        { path: 'C:/p/a.mp4', title: '视频', kind: 'video' as const, turnNumber: 1 },
        deliverable('C:/p/a.png', 1)
      ],
      nodes: [],
      marker: 0
    })
    expect(plan.add.map((a) => a.path)).toEqual(['C:/p/a.png'])
  })

  it('无交付物时标记归零，不产生补位', () => {
    const plan = planDeliverableReconcile({ deliverables: [], nodes: [], marker: 5 })
    expect(plan.add).toEqual([])
    expect(plan.marker).toBe(5)
  })
})

describe('reconcileAnchor', () => {
  it('空画布给固定起点', () => {
    expect(reconcileAnchor([])).toEqual({ x: 120, y: 120 })
  })

  it('落在现有内容右侧、顶对齐', () => {
    const a: CanvasNode = { ...node('C:/p/a.png'), x: 100, y: 40, w: 200, h: 100 }
    const b: CanvasNode = { ...node('C:/p/b.png'), x: 400, y: 300, w: 180, h: 120 }
    expect(reconcileAnchor([a, b])).toEqual({ x: 400 + 180 + 96, y: 40 })
  })
})

describe('对账标记存储', () => {
  const store = new Map<string, string>()
  const originalWindow = (globalThis as { window?: unknown }).window

  afterEach(() => {
    ;(globalThis as { window?: unknown }).window = originalWindow
    store.clear()
  })

  it('读写往返；无记录返回 null', () => {
    ;(globalThis as { window?: unknown }).window = {
      localStorage: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => void store.set(k, v)
      }
    }
    expect(readReconcileMarker('t1')).toBeNull()
    writeReconcileMarker('t1', 7)
    expect(readReconcileMarker('t1')).toBe(7)
    expect(readReconcileMarker('t2')).toBeNull()
  })

  it('存储不可用时降级为 null，不抛错', () => {
    ;(globalThis as { window?: unknown }).window = {
      localStorage: {
        getItem: () => {
          throw new Error('denied')
        },
        setItem: () => {
          throw new Error('denied')
        }
      }
    }
    expect(readReconcileMarker('t1')).toBeNull()
    expect(() => writeReconcileMarker('t1', 1)).not.toThrow()
  })
})
