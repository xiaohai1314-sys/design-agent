import { describe, expect, it } from 'vitest'
import {
  COMPONENT_SNAP_RULES,
  snapAngle,
  snapHeight,
  snapLength,
  snapParams,
  snapPointMm
} from '../src/runtime/tools/modularSnap'

describe('modularSnap · 基本吸附', () => {
  it('长度默认 100 模数四舍五入（半数向上）', () => {
    expect(snapLength(2997)).toBe(3000)
    expect(snapLength(2949)).toBe(2900)
    expect(snapLength(2950)).toBe(3000)
    expect(snapLength(3000)).toBe(3000)
  })

  it('标高/层高默认 100 模数', () => {
    expect(snapHeight(3650)).toBe(3700)
    expect(snapHeight(3600)).toBe(3600)
  })

  it('自定义模数：开间 300 档', () => {
    expect(snapLength(8350, 300)).toBe(8400)
    expect(snapLength(8200, 300)).toBe(8100)
  })

  it('关掉时原样返回', () => {
    expect(snapLength(2997, 100, false)).toBe(2997)
    expect(snapHeight(3650, 100, false)).toBe(3650)
    expect(snapAngle(100, 45, false)).toBe(100)
    expect(snapPointMm([1, 2, 3], 100, false)).toEqual([1, 2, 3])
  })

  it('角度吸附到 45 的倍数并归一到 [0, 360)', () => {
    expect(snapAngle(100)).toBe(90)
    expect(snapAngle(170)).toBe(180)
    expect(snapAngle(359)).toBe(0)
    expect(snapAngle(-10)).toBe(0)
    expect(snapAngle(45)).toBe(45)
  })

  it('坐标逐轴吸附', () => {
    expect(snapPointMm([2997, 105, -40])).toEqual([3000, 100, 0])
  })
})

describe('modularSnap · snapParams', () => {
  it('只吸附规则点名的数值参数，变更逐项进清单', () => {
    const { params, changes } = snapParams(
      { floor_h: 3650, tread: 263, kind: 'double', with_handrail: true },
      COMPONENT_SNAP_RULES.stair
    )
    expect(params.floor_h).toBe(3700)
    expect(params.tread).toBe(263) // 构造标准值不在规则里，不吸附
    expect(params.kind).toBe('double')
    expect(params.with_handrail).toBe(true)
    expect(changes).toEqual([
      { param: 'floor_h', kind: 'height', from: 3650, to: 3700, modulus: 100 }
    ])
  })

  it('栏杆长度走 300 模数档（bay）', () => {
    const { params, changes } = snapParams({ length: 4250 }, COMPONENT_SNAP_RULES.railing)
    expect(params.length).toBe(4200)
    expect(changes[0].modulus).toBe(300)
  })

  it('已在模数上的值不产生变更记录', () => {
    const { params, changes } = snapParams({ floor_h: 3600 }, COMPONENT_SNAP_RULES.stair)
    expect(params.floor_h).toBe(3600)
    expect(changes).toEqual([])
  })

  it('config 关掉时全部原样、变更为空', () => {
    const { params, changes } = snapParams(
      { floor_h: 3650 },
      COMPONENT_SNAP_RULES.stair,
      { enabled: false }
    )
    expect(params.floor_h).toBe(3650)
    expect(changes).toEqual([])
  })

  it('config 可覆盖模数档', () => {
    const { params } = snapParams(
      { floor_h: 3650 },
      COMPONENT_SNAP_RULES.stair,
      { heightModulus: 300 }
    )
    expect(params.floor_h).toBe(3600)
  })

  it('规则自带 modulus 优先于 config', () => {
    const { params } = snapParams(
      { opening_w: 940 },
      { opening_w: { kind: 'length', modulus: 50 } },
      { lengthModulus: 300 }
    )
    expect(params.opening_w).toBe(950)
  })
})
