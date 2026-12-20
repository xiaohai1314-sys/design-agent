/** GLB 构件元数据索引：把 Three.js 命中三角面映射回 plan_export_glb 写入的构件记录。 */
export interface GlbMepClash {
  id?: string
  pair?: string
  level?: string
  overlap_m3?: number
  message?: string
  other?: { id?: string | null; kind?: string | null; discipline?: string | null }
  view?: { label?: string; level?: string; center?: number[] }
  diff_status?: 'new' | 'existing' | 'resolved' | string
  [key: string]: unknown
}

export interface GlbDesignAgentObject {
  kind: string
  id: string
  level: number | string
  component_id?: string
  opening_type?: string
  code?: string
  wall?: string
  offset?: number
  width?: number
  height?: number
  sill?: number
  spanning?: string
  mep_kind?: string
  discipline?: string
  name?: string
  clashes?: GlbMepClash[]
  clash_count?: number
  ranges?: Record<string, [number, number]>
  [key: string]: unknown
}

export interface GlbObjectRange {
  start: number
  end: number
  record: GlbDesignAgentObject
}

export function buildGlbObjectIndex(raw: unknown): Map<string, GlbObjectRange[]> {
  const index = new Map<string, GlbObjectRange[]>()
  if (!Array.isArray(raw)) return index
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const record = item as GlbDesignAgentObject
    if (!record.kind || !record.id || !record.ranges || typeof record.ranges !== 'object') continue
    for (const [material, range] of Object.entries(record.ranges)) {
      if (!Array.isArray(range) || range.length !== 2) continue
      const start = Number(range[0])
      const end = Number(range[1])
      if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) continue
      const list = index.get(material) ?? []
      list.push({ start, end, record })
      index.set(material, list)
    }
  }
  return index
}

export function resolveGlbObject(
  index: Map<string, GlbObjectRange[]>,
  meshName: string,
  faceIndex: number
): GlbDesignAgentObject | null {
  if (!meshName || !Number.isFinite(faceIndex) || faceIndex < 0) return null
  for (const item of index.get(meshName) ?? []) {
    if (faceIndex >= item.start && faceIndex < item.end) return item.record
  }
  return null
}

/** 把 GLB 命中记录归类为：门窗证据卡、机电碰撞卡，或普通构件选中。 */
export function resolveGlbSelection<
  T extends { component_id: string; floor: number | string; opening_id: string | null }
>(
  record: GlbDesignAgentObject | null,
  evidence: T[] | undefined
): { kind: 'opening'; evidence: T } | { kind: 'mep'; record: GlbDesignAgentObject } | null {
  if (record?.kind === 'opening') {
    const matched = findEvidenceForGlbObject(evidence, record)
    if (matched) return { kind: 'opening', evidence: matched }
  }
  if (record?.kind === 'mep') return { kind: 'mep', record }
  return null
}

/** 按 GLB 构件记录（component_id 或 楼层+洞口编号）找到对应的构件证据。 */
export function findEvidenceForGlbObject<
  T extends { component_id: string; floor: number | string; opening_id: string | null }
>(evidence: T[] | undefined, record: GlbDesignAgentObject): T | undefined {
  if (!evidence?.length) return undefined
  const componentId =
    typeof record.component_id === 'string' && record.component_id
      ? record.component_id
      : `${record.level}/${record.id}`
  return (
    evidence.find((item) => item.component_id === componentId) ??
    evidence.find((item) => String(item.floor) === String(record.level) && item.opening_id === record.id)
  )
}
