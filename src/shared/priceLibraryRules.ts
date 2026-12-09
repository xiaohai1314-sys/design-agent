/**
 * 单价条目的口径与异常校验（纯函数，主进程与渲染层共用）。
 *
 * 定位：**只防低级错误，不判价**。
 * 区间刻意放得很宽（宁可漏报不要误报），因为价格本身随地区/品牌/工艺大幅波动，
 * 产品不该替用户定价，只该拦住「单位填错、口径对不上、漏填损耗」这类会静默算错的情况。
 */

export type PriceWarningLevel = 'error' | 'warn'

export interface PriceWarning {
  level: PriceWarningLevel
  code:
    | 'price-missing'
    | 'price-negative'
    | 'unit-mismatch'
    | 'waste-too-high'
    | 'basis-unknown'
    | 'price-outlier'
  message: string
}

export interface PriceItemLike {
  name: string
  unit?: string
  price: number
  waste?: number
  basis?: string
}

/** 工程量口径 → 期望计量单位（与 plan_quantity.py 的 BASIS_LABELS 一致） */
export const BASIS_UNITS: Record<string, string> = {
  floor_area_dry: 'm2',
  floor_area_wet: 'm2',
  floor_area_all: 'm2',
  wall_area_dry: 'm2',
  wall_area_wet: 'm2',
  ceiling_area_dry: 'm2',
  ceiling_area_wet: 'm2',
  waterproof_area: 'm2',
  window_area: 'm2',
  skirting_length: 'm',
  door_swing_count: 'count',
  door_sliding_count: 'count',
  window_count: 'count',
  wall_volume: 'm3',
  room_count: 'room',
  lump_sum: 'item'
}

/** 口径的中文名与展示单位（设置页下拉与提示共用，避免与 Python 侧文案漂移） */
export const BASIS_LABELS: Record<string, { label: string; unit: string }> = {
  floor_area_dry: { label: '干区地面面积', unit: '㎡' },
  floor_area_wet: { label: '湿区地面面积', unit: '㎡' },
  floor_area_all: { label: '全部地面面积', unit: '㎡' },
  wall_area_dry: { label: '干区墙面面积', unit: '㎡' },
  wall_area_wet: { label: '湿区墙面面积', unit: '㎡' },
  ceiling_area_dry: { label: '干区顶棚面积', unit: '㎡' },
  ceiling_area_wet: { label: '湿区顶棚面积', unit: '㎡' },
  skirting_length: { label: '踢脚线长度', unit: 'm' },
  waterproof_area: { label: '防水面积', unit: '㎡' },
  door_swing_count: { label: '平开门', unit: '樘' },
  door_sliding_count: { label: '推拉门', unit: '樘' },
  window_area: { label: '窗洞面积', unit: '㎡' },
  window_count: { label: '窗', unit: '樘' },
  wall_volume: { label: '墙体体积', unit: 'm³' },
  room_count: { label: '房间数', unit: '间' },
  lump_sum: { label: '按项包干', unit: '项' }
}

const UNIT_ALIASES: Record<string, string[]> = {
  m2: ['m2', '㎡', '平方米', '平米', 'm²', '平方'],
  m: ['m', '米', '延米', 'm延米'],
  m3: ['m3', 'm³', '立方米', '方'],
  count: ['樘', '个', '扇', '套', '只'],
  room: ['间', '间数'],
  item: ['项', '宗', '次']
}

/**
 * 把用户填写/导入的口径归一成已知键：既接受键（floor_area_dry），也接受
 * 中文名（干区地面面积——设置页下拉与模板说明页展示的就是它）。
 * 未知值返回 undefined，由调用方回退到按名称推断，避免整行因口径笔误被报价丢弃。
 */
export function normalizeBasis(raw?: string): string | undefined {
  const text = (raw ?? '').trim()
  if (!text) return undefined
  if (text in BASIS_UNITS) return text
  for (const [key, meta] of Object.entries(BASIS_LABELS)) {
    if (meta.label === text) return key
  }
  return undefined
}

/** 单位归一：把「平方米/㎡/m²」等写法收敛成同一类，避免大小写与全角造成误报 */
export function normalizeUnit(unit?: string): string {
  const raw = (unit ?? '').trim().toLowerCase().replace(/\s+/g, '')
  if (!raw) return ''
  for (const [canonical, aliases] of Object.entries(UNIT_ALIASES)) {
    if (aliases.some((a) => a.toLowerCase() === raw)) return canonical
  }
  return raw
}

const median = (values: number[]): number => {
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid]
}

/**
 * 校验单条单价。all 用于同口径的价格分布比较（同口径样本 <3 条时不做离群判断）。
 * 返回的 message 直接可展示，不含「建议价」——产品不给价。
 */
export function validatePriceItem(item: PriceItemLike, all: readonly PriceItemLike[] = []): PriceWarning[] {
  const warnings: PriceWarning[] = []
  if (!Number.isFinite(item.price)) {
    warnings.push({ level: 'error', code: 'price-missing', message: '单价未填或不是数字' })
  } else if (item.price < 0) {
    warnings.push({ level: 'error', code: 'price-negative', message: '单价不能为负数' })
  } else if (item.price === 0) {
    warnings.push({ level: 'warn', code: 'price-missing', message: '单价为 0，确认是否为赠送项' })
  }

  const basis = item.basis ?? ''
  if (basis && !(basis in BASIS_UNITS)) {
    warnings.push({
      level: 'error',
      code: 'basis-unknown',
      message: `工程量口径「${basis}」不存在，该行无法套量`
    })
  }

  const expected = BASIS_UNITS[basis]
  const actual = normalizeUnit(item.unit)
  if (expected && actual && expected !== actual) {
    warnings.push({
      level: 'warn',
      code: 'unit-mismatch',
      message: `单位「${item.unit}」与口径「${basis}」不匹配（该口径按 ${expected} 计量），确认是否填错`
    })
  }

  if (item.waste !== undefined && Number.isFinite(item.waste) && item.waste > 0.3) {
    warnings.push({
      level: 'warn',
      code: 'waste-too-high',
      message: `损耗率 ${(item.waste * 100).toFixed(0)}% 明显偏高，确认是否填成百分比数值`
    })
  }

  // 同口径离群：只在样本足够时提示，倍数放到 6 倍（远宽于正常波动）
  if (basis && Number.isFinite(item.price) && item.price > 0) {
    const peers = all
      .filter((x) => x.basis === basis && Number.isFinite(x.price) && x.price > 0)
      .map((x) => x.price)
    if (peers.length >= 3) {
      const mid = median(peers)
      if (mid > 0 && (item.price > mid * 6 || item.price < mid / 6)) {
        warnings.push({
          level: 'warn',
          code: 'price-outlier',
          message: `与本库同口径（${basis}）中位数 ${mid} 相差 6 倍以上，确认单位是否为 ${expected || '该口径单位'}`
        })
      }
    }
  }

  return warnings
}

/** 汇总：返回每条的下标 → 警告，便于表格渲染时定位 */
export function validatePriceItems(
  items: readonly PriceItemLike[]
): Array<{ index: number; warnings: PriceWarning[] }> {
  return items
    .map((item, index) => ({ index, warnings: validatePriceItem(item, items) }))
    .filter((row) => row.warnings.length > 0)
}
