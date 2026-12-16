import { describe, expect, it } from 'vitest'
import {
  acceptanceNextStep,
  applyCorrectionPlan,
  blendRgba,
  buildAcceptanceReport,
  buildCorrectionReport,
  checkDimensions,
  correctionNextStep,
  correctionTotalDeviation,
  dimensionAssertPassed,
  planDimensionCorrections,
  resizeNearestRgba,
  sideBySideRgba,
  sortDiffsForFix,
  summarizeAcceptance,
  normalizeAcceptanceDiffs,
  type AcceptanceDiff,
  type CorrectionMapping,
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

  it('normalizeAcceptanceDiffs 拒绝空对象与字段非法条目，合法条目原样归一', () => {
    expect(normalizeAcceptanceDiffs([{}])).toBeNull()
    expect(normalizeAcceptanceDiffs([diff({}), {}])).toBeNull()
    expect(normalizeAcceptanceDiffs([diff({ status: 'done' as never })])).toBeNull()
    expect(normalizeAcceptanceDiffs([diff({ severity: 'critical' as never })])).toBeNull()
    expect(normalizeAcceptanceDiffs([diff({ kind: 'unknown' as never })])).toBeNull()
    expect(normalizeAcceptanceDiffs([{ ...diff({}), deviationMm: '12' as never }])).toBeNull()
    expect(normalizeAcceptanceDiffs({ oops: true })).toBeNull()
    expect(normalizeAcceptanceDiffs([diff({})])).toEqual([diff({})])
    // 兼容宿主 snake_case 偏差字段
    const snake = { ...diff({}), deviation_mm: 12 } as Record<string, unknown>
    delete snake.deviationMm
    expect(normalizeAcceptanceDiffs([snake])?.[0].deviationMm).toBe(12)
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

  it('空断言结果不算通过（缺测不能蒙混过关）', () => {
    expect(dimensionAssertPassed([])).toBe(false)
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

describe('modelingAcceptance · 断言自动修正', () => {
  const mapping: CorrectionMapping = {
    storey_h: { component: '主楼梯', param: 'floor_h' },
    win_w: { component: '南窗', param: 'width' }
  }
  const params = { 主楼梯: { floor_h: 3600 }, 南窗: { width: 1500 } }

  it('线性修正：修正量 = 期望 − 实测，参数直改', () => {
    const results = checkDimensions({ storey_h: 3550 }, [
      { id: 'storey_h', label: '层高', expectedMm: 3600 }
    ])
    const plan = planDimensionCorrections(results, mapping, params)
    expect(plan.uncorrectable).toEqual([])
    expect(plan.corrections).toEqual([
      { dimId: 'storey_h', label: '层高', component: '主楼梯', param: 'floor_h', fromValue: 3600, deltaMm: 50, toValue: 3650 }
    ])
    const next = applyCorrectionPlan(params, plan)
    expect(next.主楼梯.floor_h).toBe(3650)
    expect(params.主楼梯.floor_h).toBe(3600) // 原参数集不被改动
  })

  it('scale 映射按比例修正（如实测是参数的 2 倍关系）', () => {
    const results = checkDimensions({ win_w: 1440 }, [
      { id: 'win_w', label: '窗宽', expectedMm: 1500 }
    ])
    const plan = planDimensionCorrections(results, { win_w: { component: '南窗', param: 'width', scale: 0.5 } }, params)
    expect(plan.corrections[0].deltaMm).toBe(30)
    expect(plan.corrections[0].toValue).toBe(1530)
  })

  it('missing / 映射缺失 / 当前值缺失都列为不可修正并写明原因', () => {
    const results = checkDimensions({ unmapped: 100, storey_h: 3000 }, [
      { id: 'ghost', label: '没测到', expectedMm: 100 },
      { id: 'unmapped', label: '无映射', expectedMm: 900 },
      { id: 'storey_h', label: '层高', expectedMm: 3600 }
    ])
    const plan = planDimensionCorrections(results, { storey_h: { component: '不存在的组件', param: 'floor_h' } }, params)
    expect(plan.corrections).toEqual([])
    const reasons = Object.fromEntries(plan.uncorrectable.map((u) => [u.dimId, u.reason]))
    expect(reasons.ghost).toContain('未测到')
    expect(reasons.unmapped).toContain('修正映射缺失')
    expect(reasons.storey_h).toContain('没有 不存在的组件.floor_h')
  })

  it('修正后参数 ≤ 0 不硬凑', () => {
    const results = checkDimensions({ win_w: 4000 }, [
      { id: 'win_w', label: '窗宽', expectedMm: 1500 }
    ])
    const plan = planDimensionCorrections(results, mapping, { 南窗: { width: 1500 } })
    expect(plan.corrections).toEqual([])
    expect(plan.uncorrectable[0].reason).toContain('≤ 0')
  })

  it('同一参数被两项映射时逐项累加', () => {
    const results = checkDimensions({ storey_h: 3550, storey_h2: 3540 }, [
      { id: 'storey_h', label: '层高', expectedMm: 3600 },
      { id: 'storey_h2', label: '层高复测', expectedMm: 3600 }
    ])
    const plan = planDimensionCorrections(
      results,
      { storey_h: { component: '主楼梯', param: 'floor_h' }, storey_h2: { component: '主楼梯', param: 'floor_h' } },
      params
    )
    expect(plan.corrections.map((c) => c.toValue)).toEqual([3650, 3710])
  })

  it('下一步判定：全过 done / 有可修正 fix / 满 2 轮 stop / 无改善 stop / 无可修正 stop', () => {
    const okResults = checkDimensions({ storey_h: 3600 }, [{ id: 'storey_h', label: '层高', expectedMm: 3600 }])
    const okPlan = planDimensionCorrections(okResults, mapping, params)
    expect(correctionNextStep(0, okResults, okPlan).action).toBe('done')

    const badResults = checkDimensions({ storey_h: 3550 }, [{ id: 'storey_h', label: '层高', expectedMm: 3600 }])
    const badPlan = planDimensionCorrections(badResults, mapping, params)
    expect(correctionNextStep(0, badResults, badPlan).action).toBe('fix')
    expect(correctionNextStep(2, badResults, badPlan).action).toBe('stop')
    expect(correctionNextStep(2, badResults, badPlan).reason).toContain('禁止宣称通过')
    // 无改善：上一轮总偏差 50，本轮还是 50
    expect(correctionNextStep(1, badResults, badPlan, 50).action).toBe('stop')
    expect(correctionNextStep(1, badResults, badPlan, 50).reason).toContain('未改善')
    // 有改善则继续
    expect(correctionNextStep(1, badResults, badPlan, 80).action).toBe('fix')
    // 剩余全不可修正 → stop
    const stuckPlan = planDimensionCorrections(badResults, {}, params)
    expect(correctionNextStep(0, badResults, stuckPlan).action).toBe('stop')
  })

  it('总偏差只计 fail 项，missing 不计', () => {
    const results = checkDimensions({ a: 80, b: 230 }, [
      { id: 'a', label: 'A', expectedMm: 100 },
      { id: 'b', label: 'B', expectedMm: 200 },
      { id: 'c', label: 'C', expectedMm: 500 }
    ])
    expect(correctionTotalDeviation(results)).toBe(50)
  })

  it('修正报告列出参数改动与不可修正原因', () => {
    const results = checkDimensions({ storey_h: 3550 }, [
      { id: 'storey_h', label: '层高', expectedMm: 3600 },
      { id: 'ghost', label: '缺测项', expectedMm: 100 }
    ])
    const plan = planDimensionCorrections(results, mapping, params)
    const report = buildCorrectionReport(plan)
    expect(report).toContain('主楼梯.floor_h 3600 → 3650')
    expect(report).toContain('[不可修正] 缺测项')
  })
})
