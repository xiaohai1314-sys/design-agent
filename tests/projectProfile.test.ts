import { afterAll, describe, expect, it } from 'vitest'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  applyProfilePatch,
  applySchemeSnapshot,
  emptyProfile,
  importPlanIntoProfile,
  loadProjectProfile,
  planHeightInfo,
  projectProfilePath,
  resolveStoreyHeight,
  saveProjectProfile,
  snapshotProfileForScheme
} from '../src/runtime/projectProfile'
import { PROJECT_SCHEMA, withStoreyHeight } from '@shared/projectProfile'

const tmpRoot = () => mkdtempSync(join(tmpdir(), 'da-profile-'))

describe('withStoreyHeight（保存不误清待核状态）', () => {
  it('层高数值未变时保留待核状态、来源与平面冲突值', () => {
    const pending = {
      ...emptyProfile(),
      storey_height_mm: 3300,
      storey_height_source: 'user' as const,
      storey_height_status: 'pending' as const,
      storey_height_plan_mm: 2800
    }
    const saved = withStoreyHeight(pending, 3300)
    expect(saved.storey_height_status).toBe('pending')
    expect(saved.storey_height_source).toBe('user')
    expect(saved.storey_height_plan_mm).toBe(2800)

    const changed = withStoreyHeight(pending, 3000)
    expect(changed.storey_height_status).toBe('confirmed')
    expect(changed.storey_height_source).toBe('user')
    expect(changed.storey_height_plan_mm).toBeUndefined()
  })

  it('档案只有平面默认层高待核记录时，空表单保存不清除待核标记', () => {
    const defaultPending = {
      ...emptyProfile(),
      storey_height_source: 'default' as const,
      storey_height_status: 'pending' as const,
      storey_height_plan_mm: 2800
    }
    const saved = withStoreyHeight(defaultPending, undefined)
    expect(saved.storey_height_status).toBe('pending')
    expect(saved.storey_height_source).toBe('default')
    expect(saved.storey_height_plan_mm).toBe(2800)
  })
})

describe('projectProfilePath', () => {
  it('从 memory.md 路径推出同目录 project.json', () => {
    expect(projectProfilePath('C:/ws/p1/memory.md')).toBe(join('C:/ws/p1', 'project.json'))
  })
})

describe('loadProjectProfile / saveProjectProfile（落盘往返）', () => {
  it('不存在的文件返回 null', () => {
    const root = tmpRoot()
    try {
      expect(loadProjectProfile(join(root, 'project.json'))).toBeNull()
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('保存后可读回，schema 恒定，损坏文件返回 null', () => {
    const root = tmpRoot()
    try {
      const p = join(root, 'project.json')
      saveProjectProfile(p, { ...emptyProfile(), rooms: [{ id: 'r1', name: '客厅', area_m2: 30 }] })
      const loaded = loadProjectProfile(p)
      expect(loaded).not.toBeNull()
      expect(loaded!.schema).toBe(PROJECT_SCHEMA)
      expect(loaded!.rooms![0].name).toBe('客厅')
      // 损坏文件 → null
      writeFileSync(p, '{broken json', 'utf8')
      expect(loadProjectProfile(p)).toBeNull()
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})

describe('applyProfilePatch（合并语义）', () => {
  it('标量覆盖；null 删除字段；replace 整体替换', () => {
    const base = { ...emptyProfile(), building_type: 'residential', brief: '现代简约两居' }
    let next = applyProfilePatch(base, { building_type: 'office' })
    expect(next.building_type).toBe('office')
    next = applyProfilePatch(next, { brief: null })
    expect(next).not.toHaveProperty('brief')
    next = applyProfilePatch({ ...next, rooms: [{ id: 'r1', name: '客厅', area_m2: 30 }] }, {
      replace: ['rooms'],
      rooms: [{ id: 'r9', name: '卧室', area_m2: 12 }]
    })
    expect(next.rooms!.map((r) => r.name)).toEqual(['卧室'])
  })

  it('rooms 按房间名合并：同名只更新给出字段，新名追加', () => {
    const base = {
      ...emptyProfile(),
      rooms: [
        { id: 'r1', name: '客厅', area_m2: 30, notes: '层高较高' },
        { id: 'r2', name: '卧室', area_m2: 12 }
      ]
    }
    const next = applyProfilePatch(base, {
      rooms: [
        { name: '客厅', area_m2: 35 },
        { name: '书房', area_m2: 8 }
      ]
    })
    const living = next.rooms!.find((r) => r.name === '客厅')
    expect(living!.area_m2).toBe(35)
    expect(living!.notes).toBe('层高较高') // 人工填写字段保留
    expect(living!.id).toBe('r1')
    expect(next.rooms!.some((r) => r.name === '书房')).toBe(true)
  })

  it('materials 按 item 合并；constraints/rejected 取并集去重', () => {
    const base = {
      ...emptyProfile(),
      materials: [{ item: '胡桃木饰面', spec: 'A 级' }],
      constraints: ['层高 ≤ 3m'],
      rejected: ['深色地板']
    }
    const next = applyProfilePatch(base, {
      materials: [{ item: '胡桃木饰面', spec: 'B 级' }, { item: '黄铜把手' }],
      constraints: ['无障碍'],
      rejected: ['深色地板', '玻璃隔断']
    })
    const walnut = next.materials!.find((m) => m.item === '胡桃木饰面')
    expect(walnut!.spec).toBe('B 级')
    expect(next.materials!.some((m) => m.item === '黄铜把手')).toBe(true)
    expect(next.constraints).toEqual(['层高 ≤ 3m', '无障碍'])
    expect(next.rejected).toEqual(['深色地板', '玻璃隔断'])
  })

  it('decisions 追加去重，新条目带当天日期；字符串形态归一', () => {
    const base = { ...emptyProfile(), decisions: [{ text: '保留原始梁位' }] }
    const next = applyProfilePatch(base, { decisions: ['保留原始梁位', { text: '改用无主灯照明' }] })
    expect(next.decisions!.length).toBe(2)
    expect(next.decisions![0].date).toBeUndefined()
    expect(next.decisions![1].date).toBe(new Date().toISOString().slice(0, 10))
    // 重复文本不再追加
    const again = applyProfilePatch(next, { decisions: ['改用无主灯照明'] })
    expect(again.decisions!.length).toBe(2)
  })

  it('嵌套对象浅合并', () => {
    const base = { ...emptyProfile(), client: { name: '张三', budget: '50w' } } as never
    const next = applyProfilePatch(base, { client: { budget: '60w' } } as never)
    expect((next as unknown as Record<string, Record<string, unknown>>).client).toEqual({ name: '张三', budget: '60w' })
  })

  it('schema/updated_at/replace 键不参与合并', () => {
    const base = emptyProfile()
    const next = applyProfilePatch(base, { schema: 'hacked', updated_at: 'hacked' })
    expect(next.schema).toBe(PROJECT_SCHEMA)
    expect(next.updated_at).not.toBe('hacked')
  })
})

describe('importPlanIntoProfile（plan.json 同步）', () => {
  const root = tmpRoot()
  const planPath = join(root, 'plan.json')

  it('schema 不匹配抛错', () => {
    writeFileSync(planPath, JSON.stringify({ schema: 'other@1' }), 'utf8')
    expect(() => importPlanIntoProfile(emptyProfile(), planPath)).toThrow(/不是 plan\.json/)
  })

  it('同步房间/面积/层高，人工字段按名保留，档案独有房间保留', () => {
    writeFileSync(
      planPath,
      JSON.stringify({
        schema: 'design-agent/plan@1',
        building_type: 'education',
        storey: { height: 3900 },
        rooms: [
          { id: 'c1', name: '教室', area_m2: 60 },
          { id: 'c2', name: '走廊', area_m2: 20 }
        ],
        summary: { room_area_m2: 80 }
      }),
      'utf8'
    )
    const base = {
      ...emptyProfile(),
      rooms: [
        { id: '', name: '教室', notes: '南向采光' } as never,
        { id: '', name: '室外平台' } as never
      ],
      building_type: 'residential'
    }
    const { profile, summary } = importPlanIntoProfile(base, planPath)
    const classroom = profile.rooms!.find((r) => r.name === '教室')!
    expect(classroom.area_m2).toBe(60)
    expect(classroom.notes).toBe('南向采光')
    expect(classroom.source).toBe('plan.json')
    // 档案独有房间保留
    expect(profile.rooms!.some((r) => r.name === '室外平台')).toBe(true)
    // 档案已有的建筑类型不被 plan 覆盖
    expect(profile.building_type).toBe('residential')
    expect(profile.storey_height_mm).toBe(3900)
    expect(profile.total_area_m2).toBe(80)
    expect(summary).toContain('2 个房间')
  })

  it('保存层高来源、确认状态与平面验收摘要；默认层高不覆盖档案并标记待核', () => {
    const defaultPlan = join(root, 'default.plan.json')
    writeFileSync(defaultPlan, JSON.stringify({
      schema: 'design-agent/plan@1',
      storey: { height: 2800, height_source: 'default', height_status: 'pending' },
      rooms: [{ id: 'r1', name: '客厅', area_m2: 20 }],
      summary: { room_area_m2: 20 }
    }), 'utf8')
    const empty = importPlanIntoProfile(emptyProfile(), defaultPlan)
    expect(empty.profile.storey_height_mm).toBeUndefined()
    expect(empty.profile.storey_height_status).toBe('pending')
    expect(empty.profile.plan_sha256).toBeTruthy()
    expect(empty.profile.plan_accepted_at).toBeTruthy()

    const confirmedBase = { ...emptyProfile(), storey_height_mm: 3300, storey_height_source: 'user' as const, storey_height_status: 'confirmed' as const }
    const conflict = importPlanIntoProfile(confirmedBase, defaultPlan)
    expect(conflict.profile.storey_height_mm).toBe(3300)
    expect(conflict.profile.storey_height_status).toBe('pending')
    expect(conflict.profile.storey_height_plan_mm).toBe(2800)
    expect(conflict.summary).toContain('未同步')

    const resolved = resolveStoreyHeight(conflict.profile, { storey: { height: 2800, height_source: 'default', height_status: 'pending' } })
    expect(resolved.height).toBe(3300)
    expect(resolved.status).toBe('pending')
    expect(resolved.conflict).toBe(true)

    const explicitPlan = join(root, 'explicit.plan.json')
    writeFileSync(explicitPlan, JSON.stringify({
      schema: 'design-agent/plan@1',
      storey: { height: 3300, height_source: 'explicit', height_status: 'confirmed' },
      rooms: [{ id: 'r1', name: '客厅', area_m2: 20 }]
    }), 'utf8')
    const synced = importPlanIntoProfile(conflict.profile, explicitPlan)
    expect(synced.profile.storey_height_mm).toBe(3300)
    expect(synced.profile.storey_height_status).toBe('confirmed')
    expect(planHeightInfo({ storey: { height: 3000, height_source: 'explicit' } }).status).toBe('confirmed')
  })

  it('方案快照与切换保留层高来源、状态和冲突提示', () => {
    const base = {
      ...emptyProfile(),
      storey_height_mm: 3300,
      storey_height_source: 'user' as const,
      storey_height_status: 'pending' as const,
      storey_height_plan_mm: 2800,
      plan_sha256: 'abc'
    }
    const snap = snapshotProfileForScheme(base)
    const switched = applySchemeSnapshot(emptyProfile(), snap)
    expect(switched.storey_height_mm).toBe(3300)
    expect(switched.storey_height_source).toBe('user')
    expect(switched.storey_height_status).toBe('pending')
    expect(switched.storey_height_plan_mm).toBe(2800)
    expect(switched.plan_sha256).toBe('abc')
  })

  afterAll(() => rmSync(root, { recursive: true, force: true }))
})
