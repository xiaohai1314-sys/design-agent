/**
 * 尺寸数据文件（数据源唯一，精度三缺口第 1 项）：建模任务的尺寸只许有一个源头。
 *
 * 开工先落一份 dimension_source.json（schema 见 DIMENSION_SOURCE_SCHEMA）：
 * 基准（原点 / 标高基准）、楼层表、关键尺寸表、组件参数区都在这一份文件里。
 * 组件构建的参数与尺寸断言的期望只从它读；要改尺寸先改文件再重建，
 * 不许边聊边改数。文件随任务产物落盘，续跑时先读它。
 *
 * 关键尺寸表的 id 与 dimension_assert 的 expectation id 同名同义：期望值、
 * 容差、来源标注（provenance：given 任务/图纸给定 / measured 实测 /
 * estimated 估算）都在条目里；measure 是宿主实测规格（原样透传给
 * dimension_assert.py / .rb 的 source 字段，kind 口径按宿主写）。
 *
 * 本文件只有纯函数：解析+校验、生成断言期望、取组件参数、回写参数。
 * 宿主侧同名加载器：blender/scripts/dimension_source.py、
 * sketchup/scripts/dimension_source.rb，口径以本文件为准。
 */
import type { DimensionExpectation } from './modelingAcceptance'

export const DIMENSION_SOURCE_SCHEMA = 'design-agent/dimension-source@1'

/** 来源标注：given 任务/图纸给定（硬依据）/ measured 实测 / estimated 估算（交付时要标明） */
export type DimensionProvenance = 'given' | 'measured' | 'estimated'

export interface DimensionDatum {
  /** 原点（毫米，[x, y, z]），组件 ORIGIN 与坐标吸附都以此为基准 */
  origin: [number, number, number]
  /** 标高基准（毫米）：楼层 elevationMm 相对它起算，通常 0 = ±0.000 */
  elevationBaseMm: number
  note?: string
}

export interface StoreySpec {
  name: string
  heightMm: number
  /** 本层楼面标高（毫米，相对 datum.elevationBaseMm） */
  elevationMm: number
}

export interface DimensionEntry {
  /** 与 dimension_assert 的 expectation id 同名同义，文件内唯一 */
  id: string
  label: string
  expectedMm: number
  toleranceMm?: number
  provenance: DimensionProvenance
  /** 宿主实测规格（透传给断言脚本的 source）：{kind, object/name, axis, ...} */
  measure?: Record<string, unknown>
}

export interface ComponentSpec {
  /** 条目名（如「主楼梯」「南立面幕墙」），文件内唯一，构建与修正都按它定位 */
  name: string
  /** 组件 kind：door / window / stair / railing / curtain_wall */
  component: string
  params: Record<string, number | string | boolean>
  origin?: [number, number, number]
}

export interface DimensionSource {
  schema: typeof DIMENSION_SOURCE_SCHEMA
  project?: string
  /** 单位只许毫米；写了别的单位解析直接报错，不做静默换算 */
  unit: 'mm'
  datum: DimensionDatum
  storeys: StoreySpec[]
  dimensions: DimensionEntry[]
  components: ComponentSpec[]
}

const PROVENANCES: readonly string[] = ['given', 'measured', 'estimated']

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

function isFiniteNumber(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v)
}

function asVec3(v: unknown): [number, number, number] | null {
  if (!Array.isArray(v) || v.length !== 3) return null
  return v.every(isFiniteNumber) ? [v[0], v[1], v[2]] : null
}

/**
 * 解析+校验尺寸数据文件。问题一次收集全再抛（Error 消息以「；」连接），
 * 不许带病使用：schema 不对、单位非毫米、缺必填字段、id/名称重复都报错。
 */
export function parseDimensionSource(input: unknown): DimensionSource {
  const errors: string[] = []
  if (!isRecord(input)) {
    throw new Error('尺寸数据文件必须是 JSON 对象')
  }
  if (input.schema !== DIMENSION_SOURCE_SCHEMA) {
    errors.push(`schema 必须是 ${DIMENSION_SOURCE_SCHEMA}，实际 ${JSON.stringify(input.schema)}`)
  }
  if (input.unit !== undefined && input.unit !== 'mm') {
    errors.push(`单位必须为 mm，实际 ${JSON.stringify(input.unit)}（不做静默换算，先把数值换成毫米再落文件）`)
  }

  // ---- 基准 ----
  let datum: DimensionDatum = { origin: [0, 0, 0], elevationBaseMm: 0 }
  if (input.datum !== undefined) {
    if (!isRecord(input.datum)) {
      errors.push('datum 必须是对象')
    } else {
      const origin = input.datum.origin === undefined
        ? ([0, 0, 0] as [number, number, number])
        : asVec3(input.datum.origin)
      if (origin === null) errors.push('datum.origin 必须是 [x, y, z] 三个有限数（毫米）')
      const base = input.datum.elevationBaseMm === undefined ? 0 : input.datum.elevationBaseMm
      if (!isFiniteNumber(base)) errors.push('datum.elevationBaseMm 必须是有限数（毫米）')
      datum = {
        origin: origin ?? [0, 0, 0],
        elevationBaseMm: isFiniteNumber(base) ? base : 0,
        ...(typeof input.datum.note === 'string' ? { note: input.datum.note } : {})
      }
    }
  }

  // ---- 楼层表 ----
  const storeys: StoreySpec[] = []
  if (input.storeys !== undefined) {
    if (!Array.isArray(input.storeys)) {
      errors.push('storeys 必须是数组')
    } else {
      const seen = new Set<string>()
      input.storeys.forEach((raw, i) => {
        const at = `storeys[${i}]`
        if (!isRecord(raw)) {
          errors.push(`${at} 必须是对象`)
          return
        }
        const name = raw.name
        if (typeof name !== 'string' || name.trim() === '') {
          errors.push(`${at}.name 缺失或为空`)
          return
        }
        if (seen.has(name)) errors.push(`楼层名重复：${name}`)
        seen.add(name)
        if (!isFiniteNumber(raw.heightMm) || raw.heightMm <= 0) {
          errors.push(`${at}（${name}）.heightMm 必须是正数（毫米）`)
        }
        if (!isFiniteNumber(raw.elevationMm)) {
          errors.push(`${at}（${name}）.elevationMm 必须是有限数（毫米）`)
        }
        storeys.push({
          name,
          heightMm: isFiniteNumber(raw.heightMm) ? raw.heightMm : 0,
          elevationMm: isFiniteNumber(raw.elevationMm) ? raw.elevationMm : 0
        })
      })
    }
  }

  // ---- 关键尺寸表 ----
  const dimensions: DimensionEntry[] = []
  if (input.dimensions !== undefined) {
    if (!Array.isArray(input.dimensions)) {
      errors.push('dimensions 必须是数组')
    } else {
      const seen = new Set<string>()
      input.dimensions.forEach((raw, i) => {
        const at = `dimensions[${i}]`
        if (!isRecord(raw)) {
          errors.push(`${at} 必须是对象`)
          return
        }
        const id = raw.id
        if (typeof id !== 'string' || id.trim() === '') {
          errors.push(`${at}.id 缺失或为空`)
          return
        }
        if (seen.has(id)) errors.push(`尺寸 id 重复：${id}`)
        seen.add(id)
        if (!isFiniteNumber(raw.expectedMm)) {
          errors.push(`${at}（${id}）.expectedMm 必须是有限数（毫米）`)
        }
        if (raw.toleranceMm !== undefined && (!isFiniteNumber(raw.toleranceMm) || raw.toleranceMm <= 0)) {
          errors.push(`${at}（${id}）.toleranceMm 必须是正数（毫米）`)
        }
        let provenance: DimensionProvenance = 'given'
        if (raw.provenance !== undefined) {
          if (typeof raw.provenance === 'string' && PROVENANCES.includes(raw.provenance)) {
            provenance = raw.provenance as DimensionProvenance
          } else {
            errors.push(`${at}（${id}）.provenance 必须是 given / measured / estimated 之一`)
          }
        }
        if (raw.measure !== undefined && !isRecord(raw.measure)) {
          errors.push(`${at}（${id}）.measure 必须是对象（宿主实测规格）`)
        }
        dimensions.push({
          id,
          label: typeof raw.label === 'string' && raw.label !== '' ? raw.label : id,
          expectedMm: isFiniteNumber(raw.expectedMm) ? raw.expectedMm : 0,
          ...(isFiniteNumber(raw.toleranceMm) ? { toleranceMm: raw.toleranceMm } : {}),
          provenance,
          ...(isRecord(raw.measure) ? { measure: raw.measure } : {})
        })
      })
    }
  }

  // ---- 组件参数区 ----
  const components: ComponentSpec[] = []
  if (input.components !== undefined) {
    if (!Array.isArray(input.components)) {
      errors.push('components 必须是数组')
    } else {
      const seen = new Set<string>()
      input.components.forEach((raw, i) => {
        const at = `components[${i}]`
        if (!isRecord(raw)) {
          errors.push(`${at} 必须是对象`)
          return
        }
        const name = raw.name
        if (typeof name !== 'string' || name.trim() === '') {
          errors.push(`${at}.name 缺失或为空`)
          return
        }
        if (seen.has(name)) errors.push(`组件条目名重复：${name}`)
        seen.add(name)
        if (typeof raw.component !== 'string' || raw.component.trim() === '') {
          errors.push(`${at}（${name}）.component 缺失或为空（door / window / stair / railing / curtain_wall）`)
        }
        if (!isRecord(raw.params)) {
          errors.push(`${at}（${name}）.params 必须是对象`)
        }
        const origin = raw.origin === undefined ? undefined : asVec3(raw.origin)
        if (raw.origin !== undefined && origin === null) {
          errors.push(`${at}（${name}）.origin 必须是 [x, y, z] 三个有限数（毫米）`)
        }
        components.push({
          name,
          component: typeof raw.component === 'string' ? raw.component : '',
          params: isRecord(raw.params) ? (raw.params as ComponentSpec['params']) : {},
          ...(origin ? { origin } : {})
        })
      })
    }
  }

  if (errors.length > 0) {
    throw new Error(`尺寸数据文件校验失败：${errors.join('；')}`)
  }
  return {
    schema: DIMENSION_SOURCE_SCHEMA,
    ...(typeof input.project === 'string' ? { project: input.project } : {}),
    unit: 'mm',
    datum,
    storeys,
    dimensions,
    components
  }
}

/** 按层名取楼层（找不到报错，不许静默用别层代替） */
export function storeyByName(src: DimensionSource, name: string): StoreySpec {
  const found = src.storeys.find((s) => s.name === name)
  if (!found) throw new Error(`尺寸数据文件里没有楼层「${name}」（现有：${src.storeys.map((s) => s.name).join('、') || '无'}）`)
  return found
}

/** 由数据文件生成断言期望列表（运行时口径，喂 modelingAcceptance.checkDimensions） */
export function expectationsFromSource(src: DimensionSource): DimensionExpectation[] {
  return src.dimensions.map((d) => ({
    id: d.id,
    label: d.label,
    expectedMm: d.expectedMm,
    ...(d.toleranceMm !== undefined ? { toleranceMm: d.toleranceMm } : {})
  }))
}

/**
 * 宿主侧断言期望（snake_case，喂 dimension_assert.py / .rb 的 EXPECTATIONS）：
 * measure 规格原样透传为 source；条目声明了 measure.host 且与目标宿主不符时
 * 不带 source（该宿主会报 missing，不伪造实测口径）。
 */
export function hostExpectationsFromSource(
  src: DimensionSource,
  host: 'blender' | 'sketchup'
): Array<Record<string, unknown>> {
  return src.dimensions.map((d) => {
    const exp: Record<string, unknown> = {
      id: d.id,
      label: d.label,
      expected_mm: d.expectedMm
    }
    if (d.toleranceMm !== undefined) exp.tolerance_mm = d.toleranceMm
    if (d.measure) {
      const measureHost = d.measure.host
      if (measureHost === undefined || measureHost === host) {
        const { host: _host, ...spec } = d.measure
        exp.source = spec
      }
    }
    return exp
  })
}

/** 按条目名取组件参数（构建入口用；找不到报错，不许退回现编参数） */
export function componentParamsFromSource(
  src: DimensionSource,
  name: string
): { component: string; params: Record<string, number | string | boolean>; origin?: [number, number, number] } {
  const found = src.components.find((c) => c.name === name)
  if (!found) {
    throw new Error(
      `尺寸数据文件里没有组件条目「${name}」（现有：${src.components.map((c) => c.name).join('、') || '无'}）`
    )
  }
  return {
    component: found.component,
    params: { ...found.params },
    ...(found.origin ? { origin: [...found.origin] as [number, number, number] } : {})
  }
}

/**
 * 回写组件参数（断言自动修正用）：返回新对象，不改原对象。
 * 修正只许走这里写回数据文件再重建，保持数据源唯一。
 */
export function withComponentParams(
  src: DimensionSource,
  name: string,
  params: Record<string, number | string | boolean>
): DimensionSource {
  if (!src.components.some((c) => c.name === name)) {
    throw new Error(`尺寸数据文件里没有组件条目「${name}」，无处回写`)
  }
  return {
    ...src,
    components: src.components.map((c) => (c.name === name ? { ...c, params: { ...params } } : c))
  }
}
