import { describe, expect, it } from 'vitest'
import { inferBasis } from '../src/main/priceLibrary'

/**
 * 单价条目 → 工程量口径（plan_quantity.py 的键）。
 * 口径识别错了，算量结果会直接错，所以顺序与边界都要锁住。
 */

describe('inferBasis 新增口径', () => {
  it('窗洞面积/窗面积 → window_area', () => {
    expect(inferBasis('窗洞面积')).toBe('window_area')
    expect(inferBasis('断桥铝窗面积（三玻）')).toBe('window_area')
  })

  it('窗樘/窗户类 → window_count（不被窗面积抢走）', () => {
    expect(inferBasis('铝合金窗')).toBe('window_count')
    expect(inferBasis('窗户安装')).toBe('window_count')
    expect(inferBasis('断桥窗（60系）')).toBe('window_count')
  })

  it('墙体体积/砌体体积 → wall_volume', () => {
    expect(inferBasis('墙体体积')).toBe('wall_volume')
    expect(inferBasis('砌体体积（加气块）')).toBe('wall_volume')
  })

  it('房间数/间数 → room_count', () => {
    expect(inferBasis('房间数')).toBe('room_count')
    expect(inferBasis('间数调整')).toBe('room_count')
  })
})

describe('inferBasis 既有口径不回归', () => {
  const cases: Array<[string, string]> = [
    ['卫生间防水', 'waterproof_area'],
    ['踢脚线', 'skirting_length'],
    ['推拉门', 'door_sliding_count'],
    ['平开门', 'door_swing_count'],
    ['入户门', 'door_swing_count'],
    ['卫生间吊顶', 'ceiling_area_wet'],
    ['客厅吊顶', 'ceiling_area_dry'],
    ['墙砖', 'wall_area_wet'],
    ['乳胶漆', 'wall_area_dry'],
    ['地面找平', 'floor_area_all'],
    ['地砖', 'floor_area_wet'],
    ['木地板', 'floor_area_dry']
  ]
  it.each(cases)('%s → %s', (name, basis) => {
    expect(inferBasis(name)).toBe(basis)
  })

  it('类目也参与识别（category 与 name 拼接）', () => {
    expect(inferBasis('人工费', '防水')).toBe('waterproof_area')
  })

  it('识别不出时落 lump_sum，不瞎猜', () => {
    expect(inferBasis('设计费')).toBe('lump_sum')
    expect(inferBasis('')).toBe('lump_sum')
  })
})

describe('易混条目优先级', () => {
  it('「窗面积」不被「窗」规则抢走', () => {
    expect(inferBasis('窗面积')).toBe('window_area')
  })

  it('「墙砖」仍是湿区墙面（不被墙体积规则误伤）', () => {
    expect(inferBasis('厨卫墙砖')).toBe('wall_area_wet')
  })

  it('「墙面乳胶漆」仍是干区墙面', () => {
    expect(inferBasis('墙面乳胶漆')).toBe('wall_area_dry')
  })
})
