import { describe, expect, it } from 'vitest'
import {
  componentParamsFromSource,
  expectationsFromSource,
  hostExpectationsFromSource,
  parseDimensionSource,
  storeyByName,
  withComponentParams
} from '../src/runtime/tools/dimensionSource'

const validFile = {
  schema: 'design-agent/dimension-source@1',
  project: '示例项目',
  unit: 'mm',
  datum: { origin: [0, 0, 0], elevationBaseMm: 0 },
  storeys: [
    { name: 'L1', heightMm: 3600, elevationMm: 0 },
    { name: 'L2', heightMm: 3300, elevationMm: 3600 }
  ],
  dimensions: [
    {
      id: 'storey_h',
      label: '层高',
      expectedMm: 3600,
      toleranceMm: 10,
      provenance: 'given',
      measure: { kind: 'object_dim', object: '墙体_南侧_01', axis: 'z' }
    },
    { id: 'bay_x', label: '开间', expectedMm: 8400, provenance: 'estimated' }
  ],
  components: [
    { name: '主楼梯', component: 'stair', params: { floor_h: 3600, kind: 'double' }, origin: [100, 200, 0] }
  ]
}

describe('dimensionSource · 解析与校验', () => {
  it('合法文件解析出基准/楼层/尺寸/组件，provenance 缺省 given', () => {
    const src = parseDimensionSource(validFile)
    expect(src.unit).toBe('mm')
    expect(src.datum.origin).toEqual([0, 0, 0])
    expect(src.storeys).toHaveLength(2)
    expect(src.dimensions[0].provenance).toBe('given')
    expect(src.dimensions[1].provenance).toBe('estimated')
    expect(src.components[0].params.floor_h).toBe(3600)
  })

  it('空文件（只有 schema）合法，各区缺省为空', () => {
    const src = parseDimensionSource({ schema: 'design-agent/dimension-source@1' })
    expect(src.storeys).toEqual([])
    expect(src.dimensions).toEqual([])
    expect(src.components).toEqual([])
    expect(src.datum.elevationBaseMm).toBe(0)
  })

  it('schema 不对报错', () => {
    expect(() => parseDimensionSource({ schema: 'other@1' })).toThrow('schema 必须是')
  })

  it('单位非毫米报错，不静默换算', () => {
    expect(() => parseDimensionSource({ ...validFile, unit: 'm' })).toThrow('单位必须为 mm')
  })

  it('尺寸 id 重复报错并点名', () => {
    const bad = {
      ...validFile,
      dimensions: [...validFile.dimensions, { id: 'storey_h', expectedMm: 3000 }]
    }
    expect(() => parseDimensionSource(bad)).toThrow('尺寸 id 重复：storey_h')
  })

  it('楼层名 / 组件名重复同样报错', () => {
    const badStorey = {
      ...validFile,
      storeys: [...validFile.storeys, { name: 'L1', heightMm: 3000, elevationMm: 6900 }]
    }
    expect(() => parseDimensionSource(badStorey)).toThrow('楼层名重复：L1')
    const badComp = {
      ...validFile,
      components: [...validFile.components, { name: '主楼梯', component: 'door', params: {} }]
    }
    expect(() => parseDimensionSource(badComp)).toThrow('组件条目名重复：主楼梯')
  })

  it('缺 expectedMm / 层高非正 / provenance 非法都报错，且一次报全', () => {
    const bad = {
      schema: 'design-agent/dimension-source@1',
      storeys: [{ name: 'L1', heightMm: -5, elevationMm: 0 }],
      dimensions: [{ id: 'x', provenance: 'guess' }]
    }
    let message = ''
    try {
      parseDimensionSource(bad)
    } catch (e) {
      message = (e as Error).message
    }
    expect(message).toContain('heightMm 必须是正数')
    expect(message).toContain('expectedMm 必须是有限数')
    expect(message).toContain('provenance 必须是')
  })
})

describe('dimensionSource · 取数', () => {
  const src = parseDimensionSource(validFile)

  it('storeyByName 命中与未命中', () => {
    expect(storeyByName(src, 'L2').elevationMm).toBe(3600)
    expect(() => storeyByName(src, 'L9')).toThrow('没有楼层')
  })

  it('生成运行时断言期望（带容差透传）', () => {
    const exps = expectationsFromSource(src)
    expect(exps[0]).toEqual({ id: 'storey_h', label: '层高', expectedMm: 3600, toleranceMm: 10 })
    expect(exps[1]).toEqual({ id: 'bay_x', label: '开间', expectedMm: 8400 })
  })

  it('生成宿主断言期望：snake_case + measure 透传为 source', () => {
    const exps = hostExpectationsFromSource(src, 'blender')
    expect(exps[0]).toEqual({
      id: 'storey_h',
      label: '层高',
      expected_mm: 3600,
      tolerance_mm: 10,
      source: { kind: 'object_dim', object: '墙体_南侧_01', axis: 'z' }
    })
    expect(exps[1]).not.toHaveProperty('source')
  })

  it('measure.host 与目标宿主不符时不带 source（该宿主报 missing，不伪造）', () => {
    const withHost = parseDimensionSource({
      ...validFile,
      dimensions: [
        { id: 'h', expectedMm: 100, measure: { kind: 'group_dim', name: '组1', host: 'sketchup' } }
      ]
    })
    expect(hostExpectationsFromSource(withHost, 'blender')[0]).not.toHaveProperty('source')
    expect(hostExpectationsFromSource(withHost, 'sketchup')[0]).toHaveProperty('source')
  })

  it('按条目名取组件参数（返回副本，改它不污染源）', () => {
    const got = componentParamsFromSource(src, '主楼梯')
    expect(got.component).toBe('stair')
    expect(got.origin).toEqual([100, 200, 0])
    got.params.floor_h = 1
    expect(src.components[0].params.floor_h).toBe(3600)
    expect(() => componentParamsFromSource(src, '不存在')).toThrow('没有组件条目')
  })

  it('withComponentParams 回写出新对象，原对象不动', () => {
    const next = withComponentParams(src, '主楼梯', { floor_h: 3550, kind: 'double' })
    expect(next.components[0].params.floor_h).toBe(3550)
    expect(src.components[0].params.floor_h).toBe(3600)
    expect(next).not.toBe(src)
    expect(() => withComponentParams(src, '不存在', {})).toThrow('无处回写')
  })
})
