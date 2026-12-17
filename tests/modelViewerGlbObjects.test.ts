import { describe, expect, it } from 'vitest'
import {
  buildGlbObjectIndex,
  findEvidenceForGlbObject,
  resolveGlbObject,
  resolveGlbSelection,
  type GlbDesignAgentObject
} from '../src/renderer/src/components/glbObjectIndex'

describe('GLB 构件元数据索引', () => {
  const objects: GlbDesignAgentObject[] = [
    {
      kind: 'wall',
      id: 'W1',
      level: 1,
      ranges: { DA_Wall: [0, 12] }
    },
    {
      kind: 'opening',
      id: 'C1',
      level: 1,
      component_id: '1/C1',
      opening_type: 'window',
      wall: 'W1',
      width: 1500,
      height: 1500,
      sill: 900,
      ranges: { DA_Frame: [12, 20], DA_Glass: [3, 7] }
    },
    {
      kind: 'opening',
      id: 'D1',
      level: 2,
      component_id: '2/D1',
      opening_type: 'door',
      wall: 'W2',
      ranges: { DA_Frame: [20, 26], DA_Door: [0, 4] }
    }
  ]

  it('按材质与三角面序号映射回构件记录', () => {
    const index = buildGlbObjectIndex(objects)
    expect(resolveGlbObject(index, 'DA_Wall', 5)?.id).toBe('W1')
    expect(resolveGlbObject(index, 'DA_Frame', 14)?.id).toBe('C1')
    expect(resolveGlbObject(index, 'DA_Glass', 4)?.id).toBe('C1')
    expect(resolveGlbObject(index, 'DA_Frame', 22)?.id).toBe('D1')
    expect(resolveGlbObject(index, 'DA_Door', 2)?.id).toBe('D1')
  })

  it('落在范围外、未知材质或非法输入时返回 null', () => {
    const index = buildGlbObjectIndex(objects)
    expect(resolveGlbObject(index, 'DA_Frame', 26)).toBeNull()
    expect(resolveGlbObject(index, 'DA_Glass', 2)).toBeNull()
    expect(resolveGlbObject(index, 'DA_Roof', 1)).toBeNull()
    expect(resolveGlbObject(index, '', 1)).toBeNull()
    expect(resolveGlbObject(index, 'DA_Wall', -1)).toBeNull()
    expect(buildGlbObjectIndex(null).size).toBe(0)
  })

  it('忽略损坏的范围记录，保留其他有效构件', () => {
    const index = buildGlbObjectIndex([
      { kind: 'opening', id: 'bad', level: 1, ranges: { DA_Frame: [5, 5], DA_Glass: ['x', 2] } },
      { kind: 'opening', id: 'ok', level: 1, ranges: { DA_Frame: [0, 3] } }
    ])
    expect(resolveGlbObject(index, 'DA_Frame', 1)?.id).toBe('ok')
    expect(index.has('DA_Glass')).toBe(false)
  })

  it('机电构件记录携带碰撞清单，可按材质与三角面拾取', () => {
    const index = buildGlbObjectIndex([
      {
        kind: 'mep',
        id: 'B-101',
        level: '1F',
        mep_kind: 'beam',
        discipline: 'structure',
        clash_count: 1,
        clashes: [
          {
            id: 'beam/duct|1F|B-101|D-201',
            pair: 'beam/duct',
            level: '1F',
            overlap_m3: 0.12,
            diff_status: 'new',
            other: { id: 'D-201', kind: 'duct', discipline: 'hvac' }
          }
        ],
        ranges: { DA_Beam: [0, 2] }
      }
    ])
    const record = resolveGlbObject(index, 'DA_Beam', 1)
    expect(record?.kind).toBe('mep')
    expect(record?.mep_kind).toBe('beam')
    expect(record?.clash_count).toBe(1)
    expect(record?.clashes?.[0]?.pair).toBe('beam/duct')
    expect(record?.clashes?.[0]?.diff_status).toBe('new')
    expect(resolveGlbObject(index, 'DA_Beam', 2)).toBeNull()
  })

  it('按 component_id 或楼层+洞口编号匹配构件证据', () => {
    const evidence = [
      { component_id: '1/C1', floor: 1, opening_id: 'C1', status: 'matched' },
      { component_id: '2/D1', floor: 2, opening_id: 'D1', status: 'plan_only' }
    ]
    expect(findEvidenceForGlbObject(evidence, objects[1])?.component_id).toBe('1/C1')
    expect(
      findEvidenceForGlbObject(evidence, { kind: 'opening', id: 'D1', level: '2' })?.component_id
    ).toBe('2/D1')
    expect(findEvidenceForGlbObject(evidence, { kind: 'opening', id: 'C9', level: 1 })).toBeUndefined()
    expect(findEvidenceForGlbObject(undefined, objects[1])).toBeUndefined()
    expect(resolveGlbSelection(objects[1], evidence)).toEqual({ kind: 'opening', evidence: evidence[0] })
    expect(resolveGlbSelection({ kind: 'mep', id: 'B-101', level: '1F' }, evidence)?.kind).toBe('mep')
    expect(resolveGlbSelection({ kind: 'wall', id: 'W1', level: 1 }, evidence)).toBeNull()
    expect(resolveGlbSelection({ kind: 'opening', id: 'C9', level: 1 }, evidence)).toBeNull()
  })
})
