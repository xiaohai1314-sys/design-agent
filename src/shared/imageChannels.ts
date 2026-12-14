import { isMeshVendorPreset } from './modelingPresets'
import type { DepthEstimationProtocol, MeshGenProtocol } from './modelingTypes'
import type {
  ImageChannelProtocol,
  ImageChannelRole,
  ImageGenChannel,
  ImageGenConfig
} from './protocol'
import { isVideoVendorPreset } from './videoPresets'

export const PRIMARY_IMAGE_CHANNEL_ID = 'primary'

const VALID_PROTOCOLS: ImageChannelProtocol[] = [
  'auto',
  'chat-first',
  'images-first',
  'ark',
  'controlnet'
]
const VALID_ROLES: ImageChannelRole[] = ['generate', 'edit', 'structure']

function sanitizeProtocol(raw: unknown): ImageChannelProtocol {
  return VALID_PROTOCOLS.includes(raw as ImageChannelProtocol)
    ? (raw as ImageChannelProtocol)
    : 'auto'
}

function sanitizeRoles(raw: unknown): ImageChannelRole[] | undefined {
  if (!Array.isArray(raw)) return undefined
  const roles = raw.filter((r): r is ImageChannelRole =>
    VALID_ROLES.includes(r as ImageChannelRole)
  )
  return roles.length > 0 ? [...new Set(roles)] : undefined
}

/** 视频协议子配置清洗（功能三）：只保留已知字段，enabled 仅显式 true 才开启 */
export function sanitizeVideoProtocol(
  raw: unknown
): import('./videoTypes').ImageVideoProtocol | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const v = raw as Record<string, unknown>
  const str = (k: string): string | undefined =>
    typeof v[k] === 'string' && (v[k] as string).trim() ? (v[k] as string).trim() : undefined
  const presetRaw = str('preset')
  const out: import('./videoTypes').ImageVideoProtocol = {
    enabled: v.enabled === true,
    preset: isVideoVendorPreset(presetRaw) ? presetRaw : undefined,
    model: str('model'),
    submitPath: str('submitPath'),
    pollPath: str('pollPath'),
    taskIdField: str('taskIdField'),
    statusField: str('statusField'),
    resultField: str('resultField'),
    firstFrameField: str('firstFrameField'),
    lastFrameField: str('lastFrameField'),
    durationField: str('durationField'),
    ratioField: str('ratioField'),
    resolutionField: str('resolutionField'),
    seedField: str('seedField'),
    cameraField: str('cameraField')
  }
  return out
}

/** 渠道的视频生成是否可用：渠道本身可用 + 视频协议开关显式开启 */
export function channelVideoEnabled(ch: ImageGenChannel): boolean {
  return ch.enabled !== false && ch.video?.enabled === true
}

/** 深度估计协议子配置清洗（建模真实度第 3 项）：与视频协议同口径——只保留已知字段，enabled 仅显式 true 才开启 */
export function sanitizeDepthProtocol(raw: unknown): DepthEstimationProtocol | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const v = raw as Record<string, unknown>
  const str = (k: string): string | undefined =>
    typeof v[k] === 'string' && (v[k] as string).trim() ? (v[k] as string).trim() : undefined
  return {
    enabled: v.enabled === true,
    model: str('model'),
    submitPath: str('submitPath'),
    imageField: str('imageField'),
    resultField: str('resultField'),
    // 异步轮询字段必须一起保留：否则规范化（保存/加载/运行时）会把它们剥掉，
    // 用户填了轮询端点也会被静默退回同步模式
    pollPath: str('pollPath'),
    taskIdField: str('taskIdField'),
    statusField: str('statusField'),
    ...(typeof v.pollIntervalMs === 'number' &&
    Number.isFinite(v.pollIntervalMs) &&
    v.pollIntervalMs > 0
      ? { pollIntervalMs: Math.floor(v.pollIntervalMs) }
      : {})
  }
}

/** 渠道的深度估计是否可用：渠道本身可用 + 深度协议开关显式开启 */
export function channelDepthEnabled(ch: ImageGenChannel): boolean {
  return ch.enabled !== false && ch.depth?.enabled === true
}

/** 图生 3D 毛坯协议子配置清洗（建模真实度第 4 项）：与深度/视频协议同口径 */
export function sanitizeMeshGenProtocol(raw: unknown): MeshGenProtocol | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const v = raw as Record<string, unknown>
  const str = (k: string): string | undefined =>
    typeof v[k] === 'string' && (v[k] as string).trim() ? (v[k] as string).trim() : undefined
  const presetRaw = str('preset')
  return {
    enabled: v.enabled === true,
    ...(isMeshVendorPreset(presetRaw) ? { preset: presetRaw } : {}),
    ...(v.pollMethod === 'GET' || v.pollMethod === 'POST' ? { pollMethod: v.pollMethod } : {}),
    model: str('model'),
    submitPath: str('submitPath'),
    pollPath: str('pollPath'),
    taskIdField: str('taskIdField'),
    statusField: str('statusField'),
    resultField: str('resultField'),
    imageField: str('imageField')
  }
}

/** 渠道的图生 3D 是否可用：渠道本身可用 + 毛坯协议开关显式开启 */
export function channelMeshGenEnabled(ch: ImageGenChannel): boolean {
  return ch.enabled !== false && ch.meshGen?.enabled === true
}

function sanitizeChannel(raw: Partial<ImageGenChannel>, index: number): ImageGenChannel {
  return {
    id: typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : `channel-${index + 1}`,
    name:
      typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim() : `渠道 ${index + 1}`,
    enabled: raw.enabled !== false,
    baseUrl: typeof raw.baseUrl === 'string' ? raw.baseUrl : '',
    apiKey: typeof raw.apiKey === 'string' ? raw.apiKey : '',
    model: typeof raw.model === 'string' ? raw.model : '',
    editModel: typeof raw.editModel === 'string' ? raw.editModel : undefined,
    protocol: sanitizeProtocol(raw.protocol),
    defaultSize: typeof raw.defaultSize === 'string' ? raw.defaultSize : undefined,
    roles: sanitizeRoles(raw.roles),
    ...(typeof raw.maxRefImages === 'number' && raw.maxRefImages > 0
      ? { maxRefImages: Math.floor(raw.maxRefImages) }
      : {}),
    // 从 CC Switch 导入时记录的 uid：保留下来，脱敏 Key 才能反查到真实 Key
    ...(typeof raw.ccUid === 'string' && raw.ccUid.trim() ? { ccUid: raw.ccUid.trim() } : {}),
    // 视频任务协议（功能三）：不清洗就会在规范化时被剥掉
    ...(raw.video ? { video: sanitizeVideoProtocol(raw.video) } : {}),
    // 深度估计协议（建模真实度第 3 项）：同上，不清洗就会被剥掉
    ...(raw.depth ? { depth: sanitizeDepthProtocol(raw.depth) } : {}),
    // 图生 3D 毛坯协议（建模真实度第 4 项）：同上
    ...(raw.meshGen ? { meshGen: sanitizeMeshGenProtocol(raw.meshGen) } : {}),
    // 自定义 ComfyUI API Workflow JSON（protocol=controlnet 生效）：不保留会被全链路剥离
    ...(typeof raw.comfyWorkflow === 'string' && raw.comfyWorkflow
      ? { comfyWorkflow: raw.comfyWorkflow }
      : {}),
    // ComfyUI 控制图预处理方式：不保留会被规范化剥掉
    ...(raw.comfyPreprocess &&
    ['auto', 'none', 'canny', 'depth', 'lineart'].includes(raw.comfyPreprocess)
      ? { comfyPreprocess: raw.comfyPreprocess }
      : {})
  }
}

/** 由旧版单槽平铺字段构造主渠道 */
export function imageChannelFromLegacy(
  config: ImageGenConfig,
  overrides?: Partial<ImageGenChannel>
): ImageGenChannel {
  return sanitizeChannel(
    {
      id: PRIMARY_IMAGE_CHANNEL_ID,
      name: '主渠道',
      enabled: config.enabled,
      baseUrl: config.baseUrl,
      apiKey: config.apiKey,
      model: config.model,
      editModel: config.editModel,
      protocol: 'auto',
      defaultSize: config.defaultSize,
      ...overrides
    },
    0
  )
}

/**
 * 规范化生图配置（幂等）：
 * - 无 channels 时，把旧版单槽字段迁移为一条主渠道（值原样保留）；
 * - 有 channels 时，channels[0] 为主渠道：平铺字段与它互为镜像，
 *   两者不一致时以平铺字段为准（旧版 UI 只编辑平铺字段），随后回写镜像；
 * - 主渠道的 enabled 跟随总开关 config.enabled，其余渠道用各自的 enabled。
 */
export function normalizeImageGenConfig(config: ImageGenConfig): ImageGenConfig {
  const rawChannels = Array.isArray(config.channels) ? config.channels : []
  let channels: ImageGenChannel[]
  if (rawChannels.length === 0) {
    channels = [imageChannelFromLegacy(config)]
  } else {
    channels = rawChannels.map((c, i) => sanitizeChannel(c, i))
    const primary = channels[0]
    channels[0] = {
      ...primary,
      baseUrl: config.baseUrl,
      apiKey: config.apiKey,
      model: config.model,
      editModel: config.editModel,
      defaultSize: config.defaultSize,
      enabled: config.enabled,
      ...(config.ccUid ? { ccUid: config.ccUid } : {})
    }
  }
  const primary = channels[0]
  return {
    enabled: config.enabled,
    baseUrl: primary.baseUrl,
    apiKey: primary.apiKey,
    model: primary.model,
    editModel: primary.editModel,
    defaultSize: primary.defaultSize,
    ...(primary.ccUid ? { ccUid: primary.ccUid } : {}),
    ...(config.reviewGate ? { reviewGate: config.reviewGate } : {}),
    ...(config.videoQc ? { videoQc: true } : {}),
    channels
  }
}

/**
 * 解析出当前配置的渠道列表（保持配置顺序）：
 * 总开关关闭时返回空；未启用 / 无 Key 的渠道会被剔除。
 * baseUrl / model 为空的渠道保留在列表中（与旧版单槽行为一致，由调用方拼默认端点/模型），
 * 调用方可在组链时对非主渠道做更严格的完整性过滤。
 */
export function resolveImageChannels(config?: ImageGenConfig): ImageGenChannel[] {
  if (!config?.enabled) return []
  const normalized = normalizeImageGenConfig(config)
  return (normalized.channels ?? []).filter(
    // controlnet（本地 ComfyUI）免 Key：强制要求 apiKey 会把本地渠道在运行时静默剔除
    (c) => c.enabled && (c.protocol === 'controlnet' || c.apiKey.trim())
  )
}

/** 纯视频 / 3D 预设渠道允许 baseUrl 留空（model 可能是 UI 预填的生图模型），不能作为生图降级渠道。 */
export function isProtocolOnlyChannel(c: ImageGenChannel): boolean {
  return !c.baseUrl.trim() && (c.video?.enabled === true || c.meshGen?.enabled === true)
}

/** 生图工具/策略专用渠道解析：在通用解析基础上剔除纯视频/3D 渠道。 */
export function resolveImageGenChannels(config?: ImageGenConfig): ImageGenChannel[] {
  return resolveImageChannels(config).filter((c) => !isProtocolOnlyChannel(c))
}

/**
 * 按任务方向排序渠道：声明了对应 role 的渠道优先，其余保持原顺序。
 * 没有任何渠道声明该 role 时返回原顺序（单渠道用户不受影响）。
 */
/** 该渠道单次最多能接受的参考图数量（未声明时：方舟 10 张，其余 1 张） */
export function channelRefCapacity(
  channel: Pick<ImageGenChannel, 'maxRefImages' | 'protocol'>
): number {
  if (channel.maxRefImages && channel.maxRefImages > 0) return channel.maxRefImages
  if (channel.protocol === 'ark') return 10
  return 1
}

/** 深度 / 3D / 视频协议的本地 HTTP 免 Key 判定（仅限本机回环地址） */
function isLocalHttpUrl(url: string): boolean {
  try {
    const parsed = new URL(url.trim())
    const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '')
    return (
      parsed.protocol === 'http:' &&
      (host === '127.0.0.1' || host === 'localhost' || host === '::1')
    )
  } catch {
    return false
  }
}

/**
 * 深度 / 图生 3D / 视频用的渠道列表：**与生图总开关解耦**。
 * 生图总开关只约束「出图」这一路；深度、图生 3D 与视频协议是渠道上的独立开关，
 * 用户关掉生图但配了对应服务时，这些工具仍应可用。
 * 主渠道没有独立的渠道开关：normalizeImageGenConfig 会把总开关镜像进 channels[0].enabled，
 * 所以这里不能拿它判断协议能力（否则关掉生图总开关会把主渠道的视频/深度/3D 一起关掉）。
 * 主渠道协议是否可用只由协议自身的 enabled 决定；备用渠道仍按各自的 enabled。
 */
export function modelingChannelsOf(config?: ImageGenConfig): ImageGenChannel[] {
  if (!config) return []
  const raw = config.channels ?? []
  const normalized = normalizeImageGenConfig(config).channels ?? []
  return normalized.map((c, i) => ({
    ...c,
    enabled: i === 0 ? true : (raw[i]?.enabled ?? c.enabled)
  }))
}

/**
 * 视频工具与前端入口共用的渠道解析：**与生图总开关解耦**（同深度/3D 口径）。
 * 只要渠道自身启用、显式开启了视频协议，且具备凭据（API Key / controlnet / 本地回环 HTTP）即可用。
 */
export function resolveVideoChannels(config?: ImageGenConfig): ImageGenChannel[] {
  return modelingChannelsOf(config).filter(
    (c) =>
      channelVideoEnabled(c) &&
      (Boolean(c.apiKey.trim()) || c.protocol === 'controlnet' || isLocalHttpUrl(c.baseUrl))
  )
}

export function sortChannelsForRole(
  channels: ImageGenChannel[],
  role?: ImageChannelRole
): ImageGenChannel[] {
  if (!role) return channels
  const preferred = channels.filter((c) => c.roles?.includes(role))
  if (preferred.length === 0) return channels
  const rest = channels.filter((c) => !c.roles?.includes(role))
  return [...preferred, ...rest]
}

/** 取规范化后的渠道列表（主渠道在前，降级链顺序） */
export function imageChannelsOf(img: ImageGenConfig): ImageGenChannel[] {
  return normalizeImageGenConfig(img).channels ?? []
}
