import { describe, expect, it } from 'vitest'
import { translateSiteItem, type PlanDoc } from '../src/renderer/src/components/planReviewModel'

const baseDoc = (): PlanDoc => ({
  schema: 'plan/v1',
  walls: [],
  openings: [],
  rooms: [],
  site: {
    steps: [
      {
        id: 'ST1',
        box: [[0, 0], [100, 0], [100, 100], [0, 100]],
        count: 3,
        z_top: -20,
        z_bottom: -450,
        treads: [{ polygon: [[0, 0], [100, 0], [100, 50], [0, 50]], z0: -100, z1: -50 }]
      }
    ],
    ramps: [
      {
        id: 'RM1',
        points: [[0, 0], [100, 0]],
        width: 1200,
        z_start: -450,
        z_end: 0,
        segments: [
          { polygon: [[0, 0], [100, 0], [100, 100], [0, 100]], start: [0, 0], end: [100, 0], z0: -450, z1: 0 }
        ]
      }
    ],
    canopies: [{ id: 'CP1', polygon: [[0, 0], [100, 0], [100, 100], [0, 100]], z: 2700, thickness: 150 }],
    trims: [{ id: 'TR1', kind: 'pilaster', polygon: [[0, 0], [100, 0], [100, 100], [0, 100]], z0: -450, z1: 2800 }]
  }
})

describe('translateSiteItem（室外构件拖拽）', () => {
  it('台阶整体平移，踏步跟随并标记 manual', () => {
    const next = translateSiteItem(baseDoc(), 'site-step', 'ST1', [1234, -567])
    const step = next.site?.steps?.[0]
    expect(step?.box[0]).toEqual([1230, -570])
    expect(step?.treads?.[0]?.polygon[2]).toEqual([1330, -520])
    expect(step?.manual).toBe(true)
    // 原文档不被修改
    expect(baseDoc().site?.steps?.[0]?.box[0]).toEqual([0, 0])
  })

  it('坡道平移时中心线与分段一起移动', () => {
    const next = translateSiteItem(baseDoc(), 'site-ramp', 'RM1', [200, 300])
    const ramp = next.site?.ramps?.[0]
    expect(ramp?.points).toEqual([[200, 300], [300, 300]])
    expect(ramp?.segments?.[0]?.polygon[3]).toEqual([200, 400])
    expect(ramp?.manual).toBe(true)
  })

  it('雨篷与壁柱按多边形平移', () => {
    const canopy = translateSiteItem(baseDoc(), 'site-canopy', 'CP1', [-100, 0])
    expect(canopy.site?.canopies?.[0]?.polygon[0]).toEqual([-100, 0])
    const trim = translateSiteItem(baseDoc(), 'site-trim', 'TR1', [0, 100])
    expect(trim.site?.trims?.[0]?.polygon[0]).toEqual([0, 100])
  })

  it('不存在的构件 id 不改变文档', () => {
    const next = translateSiteItem(baseDoc(), 'site-step', 'NOPE', [100, 100])
    expect(next.site?.steps?.[0]?.box[0]).toEqual([0, 0])
  })
})
