import { describe, expect, it } from 'vitest'
import {
  computeVisibleWorldRect,
  isNodeRectVisible,
  shouldCullNode,
  type CanvasNode,
  type CanvasView
} from '../src/renderer/src/components/canvas/canvasModel'
import { computeFitView } from '../src/renderer/src/components/canvas/canvasFit'
import { findFreeNodePlacement } from '../src/renderer/src/components/canvas/canvasPlacement'
import {
  parseThumbCacheMeta,
  planThumbCacheEviction,
  thumbCacheExtFor,
  thumbCacheKeyFor
} from '../src/main/thumbCache'

const view: CanvasView = { x: 0, y: 0, scale: 1 }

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

describe('computeVisibleWorldRect / isNodeRectVisible', () => {
  it('scale=1、无平移时，可见矩形 = 视口 + 边距外扩', () => {
    const rect = computeVisibleWorldRect(view, { w: 1000, h: 800 }, 100)
    expect(rect).toEqual({ x: -100, y: -100, w: 1200, h: 1000 })
  })

  it('缩放后边距按世界坐标换算', () => {
    const rect = computeVisibleWorldRect({ x: -200, y: -100, scale: 2 }, { w: 1000, h: 800 }, 100)
    // 左 = 200/2 - 50 = 50，上 = 100/2 - 50 = 0，宽 = 500 + 100，高 = 400 + 100
    expect(rect).toEqual({ x: 50, y: 0, w: 600, h: 500 })
  })

  it('相交判定：内/外/边缘相切', () => {
    const rect = computeVisibleWorldRect(view, { w: 1000, h: 800 }, 0)
    expect(isNodeRectVisible({ x: 10, y: 10, w: 50, h: 50 }, rect)).toBe(true)
    expect(isNodeRectVisible({ x: 2000, y: 10, w: 50, h: 50 }, rect)).toBe(false)
    expect(isNodeRectVisible({ x: 1000, y: 10, w: 50, h: 50 }, rect)).toBe(false)
    expect(isNodeRectVisible({ x: 999, y: 10, w: 50, h: 50 }, rect)).toBe(true)
  })
})

describe('shouldCullNode 裁剪判定', () => {
  const rect = computeVisibleWorldRect(view, { w: 1000, h: 800 }, 0)
  const far = { x: 5000, y: 5000 }

  it('视口外的图片/视频/文件/便签节点被裁', () => {
    for (const type of ['image', 'video', 'file', 'note'] as const) {
      expect(shouldCullNode(node({ type, ...far }), rect, new Set())).toBe(true)
    }
  })

  it('视口内不裁', () => {
    expect(shouldCullNode(node({ x: 10, y: 10 }), rect, new Set())).toBe(false)
  })

  it('分组/可执行/生成中节点永不裁', () => {
    expect(shouldCullNode(node({ type: 'group', ...far }), rect, new Set())).toBe(false)
    expect(shouldCullNode(node({ type: 'generate', ...far }), rect, new Set())).toBe(false)
    expect(shouldCullNode(node({ type: 'agent', ...far }), rect, new Set())).toBe(false)
    expect(shouldCullNode(node({ type: 'videoGen', ...far }), rect, new Set())).toBe(false)
    expect(
      shouldCullNode(node({ type: 'image', status: 'generating', ...far }), rect, new Set())
    ).toBe(false)
  })

  it('已选中与重命名中的节点不裁（保住拖拽/编辑）', () => {
    expect(shouldCullNode(node({ ...far }), rect, new Set(['n1']))).toBe(false)
    expect(shouldCullNode(node({ type: 'note', ...far }), rect, new Set(), 'n1')).toBe(false)
  })

  it('compare 节点（type=image 带 compare）视口外被裁', () => {
    expect(
      shouldCullNode(
        node({ ...far, compare: { beforePath: 'a.png', afterPath: 'b.png' } }),
        rect,
        new Set()
      )
    ).toBe(true)
  })
})

describe('findFreeNodePlacement 新节点避让', () => {
  const overlaps = (a: { x: number; y: number; w: number; h: number }, b: CanvasNode): boolean =>
    a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y

  it('空画布落在视口中心', () => {
    const p = findFreeNodePlacement([], { w: 240, h: 180 }, { x: 500, y: 400 })
    expect(p).toEqual({ x: 380, y: 310 })
  })

  it('中心已有节点时顺延到不重叠的相邻位置', () => {
    const existing = [node({ id: 'a', x: 380, y: 310, w: 240, h: 180 })]
    const size = { w: 240, h: 180 }
    const p = findFreeNodePlacement(existing, size, { x: 500, y: 400 })
    expect(overlaps({ ...p, ...size }, existing[0])).toBe(false)
    expect(Math.abs(p.x - 380) + Math.abs(p.y - 310)).toBeGreaterThan(0)
  })

  it('连续 12 次新增互不重叠', () => {
    const placed: CanvasNode[] = []
    const size = { w: 264, h: 212 }
    for (let i = 0; i < 12; i++) {
      const p = findFreeNodePlacement(placed, size, { x: 500, y: 400 })
      expect(placed.some((n) => overlaps({ ...p, ...size }, n))).toBe(false)
      placed.push(node({ id: `n${i}`, x: p.x, y: p.y, w: size.w, h: size.h }))
    }
  })
})

describe('thumbCache 纯逻辑', () => {
  it('键随路径/mtime/大小变化，相同输入稳定', () => {
    const k1 = thumbCacheKeyFor('C:/a/b.png', 1000, 200)
    expect(thumbCacheKeyFor('C:/a/b.png', 1000, 200)).toBe(k1)
    expect(thumbCacheKeyFor('C:/a/b.png', 1000.4, 200)).not.toBe(k1)
    expect(thumbCacheKeyFor('C:/a/b.png', 1001, 200)).not.toBe(k1)
    expect(thumbCacheKeyFor('C:/a/b.png', 1000, 201)).not.toBe(k1)
    expect(thumbCacheKeyFor('C:/a/c.png', 1000, 200)).not.toBe(k1)
    // 同大小同 mtime 覆盖写：内容摘要必须让键变化
    expect(
      thumbCacheKeyFor('C:/a/b.png', { mtimeMs: 1000, sizeBytes: 200, digest: 'aaaa' })
    ).not.toBe(
      thumbCacheKeyFor('C:/a/b.png', { mtimeMs: 1000, sizeBytes: 200, digest: 'bbbb' })
    )
    expect(k1).toMatch(/^[0-9a-f]{40}$/)
  })

  it('扩展名与 mime 对应', () => {
    expect(thumbCacheExtFor('image/png')).toBe('.png')
    expect(thumbCacheExtFor('image/jpeg')).toBe('.jpg')
  })

  it('边车解析容错', () => {
    expect(parseThumbCacheMeta('{"width":10,"height":20,"mime":"image/jpeg"}')).toEqual({
      width: 10,
      height: 20,
      mime: 'image/jpeg'
    })
    expect(parseThumbCacheMeta('{"width":0,"height":20,"mime":"image/jpeg"}')).toBeNull()
    expect(parseThumbCacheMeta('broken')).toBeNull()
    expect(parseThumbCacheMeta(null)).toBeNull()
  })

  it('容量治理：超限时删最旧的（含边车）', () => {
    const files = Array.from({ length: 10 }, (_, i) => ({
      name: `f${i}.jpg`,
      mtimeMs: i * 1000
    }))
    const doomed = planThumbCacheEviction(files, 8, 6)
    expect(doomed).toContain('f0.jpg')
    expect(doomed).toContain('f0.json')
    expect(doomed).toContain('f3.jpg')
    expect(doomed).not.toContain('f4.jpg')
    expect(planThumbCacheEviction(files.slice(0, 5), 8, 6)).toEqual([])
  })
})

describe('computeFitView（窗口变小时把节点等比缩进视口）', () => {
  const bounds = { minX: 100, minY: 100, width: 1200, height: 800 }

  it('小视口下缩放后整块内容落在视口内', () => {
    const v = computeFitView(bounds, { w: 600, h: 400 })
    const left = v.x + bounds.minX * v.scale
    const right = v.x + (bounds.minX + bounds.width) * v.scale
    const top = v.y + bounds.minY * v.scale
    const bottom = v.y + (bounds.minY + bounds.height) * v.scale
    expect(left).toBeGreaterThanOrEqual(0)
    expect(right).toBeLessThanOrEqual(600)
    expect(top).toBeGreaterThanOrEqual(0)
    expect(bottom).toBeLessThanOrEqual(400)
  })

  it('大视口不会把内容放大超过 1.1 倍', () => {
    expect(computeFitView(bounds, { w: 4000, h: 3000 }).scale).toBeLessThanOrEqual(1.1)
  })

  it('极小视口有缩放下限，不会出现 0 或负值', () => {
    const v = computeFitView(bounds, { w: 50, h: 50 })
    expect(v.scale).toBeGreaterThanOrEqual(0.1)
    expect(Number.isFinite(v.x)).toBe(true)
    expect(Number.isFinite(v.y)).toBe(true)
  })
})
