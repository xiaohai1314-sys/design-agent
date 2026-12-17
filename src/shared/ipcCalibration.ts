/** 校准工作台的共享类型。由 ipc.ts 统一转出。 */
export interface CalibrationCheck {
  severity: 'ok' | 'info' | 'warn' | 'error'
  code: string
  title: string
  detail: string
}

export interface CalibrationFrameInfo {
  index: number
  frame: string
  label: string
  kind: 'plan' | 'elevation' | 'section' | 'ignore'
  level: number | 'roof' | null
  /** 图名推断的楼层标签（如 1F / B1 / 屋顶层），用于展示与核对 */
  floor_label?: string | null
  /** 图签修订号（如 A / B / 2） */
  revision?: string | null
  /** 图签图号（如 建施-01） */
  drawing_no?: string | null
  /** 图签比例（如 1:100） */
  scale?: string | null
  /** 图签日期（YYYY-MM-DD 或 YYYY-MM） */
  date?: string | null
  /** 是否为图框规则自动选中的平面 */
  auto_selected?: boolean
  /** 自动选择理由 */
  selection_reason?: string | null
  bbox: [number, number, number, number]
  size_mm: [number, number]
  entities: number
  texts: number
  layers: Record<string, number>
  thumb: string | null
}

/**
 * 校准长任务的分步进度事件（主进程 → 渲染进程广播）。
 * 校准由多段 Python 脚本串行组成（逐层提取 → 审核底图 → 整楼合并 → 体检），
 * 每段开始时推一条，前端据此显示当前阶段与整体进度，而不是只转圈。
 */
export interface CalibrationProgressEvent {
  requestId?: string
  /** 哪个入口在跑：build / revise-floor / reextract-floor / apply-decisions / export-dxf / export-glb */
  action: string
  /** 机器可读阶段：extract / review-prep / building-merge / diagnose / export / apply */
  stage: string
  /** 给用户看的一句话（如「正在提取第 2/3 层：L2」） */
  label: string
  index?: number
  total?: number
  at: number
}

export interface CalibrationInspectResult {
  file: string
  name: string
  units: string
  scale_to_mm: number
  tangent_warning: string | null
  checks: CalibrationCheck[]
  frames: CalibrationFrameInfo[]
}

export interface CalibrationLayerPreviewResult {
  file: string
  frame: string
  image: string
  extent: [number, number, number, number]
  size_px: [number, number]
  layers: Array<{ name: string; count: number; role: string; vectorCount: number; totalVectors?: number }>
  layer_vectors: Record<string, Array<[number, number, number, number]>>
  layer_vector_totals?: Record<string, number>
}

export interface CalibrationLayerVectorsResult {
  layer: string
  total: number
  segments: Array<[number, number, number, number]>
}

export interface CalibrationExportGlbResult {
  path: string
  bytes: number
  vertices: number
  triangles: number
  meshes: number
  bounds_m: [number, number, number]
}

export interface CalibrationLayerTemplate {
  id: string
  name: string
  builtin?: boolean
  description?: string
  roles: Record<string, string>
  updatedAt: number
}

export interface CalibrationFloorSummary {
  level: number
  name: string
  elevation: number
  height: number
  plan_path?: string
  align_offset: [number, number]
  wall_count: number
  opening_count: number
  room_count: number
  low_conf_rooms: number
  warnings_count: number
  has_site: boolean
  wall_segments: Array<[number, number, number, number]>
}

export interface CalibrationConflictItem {
  id: string
  severity: 'warn' | 'info'
  category: 'storey_height' | 'window_sill' | 'opening_code' | 'parapet' | 'alignment' | 'site_grade'
  level: number | null
  target?: string | null
  title: string
  detail: string
  plan_value?: string | null
  elev_value?: string | null
  current_choice: 'plan' | 'elev' | 'custom'
}

export interface CalibrationEvidenceSource {
  kind: string
  file?: string | null
  frame?: string | null
  frame_label?: string | null
  title?: string | null
  floor?: number | string
  opening_id?: string | null
  wall?: string | null
  offset?: number | null
  width?: number | null
  height?: number | null
  sill?: number | null
  sill_source?: string | null
  height_source?: string | null
  code?: string | null
  count?: number | null
  note?: string | null
  [key: string]: unknown
}

export interface CalibrationEvidenceValue {
  value: number | null
  unit: string
  sources: string[]
  consistent: boolean
  source?: string
}

export interface CalibrationEvidenceConflict {
  field: string
  plan?: number | null
  schedule?: number | null
  delta?: number | null
  message: string
}

export interface CalibrationEvidenceComponent {
  component_id: string
  opening_id: string | null
  code?: string | null
  floor: number | string
  type?: string | null
  location: {
    floor: number | string
    wall?: string | null
    offset_mm?: number | null
    span_mm?: [number, number] | null
    wall_start?: number[] | null
    wall_end?: number[] | null
    [key: string]: unknown
  }
  width: number | null
  height: number | null
  sill: number | null
  values: {
    width: CalibrationEvidenceValue
    height: CalibrationEvidenceValue
    sill: CalibrationEvidenceValue
  }
  sources: CalibrationEvidenceSource[]
  conflicts: CalibrationEvidenceConflict[]
  status: 'matched' | 'conflict' | 'plan_only' | string
}

export interface CalibrationEvidenceReport {
  schema: string
  ok: boolean
  components: CalibrationEvidenceComponent[]
  issues: Array<Record<string, unknown>>
  summary: {
    components: number
    matched: number
    conflicts: number
    plan_only: number
    issues: number
    errors: number
    warnings: number
    source_kinds?: Record<string, number>
  }
}

export interface CalibrationBuildingReport {
  path: string
  schema: string
  building_type?: string
  floors: CalibrationFloorSummary[]
  facade: {
    ground_elevation?: number | null
    parapet_height?: number | null
    cornice_count: number
    base_zone?: Record<string, unknown> | null
  }
  conflicts: CalibrationConflictItem[]
  /** 逐门窗构件证据台账：定位、宽高窗台取值与平面/门窗表/立面来源 */
  evidence?: CalibrationEvidenceReport
  /** apply-decisions 时同步各层独立 plan.json 失败等需要人看一眼的问题 */
  warnings?: string[]
}

export interface CalibrationExportDxfResult {
  path: string
  floors: Array<{ level: number | string; tag: string; name?: string }>
  counts: Record<string, number>
  layers: string[]
}

export interface CalibrationBuildPayload {
  requestId?: string
  rootDir?: string
  planEntries: Array<{ file: string; frame: string; level: number | 'roof'; label: string }>
  elevEntries: Array<{ file: string; frame: string; kind: 'elevation' | 'section' }>
  layerRoles: Record<string, string>
  defaultHeight?: number
  buildingType?: string
}

export interface CalibrationBuildResult {
  ok: boolean
  outputPath: string
  isBuilding: boolean
  floorPlans: Array<{
    level: number
    name: string
    planPath: string
    prepPath: string
    /** 审核底图 PNG 路径（来自 review.json 的 image 字段，非 review.json 本身） */
    backdropPath: string | null
  }>
  report: CalibrationBuildingReport
  log: string
}

export interface CalibrationDecisionPayload {
  floor_heights?: Record<string, number>
  floor_offsets?: Record<string, [number, number]>
  parapet_height?: number | null
  ground_elevation?: number | null
  opening_overrides?: Array<{
    level: number
    id?: string
    only_calibrated?: boolean
    width?: number
    height?: number
    sill?: number
  }>
}
