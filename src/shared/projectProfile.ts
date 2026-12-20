import type { ProjectMeta } from './ipc'

/**
 * 结构化项目档案 project.json：项目的尺寸、房间、风格、主材、预算、硬约束与否决项的唯一权威来源。
 * 建模、出图提示词、规范核查、汇报文档都从这里读取，避免各处各写一个数字（如 PPT 写 120㎡、模型做成 110㎡）。
 * memory.md / project_decisions.md 仍保留，用于记录不适合结构化的长期备注。
 *
 * 本文件只放纯类型与纯函数，主进程、运行时与渲染层共用；读写文件的部分在 runtime/projectProfile.ts。
 */
export const PROJECT_SCHEMA = 'design-agent/project@1'

export type StoreyHeightSource = 'user' | 'plan' | 'calibrated' | 'default'
export type StoreyHeightStatus = 'confirmed' | 'pending'

export interface ProjectRoom {
  id?: string
  name: string
  area_m2?: number
  function?: string
  notes?: string
  source?: string
}

export interface ProjectMaterial {
  item: string
  spec: string
  rooms?: string[]
}

export interface ProjectDecision {
  text: string
  date?: string
  source?: string
}

/** 方案分支里保存的设计取舍快照（不含项目级决策与方案列表本身） */
export type ProjectSchemeSnapshot = Partial<
  Pick<
    ProjectProfile,
    | 'domain'
    | 'brief'
    | 'building_type'
    | 'location'
    | 'total_area_m2'
    | 'area_text'
    | 'storey_height_mm'
    | 'storey_height_source'
    | 'storey_height_status'
    | 'storey_height_plan_mm'
    | 'style'
    | 'materials'
    | 'budget'
    | 'rooms'
    | 'constraints'
    | 'rejected'
    | 'plan_file'
    | 'plan_sha256'
    | 'plan_accepted_at'
  >
>

export interface ProjectScheme {
  id: string
  name: string
  note?: string
  created_at?: string
  /** 绑定到本方案的效果图路径列表（用于弹窗多方案并排对比） */
  render_images?: string[]
  /** 绑定到本方案的造价单路径（.xlsx / .quote.json） */
  quote_file?: string
  /** 本方案造价合计（元） */
  quote_total?: number
  profile: ProjectSchemeSnapshot
}

export interface ProjectProfile {
  schema: typeof PROJECT_SCHEMA
  name?: string
  /** 设计领域（建筑 / 室内 / 景观…），与项目基本档案的 domain 对应 */
  domain?: string
  /** 项目简述，与项目基本档案的 brief 对应 */
  brief?: string
  building_type?: string
  location?: string
  /** 客户标识：用于客户作用域规则隔离，避免客户偏好跨项目误用 */
  client_id?: string
  client_name?: string
  total_area_m2?: number
  /** 无法解析成数字的面积原文（如「约 280㎡ 含阳台」），与 total_area_m2 二选一 */
  area_text?: string
  storey_height_mm?: number
  /** 层高数值来源：user=用户填写，plan=平面提取，calibrated=立面校准，default=平面默认值 */
  storey_height_source?: StoreyHeightSource
  /** 层高确认状态：confirmed=已确认，pending=待核（默认值或与平面冲突未解决） */
  storey_height_status?: StoreyHeightStatus
  /** 最近一次同步时平面里的层高，用于在汇报中提示与档案层高的冲突 */
  storey_height_plan_mm?: number
  /** 已验收的平面文件及内容摘要：产物必须与这一版平面绑定 */
  plan_sha256?: string
  plan_accepted_at?: string
  style?: { direction?: string; keywords?: string[]; reference_images?: string[] }
  materials?: ProjectMaterial[]
  budget?: { total?: number; currency?: string; note?: string }
  rooms?: ProjectRoom[]
  constraints?: string[]
  rejected?: string[]
  decisions?: ProjectDecision[]
  plan_file?: string
  /** 方案分支：同一项目下的多个候选方案 */
  schemes?: ProjectScheme[]
  /** 当前生效的方案 id */
  active_scheme?: string
  updated_at?: string
}

export function emptyProfile(): ProjectProfile {
  return { schema: PROJECT_SCHEMA }
}

/** 用户明确填写/清空层高时同步来源与确认状态（界面弹窗与档案工具共用同一口径） */
export function withStoreyHeight(profile: ProjectProfile, heightMm?: number): ProjectProfile {
  const next = { ...profile }
  if (heightMm !== undefined && Number.isFinite(heightMm) && heightMm > 0) {
    const unchanged = profile.storey_height_mm === heightMm
    // 仅保存其它字段、层高数值没变时保留来源/确认状态，不能把冲突待核悄悄清成已确认
    if (!unchanged || (!profile.storey_height_source && !profile.storey_height_status)) {
      next.storey_height_mm = heightMm
      next.storey_height_source = 'user'
      next.storey_height_status = 'confirmed'
      delete next.storey_height_plan_mm
    }
  } else if (profile.storey_height_mm === undefined && profile.storey_height_status === 'pending') {
    // 档案本来就没有确认层高（例如平面默认值待核），空表单保存不应清掉待核记录
    return next
  } else {
    delete next.storey_height_mm
    delete next.storey_height_source
    delete next.storey_height_status
    delete next.storey_height_plan_mm
  }
  return next
}

/** 生成不冲突的递增方案 ID（取现有 S<n> 最大值 + 1，删除旧方案后新建不会重号） */
export function nextSchemeId(schemes: ProjectScheme[]): string {
  let maxNum = 0
  for (const scheme of schemes) {
    const match = /^S(\d+)$/i.exec(scheme.id.trim())
    if (match) maxNum = Math.max(maxNum, Number(match[1]))
  }
  return `S${maxNum + 1}`
}

/** 方案快照涉及的字段（项目级决策、方案列表本身不参与） */
const SCHEME_FIELDS = [
  'domain',
  'brief',
  'building_type',
  'location',
  'total_area_m2',
  'area_text',
  'storey_height_mm',
  'storey_height_source',
  'storey_height_status',
  'storey_height_plan_mm',
  'style',
  'materials',
  'budget',
  'rooms',
  'constraints',
  'rejected',
  'plan_file',
  'plan_sha256',
  'plan_accepted_at'
] as const

/** 把当前档案里与设计取舍相关的字段拷成方案快照 */
export function snapshotProfileForScheme(profile: ProjectProfile): ProjectSchemeSnapshot {
  const snapshot: Record<string, unknown> = {}
  for (const key of SCHEME_FIELDS) {
    const value = profile[key]
    if (value !== undefined) snapshot[key] = JSON.parse(JSON.stringify(value))
  }
  return snapshot as ProjectSchemeSnapshot
}

/** 把方案快照套回档案：快照里没有的字段会被清掉，决策、方案列表与当前方案保持不变 */
export function applySchemeSnapshot(
  profile: ProjectProfile,
  snapshot: ProjectSchemeSnapshot
): ProjectProfile {
  const next: Record<string, unknown> = { ...profile }
  for (const key of SCHEME_FIELDS) {
    const value = (snapshot as Record<string, unknown>)[key]
    if (value === undefined) delete next[key]
    else next[key] = JSON.parse(JSON.stringify(value))
  }
  return next as unknown as ProjectProfile
}

function cleanText(value?: string): string | undefined {
  const text = value?.trim()
  return text ? text : undefined
}

/** 解析面积：只接受「280」「280㎡」「280平」这类纯数值写法 */
function parseAreaValue(value?: string): number | undefined {
  const text = value?.replace(/,/g, '').trim()
  if (!text) return undefined
  const match = /^(\d+(?:\.\d+)?)\s*(?:㎡|平米|平方米|m2|m²|平)?$/i.exec(text)
  return match ? Number(match[1]) : undefined
}

/** 解析预算：「60万」按 600000 处理，「800000」按 800000 处理，其余当作备注原文 */
function parseBudgetValue(value?: string): number | undefined {
  const text = value?.replace(/,/g, '').trim()
  if (!text) return undefined
  const wan = /^(\d+(?:\.\d+)?)\s*(?:万|w)$/i.exec(text)
  if (wan) return Number(wan[1]) * 10000
  const plain = /^(\d+(?:\.\d+)?)$/.exec(text)
  return plain ? Number(plain[1]) : undefined
}

/** project.json → 项目基本档案（界面可编辑的 6 个字段） */
export function profileToMeta(profile: ProjectProfile): ProjectMeta {
  const meta: ProjectMeta = {}
  if (profile.domain) meta.domain = profile.domain
  if (profile.building_type) meta.projectType = profile.building_type
  if (profile.location) meta.region = profile.location
  if (profile.total_area_m2 !== undefined) meta.area = String(profile.total_area_m2)
  else if (profile.area_text) meta.area = profile.area_text
  if (profile.budget?.total !== undefined) meta.budget = String(profile.budget.total)
  else if (profile.budget?.note) meta.budget = profile.budget.note
  if (profile.brief) meta.brief = profile.brief
  return meta
}

/** 项目基本档案 → 合并进 project.json（空字符串表示清空对应字段） */
export function applyMetaToProfile(profile: ProjectProfile, meta: ProjectMeta): ProjectProfile {
  const next: ProjectProfile = { ...profile }

  const domain = cleanText(meta.domain)
  if (domain) next.domain = domain
  else delete next.domain

  const buildingType = cleanText(meta.projectType)
  if (buildingType) next.building_type = buildingType
  else delete next.building_type

  const location = cleanText(meta.region)
  if (location) next.location = location
  else delete next.location

  const areaText = cleanText(meta.area)
  const areaNum = parseAreaValue(areaText)
  if (areaNum !== undefined) {
    next.total_area_m2 = areaNum
    delete next.area_text
  } else if (areaText) {
    next.area_text = areaText
    delete next.total_area_m2
  } else {
    delete next.total_area_m2
    delete next.area_text
  }

  const budget = cleanText(meta.budget)
  if (budget) {
    const budgetNum = parseBudgetValue(budget)
    next.budget =
      budgetNum !== undefined
        ? { ...(profile.budget ?? {}), total: budgetNum, note: undefined }
        : { ...(profile.budget ?? {}), total: undefined, note: budget }
  } else if (profile.budget) {
    next.budget = { ...profile.budget, total: undefined, note: undefined }
  }

  const brief = cleanText(meta.brief)
  if (brief) next.brief = brief
  else delete next.brief

  return next
}

/** 系统提示词里的项目档案摘要：只放关键字段，控制长度 */
export function summarizeProfile(profile: ProjectProfile, maxChars = 3000): string {
  const lines: string[] = []
  const head = [
    profile.name && `项目：${profile.name}`,
    profile.domain && `领域：${profile.domain}`,
    profile.building_type && `类型：${profile.building_type}`,
    profile.location && `地点：${profile.location}`,
    profile.total_area_m2 !== undefined
      ? `套内面积：${profile.total_area_m2}㎡`
      : profile.area_text
        ? `面积：${profile.area_text}`
        : false,
    profile.storey_height_mm !== undefined &&
      `层高：${profile.storey_height_mm}mm${profile.storey_height_status === 'pending' ? '（待核）' : ''}${
        profile.storey_height_status === 'pending' && profile.storey_height_plan_mm !== undefined &&
        profile.storey_height_plan_mm !== profile.storey_height_mm
          ? `，与平面 ${profile.storey_height_plan_mm}mm 不一致`
          : ''
      }`
  ].filter(Boolean)
  if (head.length) lines.push(head.join('｜'))
  if (profile.brief) lines.push(`简介：${profile.brief}`)
  const style = profile.style ?? {}
  const keywords = style.keywords ?? []
  const refs = style.reference_images ?? []
  const rooms = profile.rooms ?? []
  const materials = profile.materials ?? []
  const constraints = profile.constraints ?? []
  const rejected = profile.rejected ?? []
  const decisions = profile.decisions ?? []
  if (style.direction || keywords.length) {
    lines.push(`风格：${[style.direction, ...keywords].filter(Boolean).join('、')}`)
  }
  if (refs.length) lines.push(`风格参考图：${refs.join('；')}`)
  if (rooms.length) {
    lines.push(
      `房间：${rooms
        .map((r) => `${r.name}${r.area_m2 !== undefined ? ` ${r.area_m2}㎡` : ''}${r.function ? `（${r.function}）` : ''}`)
        .join('，')}`
    )
  }
  if (materials.length) lines.push(`主材：${materials.map((m) => `${m.item}=${m.spec}`).join('；')}`)
  if (profile.budget?.total !== undefined) {
    lines.push(`预算：${profile.budget.total}${profile.budget.currency ?? '元'}${profile.budget.note ? `（${profile.budget.note}）` : ''}`)
  }
  if (constraints.length) lines.push(`硬约束：${constraints.join('；')}`)
  if (rejected.length) lines.push(`已否决：${rejected.join('；')}`)
  if (decisions.length) lines.push(`已确认决策：${decisions.slice(-12).map((d) => d.text).join('；')}`)
  if (profile.plan_file) lines.push(`平面数据：${profile.plan_file.replace(/\\/g, '/')}`)
  const text = lines.join('\n')
  return text.length > maxChars ? `${text.slice(0, maxChars)}\n…（其余内容见 project.json）` : text
}
