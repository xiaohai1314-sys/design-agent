import { describe, expect, it, vi } from 'vitest'
import {
  canvasViewStorageKey,
  decideCanvasLoad,
  emptyCanvas,
  loadCanvasViewLocal,
  saveCanvasViewLocal,
  saveNoticeTransition,
  serializeCanvas,
  type CanvasNode
} from '../src/renderer/src/components/canvas/canvasModel'

const node = (id: string): CanvasNode => ({
  id,
  type: 'note',
  x: 0,
  y: 0,
  w: 100,
  h: 80,
  z: 1,
  createdAt: 1
})

describe('decideCanvasLoad 载入来源决策', () => {
  it('磁盘有数据 → 用磁盘，不迁移', () => {
    const disk = serializeCanvas({ ...emptyCanvas(), nodes: [node('d1')] })
    const legacy = serializeCanvas({ ...emptyCanvas(), nodes: [node('l1')] })
    const d = decideCanvasLoad(disk, legacy)
    expect(d.source).toBe('disk')
    expect(d.needsMigration).toBe(false)
    expect(d.state?.nodes.map((n) => n.id)).toEqual(['d1'])
  })

  it('磁盘缺失 → 回退旧 localStorage 并标记待迁移', () => {
    const legacy = serializeCanvas({ ...emptyCanvas(), nodes: [node('l1')] })
    const d = decideCanvasLoad(null, legacy)
    expect(d.source).toBe('legacy')
    expect(d.needsMigration).toBe(true)
    expect(d.state?.nodes.map((n) => n.id)).toEqual(['l1'])
  })

  it('磁盘损坏（解析不出）→ 同样回退旧数据并迁移覆盖', () => {
    const legacy = serializeCanvas({ ...emptyCanvas(), nodes: [node('l1')] })
    const d = decideCanvasLoad('{"version":9,"nodes":"broken"}', legacy)
    expect(d.source).toBe('legacy')
    expect(d.needsMigration).toBe(true)
  })

  it('两者都没有 → empty', () => {
    const d = decideCanvasLoad(null, null)
    expect(d.source).toBe('empty')
    expect(d.state).toBeNull()
    expect(d.needsMigration).toBe(false)
  })

  it('两者都是坏数据 → empty', () => {
    const d = decideCanvasLoad('not json', '{"version":3}')
    expect(d.source).toBe('empty')
    expect(d.state).toBeNull()
  })
})

describe('saveNoticeTransition 保存失败提示节流', () => {
  it('成功→失败 才报 failed', () => {
    expect(saveNoticeTransition(false, true)).toBe('failed')
  })
  it('持续失败不重复报', () => {
    expect(saveNoticeTransition(true, true)).toBeNull()
  })
  it('失败→恢复 报 recovered', () => {
    expect(saveNoticeTransition(true, false)).toBe('recovered')
  })
  it('持续成功不报', () => {
    expect(saveNoticeTransition(false, false)).toBeNull()
  })
})

describe('canvasViewStorageKey', () => {
  it('视图键 = 全量键 + :view 后缀', () => {
    expect(canvasViewStorageKey('design-agent:canvas:global')).toBe(
      'design-agent:canvas:global:view'
    )
  })

  it('视图小状态写入后能读回，坏数据回退 null', () => {
    const store = new Map<string, string>()
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => store.set(k, v),
      removeItem: (k: string) => store.delete(k)
    })
    const key = 'design-agent:canvas:test-view'
    store.set(canvasViewStorageKey(key), '{"x":12,"y":-30,"scale":0.75}')
    expect(loadCanvasViewLocal(key)).toEqual({ x: 12, y: -30, scale: 0.75 })
    saveCanvasViewLocal(key, { x: 1, y: 2, scale: 1.5 })
    expect(loadCanvasViewLocal(key)).toEqual({ x: 1, y: 2, scale: 1.5 })
    store.set(canvasViewStorageKey(key), 'not json')
    expect(loadCanvasViewLocal(key)).toBeNull()
    vi.unstubAllGlobals()
  })
})
