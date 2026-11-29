import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import {
  PROJECT_SCHEMA,
  type ProjectDecision,
  type ProjectMaterial,
  type ProjectProfile,
  type ProjectRoom
} from '@shared/projectProfile'

// 纯类型与纯函数（schema / 映射 / 摘要）在 @shared/projectProfile，这里只保留文件读写与合并逻辑
export * from '@shared/projectProfile'

export function projectProfilePath(projectMemoryFile: string): string {
  return join(dirname(projectMemoryFile), 'project.json')
}

export function loadProjectProfile(path: string): ProjectProfile | null {
  if (!existsSync(path)) return null
  try {
    const raw = JSON.parse(readFileSync(path, 'utf8')) as ProjectProfile
    return raw && typeof raw === 'object' ? { ...raw, schema: PROJECT_SCHEMA } : null
  } catch {
    return null
  }
}

export function saveProjectProfile(path: string, profile: ProjectProfile): void {
  mkdirSync(dirname(path), { recursive: true })
  const next: ProjectProfile = { ...profile, schema: PROJECT_SCHEMA, updated_at: new Date().toISOString() }
  const tmp = `${path}.${process.pid}.tmp`
  writeFileSync(tmp, JSON.stringify(next, null, 2), 'utf8')
  try {
    renameSync(tmp, path)
  } catch {
    writeFileSync(path, JSON.stringify(next, null, 2), 'utf8')
  }
}

function uniqueStrings(list: unknown[]): string[] {
  const out: string[] = []
  for (const item of list) {
    if (typeof item !== 'string') continue
    const t = item.trim()
    if (t && !out.includes(t)) out.push(t)
  }
  return out
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function normalizeDecision(item: unknown): ProjectDecision | null {
  const d = typeof item === 'string' ? { text: item } : (item as ProjectDecision | undefined)
  if (!d || typeof d.text !== 'string' || !d.text.trim()) return null
  return { ...d, text: d.text.trim() }
}

/** 合并决策：两侧都归一成 { text } 再按文本去重，新条目补当天日期 */
function mergeDecisions(base: unknown[], incoming: unknown[]): ProjectDecision[] {
  const list: ProjectDecision[] = []
  const seen = new Set<string>()
  for (const raw of base) {
    const d = normalizeDecision(raw)
    if (!d || seen.has(d.text)) continue
    seen.add(d.text)
    list.push(d)
  }
  for (const raw of incoming) {
    const d = normalizeDecision(raw)
    if (!d || seen.has(d.text)) continue
    seen.add(d.text)
    list.push({ date: new Date().toISOString().slice(0, 10), ...d })
  }
  return list
}

/**
 * 合并更新：标量直接覆盖、值为 null 表示删除该字段；
 * rooms 按房间名合并（同名房间只更新给出的字段）、materials 按 item 合并；
 * constraints / rejected 取并集，decisions 追加并去重。
 * 需要整体替换数组时，在 patch 里写 `"replace": ["rooms"]` 之类。
 * 这几个数组字段即使原先不存在也会走归一化，否则首次写入会把重复项原样存下来。
 */
export function applyProfilePatch(base: ProjectProfile, patch: Record<string, unknown>): ProjectProfile {
  const next: Record<string, unknown> = { ...base }
  const replace = new Set(Array.isArray(patch.replace) ? (patch.replace as unknown[]).map(String) : [])
  for (const [key, value] of Object.entries(patch)) {
    if (key === 'replace' || key === 'schema' || key === 'updated_at') continue
    if (value === null) {
      delete next[key]
      continue
    }
    const current = next[key]
    if (replace.has(key)) {
      next[key] = value
      continue
    }
    const baseList = Array.isArray(current) ? current : []
    if (key === 'rooms' && Array.isArray(value)) {
      const rooms = (baseList as ProjectRoom[]).map((r) => ({ ...r }))
      for (const item of value as ProjectRoom[]) {
        if (!item || typeof item.name !== 'string') continue
        const hit = rooms.find((r) => r.name === item.name)
        if (hit) Object.assign(hit, item)
        else rooms.push({ ...item })
      }
      next.rooms = rooms
    } else if (key === 'materials' && Array.isArray(value)) {
      const mats = (baseList as ProjectMaterial[]).map((m) => ({ ...m }))
      for (const item of value as ProjectMaterial[]) {
        if (!item || typeof item.item !== 'string') continue
        const hit = mats.find((m) => m.item === item.item)
        if (hit) Object.assign(hit, item)
        else mats.push({ ...item })
      }
      next.materials = mats
    } else if ((key === 'constraints' || key === 'rejected') && Array.isArray(value)) {
      next[key] = uniqueStrings([...baseList, ...value])
    } else if (key === 'decisions' && Array.isArray(value)) {
      next.decisions = mergeDecisions(baseList, value)
    } else if (current === undefined) {
      next[key] = value
    } else if (isPlainObject(value) && isPlainObject(current)) {
      next[key] = { ...current, ...value }
    } else {
      next[key] = value
    }
  }
  return { ...(next as unknown as ProjectProfile), schema: PROJECT_SCHEMA }
}

/** 从 plan.json 同步房间清单、总面积与层高；房间的功能、备注等人工填写的字段按房间名保留 */
export function importPlanIntoProfile(
  base: ProjectProfile,
  planPath: string
): { profile: ProjectProfile; summary: string } {
  const plan = JSON.parse(readFileSync(planPath, 'utf8')) as {
    schema?: string
    building_type?: string
    storey?: { height?: number }
    rooms?: Array<{ id: string; name: string; area_m2: number }>
    summary?: { room_area_m2?: number }
  }
  if (!String(plan.schema ?? '').startsWith('design-agent/plan@')) {
    throw new Error(`${planPath} 不是 plan.json（schema=${plan.schema ?? '缺失'}）`)
  }
  const previous = new Map((base.rooms ?? []).map((r) => [r.name, r]))
  const rooms: ProjectRoom[] = (plan.rooms ?? []).map((r) => ({
    ...(previous.get(r.name) ?? {}),
    id: r.id,
    name: r.name,
    area_m2: r.area_m2,
    source: 'plan.json'
  }))
  // 档案里有、平面里没有的房间（例如用户口述的室外区域）保留，标注来源
  for (const r of base.rooms ?? []) {
    if (!rooms.some((x) => x.name === r.name)) rooms.push(r)
  }
  const profile: ProjectProfile = {
    ...base,
    schema: PROJECT_SCHEMA,
    rooms,
    plan_file: planPath,
    total_area_m2: plan.summary?.room_area_m2 ?? base.total_area_m2,
    storey_height_mm: plan.storey?.height ?? base.storey_height_mm,
    // 平面里带了建筑类型（plan_extract --building-type）就记下来；档案里已有的不覆盖，以用户设定为准
    building_type: base.building_type ?? plan.building_type
  }
  const summary = `已从 plan.json 同步 ${plan.rooms?.length ?? 0} 个房间，套内合计 ${profile.total_area_m2 ?? '?'} ㎡，层高 ${profile.storey_height_mm ?? '?'} mm`
  return { profile, summary }
}
