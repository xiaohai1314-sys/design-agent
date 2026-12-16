import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import {
  PROJECT_SCHEMA,
  type ProjectDecision,
  type ProjectMaterial,
  type ProjectProfile,
  type ProjectRoom,
  type StoreyHeightSource,
  type StoreyHeightStatus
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

export interface PlanHeightInfo {
  height?: number
  source: StoreyHeightSource
  status: StoreyHeightStatus
}

/** 从 plan.json 的 storey/review/assumptions 推导层高来源与确认状态（兼容旧版无 height_source 的平面） */
export function planHeightInfo(plan: unknown): PlanHeightInfo {
  const doc = (plan && typeof plan === 'object' ? plan : {}) as {
    storey?: { height?: unknown; height_source?: unknown; height_status?: unknown }
    review?: { status?: unknown }
    assumptions?: unknown[]
  }
  const storey = doc.storey ?? {}
  const height = typeof storey.height === 'number' && Number.isFinite(storey.height) ? storey.height : undefined
  const legacyDefault = !storey.height_source && Array.isArray(doc.assumptions) &&
    doc.assumptions.some(note => /^层高\s*[\d.]+.*为默认值/.test(String(note)))
  const rawSource = typeof storey.height_source === 'string' ? storey.height_source : ''
  const source: StoreyHeightSource =
    rawSource === 'user' ? 'user'
      : rawSource === 'calibrated' ? 'calibrated'
        : rawSource === 'default' || legacyDefault ? 'default'
          : 'plan'
  const rawStatus = storey.height_status
  const status: StoreyHeightStatus =
    rawStatus === 'confirmed' || rawStatus === 'pending'
      ? rawStatus
      : doc.review?.status === 'confirmed' || source !== 'default' ? 'confirmed' : 'pending'
  return { ...(height !== undefined ? { height } : {}), source, status }
}

export interface ResolvedStoreyHeight {
  height?: number
  source?: StoreyHeightSource
  status: StoreyHeightStatus
  planHeight?: number
  planStatus: StoreyHeightStatus
  conflict: boolean
}

/**
 * 解析档案与平面共同使用的有效层高：用户确认的档案层高优先；
 * 与平面层高不一致且冲突未解决时保留档案值并标记 pending，供算量/初查/汇报统一引用。
 */
export function resolveStoreyHeight(profile: ProjectProfile | null | undefined, plan: unknown): ResolvedStoreyHeight {
  const p = planHeightInfo(plan)
  const rawProfileHeight = profile?.storey_height_mm
  const profileHeight = typeof rawProfileHeight === 'number' && Number.isFinite(rawProfileHeight) && rawProfileHeight > 0
    ? rawProfileHeight : undefined
  const profileSource = profile?.storey_height_source ?? (profileHeight !== undefined ? 'user' : undefined)
  const profileStatus = profile?.storey_height_status ?? (profileHeight !== undefined ? 'confirmed' : 'pending')
  if (profileHeight !== undefined && profileSource !== 'default') {
    if (
      profileSource === 'plan' && p.height !== undefined && p.status === 'confirmed' &&
      p.height === profileHeight
    ) {
      return {
        height: p.height, source: p.source, status: 'confirmed',
        planHeight: p.height, planStatus: p.status, conflict: false
      }
    }
    const conflict = p.height !== undefined && p.height !== profileHeight
    return {
      height: profileHeight,
      source: profileSource,
      status: conflict ? 'pending' : profileStatus,
      ...(p.height !== undefined ? { planHeight: p.height } : {}),
      planStatus: p.status,
      conflict
    }
  }
  if (p.height !== undefined) {
    return {
      height: p.height, source: p.source, status: p.status,
      planHeight: p.height, planStatus: p.status, conflict: false
    }
  }
  return { status: 'pending', planStatus: p.status, conflict: false }
}

/** 从 plan.json 同步房间清单、总面积与层高；房间的功能、备注等人工填写的字段按房间名保留 */
export function importPlanIntoProfile(
  base: ProjectProfile,
  planPath: string
): { profile: ProjectProfile; summary: string } {
  const planRaw = readFileSync(planPath)
  const plan = JSON.parse(planRaw.toString('utf8')) as {
    schema?: string
    building_type?: string
    storey?: { height?: number; height_source?: string; height_status?: string }
    review?: { status?: string }
    assumptions?: string[]
    rooms?: Array<{ id: string; name: string; area_m2: number }>
    summary?: { room_area_m2?: number }
  }
  if (!String(plan.schema ?? '').startsWith('design-agent/plan@')) {
    throw new Error(`${planPath} 不是 plan.json（schema=${plan.schema ?? '缺失'}）`)
  }
  const planHeight = planHeightInfo(plan)
  const planHash = createHash('sha256').update(planRaw).digest('hex')
  const baseHeight = typeof base.storey_height_mm === 'number' && base.storey_height_mm > 0
    ? base.storey_height_mm : undefined
  const baseSource = base.storey_height_source ?? (baseHeight !== undefined ? 'user' : undefined)
  let heightFields: Pick<ProjectProfile, 'storey_height_mm' | 'storey_height_source' | 'storey_height_status' | 'storey_height_plan_mm'>
  let conflict = false
  if (baseHeight !== undefined && baseSource !== 'default') {
    conflict = planHeight.height !== undefined && planHeight.height !== baseHeight
    heightFields = {
      storey_height_mm: baseHeight,
      storey_height_source: baseSource,
      storey_height_status: conflict ? 'pending' : 'confirmed',
      ...(planHeight.height !== undefined ? { storey_height_plan_mm: planHeight.height } : {})
    }
  } else if (planHeight.height !== undefined && planHeight.source !== 'default') {
    heightFields = {
      storey_height_mm: planHeight.height,
      storey_height_source: planHeight.source,
      storey_height_status: planHeight.status,
      storey_height_plan_mm: planHeight.height
    }
  } else {
    heightFields = planHeight.height !== undefined
      ? { storey_height_source: 'default', storey_height_status: 'pending', storey_height_plan_mm: planHeight.height }
      : {}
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
    plan_sha256: planHash,
    plan_accepted_at: new Date().toISOString(),
    total_area_m2: plan.summary?.room_area_m2 ?? base.total_area_m2,
    ...heightFields,
    // 平面里带了建筑类型（plan_extract --building-type）就记下来；档案里已有的不覆盖，以用户设定为准
    building_type: base.building_type ?? plan.building_type
  }
  const pending = heightFields.storey_height_status === 'pending'
  const summary = `已从 plan.json 同步 ${plan.rooms?.length ?? 0} 个房间，套内合计 ${profile.total_area_m2 ?? '?'} ㎡，层高 ${profile.storey_height_mm ?? '?'} mm${pending ? '（待核）' : ''}`
  if (conflict) {
    return { profile, summary: `${summary}。平面层高 ${planHeight.height} mm 与档案 ${baseHeight} mm 未同步（已优先保留档案确认值，冲突待核），请确认后重新提取再算量。` }
  }
  if (pending && planHeight.height !== undefined) {
    return { profile, summary: `${summary}。平面层高 ${planHeight.height} mm 为默认值，尚未确认，算量前请先确认层高。` }
  }
  return { profile, summary }
}
