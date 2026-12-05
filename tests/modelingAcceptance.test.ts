import { describe, expect, it } from 'vitest'
import {
  acceptanceNextStep,
  blendRgba,
  buildAcceptanceReport,
  checkDimensions,
  dimensionAssertPassed,
  resizeNearestRgba,
  sideBySideRgba,
  sortDiffsForFix,
  summarizeAcceptance,
  type AcceptanceDiff,
  type RgbaImage
} from '../src/runtime/tools/modelingAcceptance'

const diff = (p: Partial<AcceptanceDiff>): AcceptanceDiff => ({
  id: 'D1',
  part: '南立面窗',
  kind: 'size',
  severity: 'medium',
  note: '窗台偏高',
  status: 'open',
  ...p
})

describe('modelingAcceptance · 差异清单汇总与收敛', () => {
  it('无 open 的高/中差异即收敛，低严重度 open 不阻塞', () => {
    const s = summarizeAcceptance([
      diff({ id: 'D1', severity: 'low', status: 'open' }),
      diff({ id: 'D2', severity: 'high', status: 'fixed' }),
      diff({ id: 'D3', severity: 'medium', status: 'accepted' })
    ])
    expect(s.converged).toBe(true)
    expect(s.open).toBe(1)
    expect(s.openLow).toBe(1)
  })

  it('有 open 高严重度差异不收敛', () => {
    const s = summarizeAcceptance([diff({ severity: 'high', status: 'open' })])
    expect(s.converged).toBe(false)
    expect(s.openHigh).toBe(1)
  })

  it('下一步：收敛→done，未收敛未满轮→fix，满 3 轮→stop', () => {
    expect(acceptanceNextStep(1, [diff({ status: 'fixed' })]).action).toBe('done')
    expect(acceptanceNextStep(1, [diff({})]).action).toBe('fix')
    expect(acceptanceNextStep(3, [diff({})]).action).toBe('stop')
    expect(acceptanceNextStep(3, [diff({})]).reason).toContain('轮次上限')
  })

  it('修正顺序：open 优先、高严重度优先', () => {
    const sorted = sortDiffsForFix([
      diff({ id: 'D3', severity: 'low', status: 'open' }),
      diff({ id: 'D1', severity: 'high', status: 'fixed' }),
      diff({ id: 'D2', severity: 'high', status: 'open' }),
      diff({ id: 'D4', severity: 'medium', status: 'open' })
    ])
    expect(sorted.map((d) => d.id)).toEqual(['D2', 'D4', 'D3', 'D1'])
  })
})

describe('modelingAcceptance · 尺寸断言', () => {
  it('容差内 pass，超差 fail，没测到 missing 且整体不通过', () => {
    const results = checkDimensions(
      { wall_len: 8405, storey_h: 3150 },
      [
        { id: 'wall_len', label: '南墙长', expectedMm: 8400 },
        { id: 'storey_h', label: '层高', expectedMm: 3000, toleranceMm: 20 },
        { id: 'win_w', label: '窗宽', expectedMm: 1500 }
      ]
    )
    expect(results[0].status).toBe('pass')
    expect(results[0].deviationMm).toBe(5)
    expect(results[1].status).toBe('fail')
    expect(results[1].deviationMm).toBe(150)
    expect(results[2].status).toBe('missing')
    expect(dimensionAssertPassed(results)).toBe(false)
  })

  it('全部在容差内 → 通过', () => {
    const results = checkDimensions({ a: 100 }, [{ id: 'a', label: 'A', expectedMm: 105 }])
    expect(dimensionAssertPassed(results)).toBe(true)
  })
})

describe('modelingAcceptance · 报告', () => {
  it('报告含轮次、断言失败项、差异清单与未收敛结论', () => {
    const report = buildAcceptanceReport({
      roundsUsed: 3,
      diffs: [diff({ id: 'D1', severity: 'high', deviationMm: 120, note: '窗台高差' })],
      dimensionResults: checkDimensions({ h: 2900 }, [
        { id: 'h', label: '层高', expectedMm: 3000 }
      ]),
      evidencePaths: ['renders/qa/overlay.png']
    })
    expect(report).toContain('轮次：3 / 3')
    expect(report).toContain('[超差] 层高')
    expect(report).toContain('D1')
    expect(report).toContain('未收敛')
  })

  it('收敛且断言全过 → 结论已收敛', () => {
    const report = buildAcceptanceReport({
      roundsUsed: 2,
      diffs: [diff({ status: 'fixed' })],
      dimensionResults: checkDimensions({ h: 3000 }, [
        { id: 'h', label: '层高', expectedMm: 3000 }
      ])
    })
    expect(report).toContain('已收敛')
  })
})

describe('modelingAcceptance · 叠图像素数学', () => {
  const img = (w: number, h: number, fill: number): RgbaImage => ({
    data: new Uint8Array(w * h * 4).fill(fill),
    width: w,
    height: h
  })

  it('blendRgba 50% 混合取中值，尺寸不一致报错', () => {
    const out = blendRgba(img(1, 1, 0), img(1, 1, 200), 0.5)
    expect(out.data[0]).toBe(100)
    expect(() => blendRgba(img(1, 1, 0), img(2, 1, 0), 0.5)).toThrow('尺寸不一致')
  })

  it('resizeNearestRgba 放大按最近邻复制像素', () => {
    const src: RgbaImage = { data: new Uint8Array([10, 0, 0, 255, 20, 0, 0, 255]), width: 2, height: 1 }
    const out = resizeNearestRgba(src, 4, 1)
    expect([...out.data.filter((_, i) => i % 4 === 0)]).toEqual([10, 10, 20, 20])
  })

  it('sideBySideRgba 等高拼接且总宽 = 左 + 缝 + 右', () => {
    const out = sideBySideRgba(img(2, 2, 0), img(4, 4, 90), 8)
    expect(out.height).toBe(4)
    expect(out.width).toBe(4 + 8 + 4)
  })
})
