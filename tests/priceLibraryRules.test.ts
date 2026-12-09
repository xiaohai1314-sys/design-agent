import { describe, expect, it } from 'vitest'
import {
  BASIS_LABELS,
  normalizeBasis,
  normalizeUnit,
  validatePriceItem,
  validatePriceItems
} from '../src/shared/priceLibraryRules'

/**
 * 单价校验：只防低级错误，不判价。
 * 断言的边界都要宽——误报会让用户关掉提示，那这条功能就白做了。
 */

const item = (patch: Partial<Parameters<typeof validatePriceItem>[0]> = {}) => ({
  name: '木地板',
  unit: '㎡',
  price: 180,
  basis: 'floor_area_dry',
  ...patch
})

const codes = (warnings: ReturnType<typeof validatePriceItem>): string[] => warnings.map((w) => w.code)

describe('normalizeBasis 口径归一', () => {
  it('键与中文名都接受（模板说明页展示的是中文名）', () => {
    expect(normalizeBasis('floor_area_dry')).toBe('floor_area_dry')
    expect(normalizeBasis('干区地面面积')).toBe('floor_area_dry')
    expect(normalizeBasis('按项包干')).toBe('lump_sum')
  })

  it('空白与未知值返回 undefined（由调用方回退推断）', () => {
    expect(normalizeBasis('')).toBeUndefined()
    expect(normalizeBasis(undefined)).toBeUndefined()
    expect(normalizeBasis('地面面积瞎写')).toBeUndefined()
  })
})

describe('normalizeUnit', () => {
  it('常见写法收敛到同一类', () => {
    expect(normalizeUnit('平方米')).toBe('m2')
    expect(normalizeUnit('㎡')).toBe('m2')
    expect(normalizeUnit('m²')).toBe('m2')
    expect(normalizeUnit('樘')).toBe('count')
    expect(normalizeUnit('延米')).toBe('m')
    expect(normalizeUnit('')).toBe('')
  })
})

describe('价格本身', () => {
  it('缺价/负价是错误，0 价只提示', () => {
    expect(codes(validatePriceItem(item({ price: Number.NaN })))).toContain('price-missing')
    expect(codes(validatePriceItem(item({ price: -1 })))).toContain('price-negative')
    const zero = validatePriceItem(item({ price: 0 }))
    expect(zero[0].level).toBe('warn')
  })
})

describe('单位与口径', () => {
  it('口径按 ㎡ 计量但填了「樘」→ 提示不匹配', () => {
    const warnings = validatePriceItem(item({ unit: '樘' }))
    expect(codes(warnings)).toContain('unit-mismatch')
  })

  it('单位写成「平方米」不误报', () => {
    expect(codes(validatePriceItem(item({ unit: '平方米' })))).not.toContain('unit-mismatch')
  })

  it('樘类口径配「个/扇」也不误报', () => {
    const warnings = validatePriceItem(
      item({ name: '平开门', basis: 'door_swing_count', unit: '个', price: 1200 })
    )
    expect(codes(warnings)).not.toContain('unit-mismatch')
  })

  it('未知口径是错误（该行无法套量）', () => {
    expect(codes(validatePriceItem(item({ basis: 'not_a_basis' })))).toContain('basis-unknown')
  })
})

describe('损耗率', () => {
  it('超过 30% 提示（常见是把 5 写成 50）', () => {
    expect(codes(validatePriceItem(item({ waste: 0.5 })))).toContain('waste-too-high')
  })

  it('5% 不提示', () => {
    expect(codes(validatePriceItem(item({ waste: 0.05 })))).not.toContain('waste-too-high')
  })
})

describe('同口径离群', () => {
  const peers = [
    item({ name: 'a', price: 150 }),
    item({ name: 'b', price: 170 }),
    item({ name: 'c', price: 190 })
  ]

  it('高于中位数 6 倍才提示（区间刻意放很宽）', () => {
    expect(codes(validatePriceItem(item({ price: 5000 }), peers))).toContain('price-outlier')
    expect(codes(validatePriceItem(item({ price: 400 }), peers))).not.toContain('price-outlier')
  })

  it('样本不足 3 条时不做离群判断', () => {
    expect(codes(validatePriceItem(item({ price: 99999 }), [peers[0]]))).not.toContain('price-outlier')
  })

  it('不同口径之间不比较', () => {
    const mixed = [item({ name: 'x', basis: 'wall_area_dry', price: 30 })]
    expect(codes(validatePriceItem(item({ price: 9999 }), mixed))).not.toContain('price-outlier')
  })
})

describe('validatePriceItems 汇总', () => {
  it('只回有警告的行，并带原始下标', () => {
    const rows = validatePriceItems([
      item({ name: 'ok' }),
      item({ name: 'bad', price: -1 }),
      item({ name: 'warn', unit: '樘' })
    ])
    expect(rows.map((r) => r.index)).toEqual([1, 2])
  })

  it('全部合规时返回空数组', () => {
    expect(validatePriceItems([item()])).toEqual([])
  })
})

describe('口径标签与 Python 侧一致', () => {
  it('关键口径都有中文名与单位', () => {
    for (const key of ['floor_area_dry', 'wall_area_dry', 'door_swing_count', 'lump_sum']) {
      expect(BASIS_LABELS[key]?.label).toBeTruthy()
      expect(BASIS_LABELS[key]?.unit).toBeTruthy()
    }
  })
})
