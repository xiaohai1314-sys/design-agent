/**
 * 模数吸附参考实现，供 tests/modularSnap.test.ts 对照宿主侧规则。
 * 实际构件在宿主脚本内吸附，不在 TS 端二次取整，也不修改实测图纸尺寸。
 * 宿主构建时将自由填写的尺寸吸附到建筑模数网格。
 *
 * - snapLength：长度按模数取整（默认 100）
 * - snapHeight：标高 / 层高按模数取整（默认 100）
 * - 开间 / 进深类（bay）优先 300 模数档
 * - snapAngle：吸附到 0/45/90/135/180…（默认 45 一档）
 * - snapPointMm：坐标吸附到模数网格
 *
 * 纪律：吸附只许改「智能体现给的数」，组件库自身的默认值不吸附（那是标准值）；
 * 改了哪些值必须逐项进报告（snapParams 的 changes），不许静默改数；
 * 关掉（enabled=false）时所有函数原样返回。取整口径为四舍五入（半数向上），
 * 与宿主侧 components_layout.py / plan_components.rb 的同名函数一致。
 */

export interface SnapConfig {
  enabled?: boolean
  lengthModulus?: number
  heightModulus?: number
  bayModulus?: number
  angleModulus?: number
}

export const DEFAULT_SNAP_MODULUS = { length: 100, height: 100, bay: 300, angle: 45 } as const

export type SnapKind = 'length' | 'height' | 'bay' | 'angle'

export interface SnapRule {
  kind: SnapKind
  /** 覆盖该参数自己的模数（缺省按 kind 取 config / 默认档） */
  modulus?: number
}

export interface SnapChange {
  param: string
  kind: SnapKind | 'point'
  from: number | [number, number, number]
  to: number | [number, number, number]
  modulus: number
}

/** 四舍五入到模数倍数（半数向上，与宿主侧同口径）；模数非正时原样返回 */
function snapHalfUp(value: number, modulus: number): number {
  if (!(modulus > 0)) return value
  const snapped = Math.floor(value / modulus + 0.5) * modulus
  // 消掉浮点尘（如 2900.0000000000005），毫米口径保留 3 位小数足够
  return Math.round(snapped * 1000) / 1000
}

export function snapLength(value: number, modulus: number = DEFAULT_SNAP_MODULUS.length, enabled: boolean = true): number {
  return enabled ? snapHalfUp(value, modulus) : value
}

export function snapHeight(value: number, modulus: number = DEFAULT_SNAP_MODULUS.height, enabled: boolean = true): number {
  return enabled ? snapHalfUp(value, modulus) : value
}

/** 角度吸附到 modulus 的倍数并归一到 [0, 360) */
export function snapAngle(deg: number, modulus: number = DEFAULT_SNAP_MODULUS.angle, enabled: boolean = true): number {
  if (!enabled) return deg
  const snapped = snapHalfUp(deg, modulus)
  return ((snapped % 360) + 360) % 360
}

/** 坐标逐轴吸附到模数网格 */
export function snapPointMm(
  point: [number, number, number],
  modulus: number = DEFAULT_SNAP_MODULUS.length,
  enabled: boolean = true
): [number, number, number] {
  if (!enabled) return [...point] as [number, number, number]
  return point.map((v) => snapHalfUp(v, modulus)) as [number, number, number]
}

/**
 * 各组件默认吸附的参数（与宿主侧 components_layout.SNAP_RULES /
 * plan_components.SNAP_RULES 同一份表）：只吸附总体尺寸类参数；
 * tread / frame / picket / clear 等构造标准值与 max_riser 这类上限值不吸附，
 * step_angle / total_angle 由级数反推、吸附会破坏均分，同样不吸附。
 */
export const COMPONENT_SNAP_RULES: Record<string, Record<string, SnapRule>> = {
  door: { opening_w: { kind: 'length' }, opening_h: { kind: 'height' } },
  window: { width: { kind: 'length' }, height: { kind: 'height' }, sill: { kind: 'height' } },
  stair: { floor_h: { kind: 'height' }, width: { kind: 'length' }, flight_w: { kind: 'length' } },
  railing: { length: { kind: 'bay' } },
  curtain_wall: {
    width: { kind: 'bay' },
    height: { kind: 'height' },
    bay: { kind: 'bay' },
    row_h: { kind: 'height' }
  }
}

function modulusFor(kind: SnapKind, rule: SnapRule, config?: SnapConfig): number {
  if (rule.modulus !== undefined) return rule.modulus
  switch (kind) {
    case 'length':
      return config?.lengthModulus ?? DEFAULT_SNAP_MODULUS.length
    case 'height':
      return config?.heightModulus ?? DEFAULT_SNAP_MODULUS.height
    case 'bay':
      return config?.bayModulus ?? DEFAULT_SNAP_MODULUS.bay
    case 'angle':
      return config?.angleModulus ?? DEFAULT_SNAP_MODULUS.angle
  }
}

/**
 * 对一组参数按规则吸附：只动规则点名且值为有限数的参数，
 * 返回新参数集 + 变更清单（原值 → 吸附值）；没变的、不在规则里的原样保留。
 */
export function snapParams(
  params: Record<string, number | string | boolean>,
  rules: Record<string, SnapRule>,
  config?: SnapConfig
): { params: Record<string, number | string | boolean>; changes: SnapChange[] } {
  const out: Record<string, number | string | boolean> = { ...params }
  const changes: SnapChange[] = []
  if (config?.enabled === false) return { params: out, changes }
  for (const [name, rule] of Object.entries(rules)) {
    const raw = params[name]
    if (typeof raw !== 'number' || !Number.isFinite(raw)) continue
    const modulus = modulusFor(rule.kind, rule, config)
    const snapped = rule.kind === 'angle' ? snapAngle(raw, modulus) : snapHalfUp(raw, modulus)
    if (Math.abs(snapped - raw) > 1e-9) {
      out[name] = snapped
      changes.push({ param: name, kind: rule.kind, from: raw, to: snapped, modulus })
    }
  }
  return { params: out, changes }
}
