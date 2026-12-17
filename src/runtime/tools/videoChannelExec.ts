import { createHmac } from 'node:crypto'
import type { ImageGenChannel } from '@shared/protocol'
import { getVideoVendorMeta, type VideoVendorPresetMeta } from '@shared/videoPresets'
import type { ImageVideoProtocol, VideoVendorPreset } from '@shared/videoTypes'
import { normalizeOpenAiBaseUrl, withRequestTimeout } from './imageChannelExec'
import { assertSafeResultUrlForChannel, readLimitedBuffer } from './resultDownloadGuard'

/**
 * 视频渠道执行（功能三）：异步任务型接口「提交 → 轮询 → 取回文件」。
 * 协议全部显式配置（ImageVideoProtocol）或选用厂商预设（@shared/videoPresets）：
 * 提交/轮询端点、任务 id / 状态 / 结果字段路径都可配，纯逻辑与 IO 分离便于单测。
 */

/**
 * 远端已明确返回任务失败（终态）的错误。
 * 与本地网络/超时/下载中断区分开：只有远端终态失败才允许标记 failed 并切换下一渠道，
 * 其余已提交任务的本地中断必须记为 interrupted 并停止重试，避免重复提交与重复扣费。
 */
export class VideoRemoteTaskFailedError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'VideoRemoteTaskFailedError'
  }
}

export interface ResolvedVideoProtocol {
  model: string
  submitPath: string
  pollPath: string
  downloadPath?: string
  encodeTaskId: 'full' | 'segment'
  bodyStyle: 'standard' | 'seedance' | 'veo'
  promptField: string
  taskIdField: string
  statusField: string
  resultField: string
  firstFrameField: string
  lastFrameField?: string
  durationField?: string
  ratioField?: string
  resolutionField?: string
  preset?: VideoVendorPreset
  baseStyle: 'openai' | 'raw'
  /** 无首帧时的端点（可灵文生视频）；缺省沿用 submitPath / pollPath */
  submitPathNoImage?: string
  pollPathNoImage?: string
  /** 图片载荷形态（可灵官方要求裸 base64） */
  imagePayload: 'data-url' | 'bare-base64'
  /** 种子字段名（厂商不支持时为空，工具层据此忽略 seed 参数） */
  seedField?: string
  /** 运镜字段名（目前按可灵 camera_control 口径生成） */
  cameraField?: string
}

export function resolveVideoProtocol(channel: ImageGenChannel): ResolvedVideoProtocol | null {
  const v: ImageVideoProtocol | undefined = channel.video
  if (!v?.enabled) return null
  const meta = getVideoVendorMeta(v.preset)
  return {
    model: (v.model || channel.model || '').trim(),
    submitPath: v.submitPath?.trim() || meta?.submitPath || '/videos',
    pollPath: v.pollPath?.trim() || meta?.pollPath || '/videos/{taskId}',
    downloadPath: meta?.downloadPath,
    encodeTaskId: meta?.encodeTaskId ?? 'full',
    bodyStyle: meta?.bodyStyle ?? 'standard',
    promptField: meta?.promptField || 'prompt',
    taskIdField: v.taskIdField?.trim() || meta?.taskIdField || 'id',
    statusField: v.statusField?.trim() || meta?.statusField || 'status',
    resultField: v.resultField?.trim() || meta?.resultField || 'video_url',
    firstFrameField: v.firstFrameField?.trim() || meta?.firstFrameField || 'image',
    lastFrameField: v.lastFrameField?.trim() || meta?.lastFrameField || undefined,
    durationField: v.durationField?.trim() || meta?.durationField || undefined,
    ratioField: v.ratioField?.trim() || meta?.ratioField || undefined,
    resolutionField: v.resolutionField?.trim() || meta?.resolutionField || undefined,
    preset: v.preset,
    baseStyle: meta?.baseStyle ?? 'openai',
    submitPathNoImage: meta?.submitPathNoImage,
    pollPathNoImage: meta?.pollPathNoImage,
    imagePayload: meta?.imagePayload ?? 'data-url',
    seedField: v.seedField?.trim() || meta?.seedField || undefined,
    cameraField: v.cameraField?.trim() || meta?.cameraField || undefined
  }
}

const FORBIDDEN_PATH_SEGS = new Set(['__proto__', 'constructor', 'prototype'])
const MAX_ARRAY_INDEX = 64

/** 按点号路径写值（数组下标用数字段），拦截原型污染与超大稀疏数组 */
export function setByPath(obj: Record<string, unknown>, path: string, value: unknown): void {
  const segs = path.split('.').filter(Boolean)
  if (segs.length === 0) return
  for (const seg of segs) {
    if (FORBIDDEN_PATH_SEGS.has(seg)) {
      throw new Error(`非法字段路径：${path}`)
    }
  }
  let holder: Record<string, unknown> | unknown[] = obj
  for (let i = 0; i < segs.length - 1; i++) {
    const seg = segs[i]
    const nextSeg = segs[i + 1]
    const wantArray = /^\d+$/.test(nextSeg)
    if (wantArray) {
      const nextIdx = Number(nextSeg)
      if (!Number.isInteger(nextIdx) || nextIdx < 0 || nextIdx >= MAX_ARRAY_INDEX) {
        throw new Error(`数组下标越界：${path}`)
      }
    }
    if (Array.isArray(holder)) {
      const idx = Number(seg)
      if (!Number.isInteger(idx) || idx < 0 || idx >= MAX_ARRAY_INDEX) {
        throw new Error(`数组下标越界：${path}`)
      }
      const existing = holder[idx]
      if (existing && typeof existing === 'object') {
        holder = existing as Record<string, unknown> | unknown[]
      } else {
        const created: unknown = wantArray ? [] : {}
        holder[idx] = created
        holder = created as Record<string, unknown> | unknown[]
      }
    } else {
      const existing = Object.prototype.hasOwnProperty.call(holder, seg) ? holder[seg] : undefined
      if (existing && typeof existing === 'object') {
        holder = existing as Record<string, unknown> | unknown[]
      } else {
        const created: unknown = wantArray ? [] : {}
        holder[seg] = created
        holder = created as Record<string, unknown> | unknown[]
      }
    }
  }
  const last = segs[segs.length - 1]
  if (Array.isArray(holder)) {
    const idx = Number(last)
    if (!Number.isInteger(idx) || idx < 0 || idx >= MAX_ARRAY_INDEX) {
      throw new Error(`数组下标越界：${path}`)
    }
    holder[idx] = value
  } else {
    holder[last] = value
  }
}

/** 点号路径读取：data.result.video_url / items.0.url（数字段按数组下标） */
export function getByPath(obj: unknown, path: string): unknown {
  if (!path) return undefined
  let cur: unknown = obj
  for (const seg of path.split('.')) {
    if (cur === null || cur === undefined) return undefined
    if (FORBIDDEN_PATH_SEGS.has(seg)) return undefined
    if (Array.isArray(cur)) {
      const idx = Number(seg)
      if (!Number.isInteger(idx) || idx < 0) return undefined
      cur = cur[idx]
    } else if (typeof cur === 'object') {
      cur = Object.prototype.hasOwnProperty.call(cur, seg)
        ? (cur as Record<string, unknown>)[seg]
        : undefined
    } else {
      return undefined
    }
  }
  return cur
}

function dataUrlToVeoImage(dataUrl: string): unknown {
  const m = /^data:([^;]+);base64,(.+)$/i.exec(dataUrl)
  if (!m) return dataUrl
  return { bytesBase64Encoded: m[2], mimeType: m[1] }
}

export function buildVideoSubmitBody(input: {
  proto: ResolvedVideoProtocol
  prompt: string
  firstFrameDataUrl?: string
  lastFrameDataUrl?: string
  duration?: number
  ratio?: string
  resolution?: string
  seed?: number
  camera?: VideoCameraMove
}): Record<string, unknown> {
  const { proto } = input
  const body: Record<string, unknown> = {}

  if (proto.bodyStyle === 'veo') {
    setByPath(body, proto.promptField || 'instances.0.prompt', input.prompt)
    if (input.firstFrameDataUrl) {
      setByPath(body, proto.firstFrameField, dataUrlToVeoImage(input.firstFrameDataUrl))
    }
    if (input.lastFrameDataUrl && proto.lastFrameField) {
      setByPath(body, proto.lastFrameField, dataUrlToVeoImage(input.lastFrameDataUrl))
    }
  } else if (proto.bodyStyle === 'seedance' && proto.firstFrameField.startsWith('content.')) {
    body.model = proto.model
    const content: Array<Record<string, unknown>> = []
    if (input.firstFrameDataUrl) {
      content.push({
        type: 'image_url',
        image_url: { url: input.firstFrameDataUrl },
        ...(input.lastFrameDataUrl ? { role: 'first_frame' } : {})
      })
    }
    if (input.lastFrameDataUrl) {
      content.push({
        type: 'image_url',
        image_url: { url: input.lastFrameDataUrl },
        role: 'last_frame'
      })
    }
    content.push({ type: 'text', text: input.prompt })
    body.content = content
  } else {
    body.model = proto.model
    setByPath(body, proto.promptField || 'prompt', input.prompt)
    if (input.firstFrameDataUrl) {
      setByPath(body, proto.firstFrameField, encodeFramePayload(input.firstFrameDataUrl, proto.imagePayload))
    }
    if (input.lastFrameDataUrl && proto.lastFrameField) {
      setByPath(body, proto.lastFrameField, encodeFramePayload(input.lastFrameDataUrl, proto.imagePayload))
    }
  }

  if (input.duration !== undefined && proto.durationField) {
    setByPath(body, proto.durationField, input.duration)
  }
  if (input.seed !== undefined && proto.seedField) {
    setByPath(body, proto.seedField, input.seed)
  }
  if (input.camera && proto.cameraField) {
    setByPath(body, proto.cameraField, buildCameraControl(input.camera))
  }
  if (input.ratio && proto.ratioField) {
    setByPath(body, proto.ratioField, input.ratio)
  }
  if (input.resolution && proto.resolutionField) {
    setByPath(body, proto.resolutionField, input.resolution)
  }
  return body
}

function encodeTaskIdValue(taskId: string, mode: 'full' | 'segment'): string {
  if (mode === 'segment') {
    return taskId
      .split('/')
      .filter((s) => s.length > 0 && s !== '.' && s !== '..')
      .map(encodeURIComponent)
      .join('/')
  }
  return encodeURIComponent(taskId)
}

function joinEndpoint(baseUrl: string, pathOrUrl: string): string {
  // 配置里的端点默认只允许相对路径；绝对 URL 必须与渠道 baseUrl 同源，
  // 防止用户把 submitPath 改成第三方地址后真实 API Key 被写进其 Header。
  if (/^https?:\/\//i.test(pathOrUrl)) {
    const target = new URL(pathOrUrl)
    const base = new URL(baseUrl)
    if (target.origin !== base.origin) {
      throw new Error(`端点地址与渠道 baseUrl 不同源，已拒绝：${pathOrUrl.slice(0, 120)}`)
    }
    return target.toString()
  }
  const base = baseUrl.replace(/\/+$/, '')
  let suffix = pathOrUrl.startsWith('/') ? pathOrUrl : `/${pathOrUrl}`
  const versionPrefixes = [
    '/v2/openapi',
    '/openapi/v2',
    '/openapi/v1',
    '/v1/openapi',
    '/api/v1',
    '/api/v2',
    '/api/v3',
    '/api/v4',
    '/v1',
    '/v2',
    '/v3',
    '/v1beta',
    '/ent/v2',
    '/openapi'
  ]
  const baseTail = versionPrefixes.find((prefix) => base.toLowerCase().endsWith(prefix.toLowerCase()))
  if (baseTail) {
    const candidate = suffix
    if (candidate.toLowerCase().startsWith(baseTail.toLowerCase())) {
      const nextChar = candidate.slice(baseTail.length, baseTail.length + 1)
      if (!nextChar || nextChar === '/') suffix = candidate.slice(baseTail.length) || '/'
    }
  }
  return `${base}${suffix}`
}

export function resolveVideoBaseUrl(channel: ImageGenChannel, proto: ResolvedVideoProtocol): string {
  const rawBase = channel.baseUrl.trim()
  const meta = getVideoVendorMeta(proto.preset)
  const chosen = rawBase || meta?.defaultBaseUrl || ''
  if (!chosen) {
    throw new Error(`视频渠道「${channel.name}」未配置 baseUrl`)
  }
  return proto.baseStyle === 'raw' ? chosen.replace(/\/+$/, '') : normalizeOpenAiBaseUrl(chosen)
}

/**
 * 可灵官方鉴权：用 AccessKey/SecretKey 现场签发 HS256 JWT（有效期 30 分钟，nbf 留 5 秒时钟偏差）。
 * 渠道 apiKey 形如 `AK:SK` 时走官方；不含冒号则视为中转站 Token，退回 Bearer。
 */
export function buildKlingJwt(ak: string, sk: string, nowSec = Math.floor(Date.now() / 1000)): string {
  const b64 = (obj: Record<string, unknown>): string =>
    Buffer.from(JSON.stringify(obj)).toString('base64url')
  const signingInput = `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({
    iss: ak,
    exp: nowSec + 1800,
    nbf: nowSec - 5
  })}`
  const signature = createHmac('sha256', sk).update(signingInput).digest('base64url')
  return `${signingInput}.${signature}`
}

/** 可灵凭据解析：AK:SK → 官方 JWT；否则原样当 Token（中转站） */
export function resolveKlingAuth(apiKey: string): { scheme: 'jwt' | 'bearer'; token: string } {
  const idx = apiKey.indexOf(':')
  if (idx <= 0 || idx === apiKey.length - 1) return { scheme: 'bearer', token: apiKey }
  return { scheme: 'jwt', token: buildKlingJwt(apiKey.slice(0, idx), apiKey.slice(idx + 1)) }
}

export function buildVideoHeaders(
  channel: ImageGenChannel,
  meta: VideoVendorPresetMeta | null
): {
  authHeadersOnly: Record<string, string>
  submitHeaders: Record<string, string>
  pollHeaders: Record<string, string>
} {
  const kling = meta?.authScheme === 'kling-jwt' ? resolveKlingAuth(channel.apiKey) : null
  const auth: Record<string, string> = kling
    ? { Authorization: `Bearer ${kling.token}` }
    : meta?.authScheme === 'x-goog-api-key'
      ? { 'x-goog-api-key': channel.apiKey }
      : meta?.authScheme === 'token'
        ? { Authorization: `Token ${channel.apiKey}` }
        : { Authorization: `Bearer ${channel.apiKey}` }
  const common = { ...auth, ...(meta?.commonHeaders ?? {}) }
  return {
    authHeadersOnly: common,
    submitHeaders: {
      'Content-Type': 'application/json',
      ...common,
      ...(meta?.submitOnlyHeaders ?? {})
    },
    pollHeaders: common
  }
}

/** 按是否带首帧选择提交/轮询端点（可灵：图生视频 / 文生视频两套） */
export function resolveVideoPaths(
  proto: ResolvedVideoProtocol,
  hasImage: boolean
): { submitPath: string; pollPath: string } {
  return hasImage
    ? { submitPath: proto.submitPath, pollPath: proto.pollPath }
    : {
        submitPath: proto.submitPathNoImage ?? proto.submitPath,
        pollPath: proto.pollPathNoImage ?? proto.pollPath
      }
}

/** 工具层运镜枚举（与 UI 选项一致） */
export type VideoCameraMove =
  | 'zoom-in'
  | 'zoom-out'
  | 'pan-left'
  | 'pan-right'
  | 'tilt-up'
  | 'tilt-down'

/**
 * 运镜参数 → 可灵 camera_control 口径（simple + config，取值 -10~10）。
 * 其他厂商暂不认该字段（cameraField 未配置即忽略），避免把可灵结构塞给别家。
 */
export function buildCameraControl(
  camera: VideoCameraMove
): { type: 'simple'; config: Record<string, number> } {
  const config: Record<string, number> = {}
  if (camera === 'zoom-in') config.zoom = 5
  else if (camera === 'zoom-out') config.zoom = -5
  else if (camera === 'pan-left') config.horizontal = -5
  else if (camera === 'pan-right') config.horizontal = 5
  else if (camera === 'tilt-up') config.vertical = 5
  else config.vertical = -5
  return { type: 'simple', config }
}

/** 图片载荷：可灵官方只收裸 base64，带 `data:` 前缀会被判非法 */
export function encodeFramePayload(
  dataUrl: string,
  imagePayload: 'data-url' | 'bare-base64'
): string {
  if (imagePayload !== 'bare-base64') return dataUrl
  const comma = dataUrl.indexOf(',')
  return comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl
}

export function buildSubmitUrl(baseUrl: string, proto: ResolvedVideoProtocol): string {
  const path = proto.submitPath.includes('{model}')
    ? proto.submitPath.replace('{model}', encodeURIComponent(proto.model))
    : proto.submitPath
  return joinEndpoint(baseUrl, path)
}

export function buildPollUrl(baseUrl: string, proto: ResolvedVideoProtocol, taskId: string): string {
  const encoded = encodeTaskIdValue(taskId, proto.encodeTaskId)
  const path = proto.pollPath.includes('{taskId}')
    ? proto.pollPath.replace('{taskId}', encoded)
    : `${proto.pollPath.replace(/\/+$/, '')}/${encoded}`
  return joinEndpoint(baseUrl, path)
}

export function buildDownloadUrl(
  baseUrl: string,
  downloadPath: string,
  taskId: string,
  encodeMode: 'full' | 'segment' = 'full'
): string {
  const encoded = encodeTaskIdValue(taskId, encodeMode)
  const path = downloadPath.includes('{taskId}')
    ? downloadPath.replace('{taskId}', encoded)
    : `${downloadPath.replace(/\/+$/, '')}/${encoded}`
  return joinEndpoint(baseUrl, path)
}

export function parseVideoTaskId(json: unknown, proto: ResolvedVideoProtocol): string | null {
  const v = getByPath(json, proto.taskIdField)
  if (typeof v === 'string' && v.trim()) return v.trim()
  if (typeof v === 'number') return String(v)
  return null
}

export type VideoTaskState =
  | { state: 'pending'; rawStatus?: string }
  | { state: 'success'; url: string }
  | { state: 'failed'; message: string }
  /** 远端已明确成功但取不到结果地址：不能当远端失败去切换渠道重提（会重复扣费） */
  | { state: 'result_missing'; message: string }

const PENDING_STATUSES = new Set([
  'queued',
  'pending',
  'processing',
  'running',
  'in_progress',
  'in-progress',
  'submitted',
  'created',
  ''
])
const SUCCESS_STATUSES = new Set(['succeeded', 'succeed', 'success', 'completed', 'complete', 'done'])
const FAILED_STATUSES = new Set([
  'failed',
  'failure',
  'error',
  'cancelled',
  'canceled',
  'expired',
  'timeout',
  'rejected'
])
const DEFAULT_MAX_VIDEO_DOWNLOAD_BYTES = 512 * 1024 * 1024
const VIDEO_REQUEST_TIMEOUT_MS = 60_000

export function parseVideoPoll(
  json: unknown,
  proto: ResolvedVideoProtocol,
  ctx?: { baseUrl?: string; taskId?: string }
): VideoTaskState {
  const rawStatus = getByPath(json, proto.statusField)
  const status =
    typeof rawStatus === 'string'
      ? rawStatus.trim().toLowerCase()
      : typeof rawStatus === 'number'
        ? String(rawStatus)
        : typeof rawStatus === 'boolean'
          ? rawStatus
            ? 'succeeded'
            : 'pending'
          : ''
  const failure = getByPath(json, 'error.message')
  if (typeof failure === 'string' && failure.trim()) {
    return { state: 'failed', message: failure.trim() }
  }
  if (FAILED_STATUSES.has(status)) {
    const errMsg =
      (typeof getByPath(json, 'error.message') === 'string' &&
        (getByPath(json, 'error.message') as string)) ||
      (typeof getByPath(json, 'message') === 'string' && (getByPath(json, 'message') as string)) ||
      `视频任务失败（status=${status || '未知'}）`
    return { state: 'failed', message: errMsg }
  }
  if (SUCCESS_STATUSES.has(status)) {
    const url = getByPath(json, proto.resultField)
    if (typeof url === 'string' && url.trim()) return { state: 'success', url: url.trim() }
    if (proto.downloadPath && ctx?.baseUrl && ctx?.taskId) {
      return {
        state: 'success',
        url: buildDownloadUrl(ctx.baseUrl, proto.downloadPath, ctx.taskId, proto.encodeTaskId)
      }
    }
    return { state: 'result_missing', message: `任务已完成但结果字段 ${proto.resultField} 未取到视频地址` }
  }
  if (status && PENDING_STATUSES.has(status)) return { state: 'pending', rawStatus: status }
  const url = getByPath(json, proto.resultField)
  if (typeof url === 'string' && url.trim()) return { state: 'success', url: url.trim() }
  return { state: 'pending', rawStatus: status }
}

// ---------- IO：提交 → 轮询 → 下载 ----------

export interface VideoRunDeps {
  fetchFn?: typeof fetch
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>
  pollIntervalMs?: number
  timeoutMs?: number
}

const defaultSleep = (ms: number, signal?: AbortSignal): Promise<void> =>
  new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error('操作已取消'))
      return
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = (): void => {
      clearTimeout(timer)
      reject(new Error('操作已取消'))
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })

export interface VideoProgressEvent {
  phase: 'submitted' | 'polling'
  taskId: string
  pollUrl: string
  status?: string
  pollCount: number
}

/** 视频结果下载：SSRF 校验 + 手动跟跳（最多 3 跳）+ 流式体积上限，runVideoGeneration 与续查共用 */
async function downloadVideoResultBuffer(params: {
  url: string
  baseUrl: string
  authHeadersOnly: Record<string, string>
  fetchFn: typeof fetch
  signal: AbortSignal
}): Promise<Buffer> {
  let curUrl = params.url
  let dl: Response | undefined
  for (let redirectCount = 0; redirectCount <= 3; redirectCount++) {
    assertSafeResultUrlForChannel(curUrl, params.baseUrl)
    const sameOrigin = new URL(curUrl).origin === new URL(params.baseUrl).origin
    const dlHeaders: Record<string, string> = sameOrigin ? { ...params.authHeadersOnly } : {}
    dl = await params.fetchFn(curUrl, {
      headers: dlHeaders,
      signal: withRequestTimeout(params.signal, VIDEO_REQUEST_TIMEOUT_MS),
      redirect: 'manual'
    })
    if (dl.status >= 300 && dl.status < 400) {
      if (redirectCount === 3) throw new Error('视频下载地址重定向次数过多')
      const location = dl.headers.get('location')
      if (!location) throw new Error('视频下载地址返回重定向但缺少 Location')
      let next: URL
      try {
        next = new URL(location, curUrl)
      } catch {
        throw new Error(`视频下载地址返回非法重定向地址：${location.slice(0, 120)}`)
      }
      if (next.protocol !== 'https:' && next.protocol !== 'http:') {
        throw new Error(`视频下载重定向协议不允许：${next.protocol}`)
      }
      curUrl = next.toString()
      continue
    }
    break
  }
  if (!dl) throw new Error('视频下载失败：未取得有效响应')
  if (!dl.ok) throw new Error(`下载生成的视频失败：HTTP ${dl.status}`)
  return readLimitedBuffer(dl, DEFAULT_MAX_VIDEO_DOWNLOAD_BYTES)
}

export async function runVideoGeneration(params: {
  channel: ImageGenChannel
  prompt: string
  firstFrameDataUrl?: string
  lastFrameDataUrl?: string
  duration?: number
  ratio?: string
  resolution?: string
  /** 随机种子（仅厂商配置了 seedField 时生效） */
  seed?: number
  /** 运镜（仅厂商配置了 cameraField 时生效，当前为可灵口径） */
  camera?: VideoCameraMove
  signal: AbortSignal
  onProgress?: (ev: VideoProgressEvent) => void
  deps?: VideoRunDeps
}): Promise<{ buf: Buffer; model: string; taskId: string }> {
  const { channel, prompt, signal } = params
  const proto = resolveVideoProtocol(channel)
  if (!proto) throw new Error(`渠道「${channel.name}」未启用视频协议`)
  if (!proto.model) throw new Error(`渠道「${channel.name}」未配置视频模型`)
  const fetchFn = params.deps?.fetchFn ?? fetch
  const sleep = params.deps?.sleep ?? defaultSleep
  const pollIntervalMs = params.deps?.pollIntervalMs ?? 5000
  const timeoutMs = params.deps?.timeoutMs ?? 600_000
  const baseUrl = resolveVideoBaseUrl(channel, proto)
  const meta = getVideoVendorMeta(proto.preset)
  const { authHeadersOnly, submitHeaders, pollHeaders } = buildVideoHeaders(channel, meta)

  const paths = resolveVideoPaths(proto, Boolean(params.firstFrameDataUrl))
  const submitProto: ResolvedVideoProtocol = { ...proto, submitPath: paths.submitPath, pollPath: paths.pollPath }
  const submitResp = await fetchFn(buildSubmitUrl(baseUrl, submitProto), {
    method: 'POST',
    headers: submitHeaders,
    body: JSON.stringify(
      buildVideoSubmitBody({
        proto,
        prompt,
        firstFrameDataUrl: params.firstFrameDataUrl,
        lastFrameDataUrl: params.lastFrameDataUrl,
        duration: params.duration,
        ratio: params.ratio,
        resolution: params.resolution,
        seed: params.seed,
        camera: params.camera
      })
    ),
    signal: withRequestTimeout(signal, VIDEO_REQUEST_TIMEOUT_MS),
    redirect: 'error'
  })
  if (!submitResp.ok) {
    const text = (await submitResp.text().catch(() => '')).slice(0, 220)
    throw new Error(`视频任务提交失败：HTTP ${submitResp.status}${text ? `：${text}` : ''}`)
  }
  const submitJson: unknown = await submitResp.json().catch(() => null)
  const taskId = parseVideoTaskId(submitJson, proto)
  if (!taskId) {
    throw new Error(
      `视频任务提交响应里没找到任务 id（字段路径 ${proto.taskIdField}），请在渠道视频协议里核对 taskIdField`
    )
  }
  const pollUrl = buildPollUrl(baseUrl, submitProto, taskId)
  params.onProgress?.({ phase: 'submitted', taskId, pollUrl, pollCount: 0 })

  const deadline = Date.now() + timeoutMs
  let pollCount = 0
  for (;;) {
    if (signal.aborted) throw new Error('操作已取消')
    if (Date.now() > deadline) {
      throw new Error(`视频任务轮询超时（${Math.round(timeoutMs / 1000)} 秒未完成，任务 id ${taskId}）`)
    }
    await sleep(pollIntervalMs, signal)
    pollCount += 1
    const pollResp = await fetchFn(pollUrl, {
      method: 'GET',
      headers: pollHeaders,
      signal: withRequestTimeout(signal, VIDEO_REQUEST_TIMEOUT_MS),
      redirect: 'error'
    })
    if (!pollResp.ok) {
      const text = (await pollResp.text().catch(() => '')).slice(0, 220)
      throw new Error(`视频任务轮询失败：HTTP ${pollResp.status}${text ? `：${text}` : ''}`)
    }
    const pollJson: unknown = await pollResp.json().catch(() => null)
    const state = parseVideoPoll(pollJson, proto, { baseUrl, taskId })
    if (state.state === 'pending') {
      params.onProgress?.({ phase: 'polling', taskId, pollUrl, status: state.rawStatus, pollCount })
    }
    if (state.state === 'failed') throw new VideoRemoteTaskFailedError(state.message)
    // 远端已成功但缺结果地址：不能走远端终态失败分支切下一渠道重提
    if (state.state === 'result_missing') throw new Error(state.message)
    if (state.state === 'success') {
      const buf = await downloadVideoResultBuffer({
        url: state.url,
        baseUrl,
        authHeadersOnly,
        fetchFn,
        signal
      })
      return { buf, model: proto.model, taskId }
    }
  }
}

export type VideoResumePollResult =
  | { state: 'pending'; rawStatus?: string }
  | { state: 'failed'; message: string }
  | { state: 'result_missing'; message: string }
  | { state: 'success'; buf: Buffer; model: string; taskId: string }

/**
 * 续查既有远端任务：只轮询一次（不重复提交、不长时间阻塞），
 * 供 resume_video_tasks 在重启 / 断网 / 轮询超时后找回已提交的任务。
 * pollUrl 取台账里提交时记录的地址；它必须与当前渠道 baseUrl 同源，
 * 否则拒绝续查——台账是本地文件，被改成第三方地址后不能把 API Key 带出去。
 */
export async function pollVideoTaskOnce(params: {
  channel: ImageGenChannel
  taskId: string
  pollUrl?: string
  signal: AbortSignal
  deps?: Pick<VideoRunDeps, 'fetchFn'>
}): Promise<VideoResumePollResult> {
  const { channel, taskId, signal } = params
  const proto = resolveVideoProtocol(channel)
  if (!proto) throw new Error(`渠道「${channel.name}」未启用视频协议`)
  const fetchFn = params.deps?.fetchFn ?? fetch
  const baseUrl = resolveVideoBaseUrl(channel, proto)
  const meta = getVideoVendorMeta(proto.preset)
  const { authHeadersOnly, pollHeaders } = buildVideoHeaders(channel, meta)

  let pollUrl: string
  const stored = params.pollUrl?.trim()
  if (stored) {
    let parsed: URL
    try {
      parsed = new URL(stored)
    } catch {
      throw new Error('台账里的轮询地址不是合法 URL')
    }
    if (parsed.origin !== new URL(baseUrl).origin) {
      throw new Error(`台账轮询地址与当前渠道 baseUrl 不同源，已拒绝续查：${stored.slice(0, 120)}`)
    }
    pollUrl = parsed.toString()
  } else {
    pollUrl = buildPollUrl(baseUrl, proto, taskId)
  }

  const resp = await fetchFn(pollUrl, {
    method: 'GET',
    headers: pollHeaders,
    signal: withRequestTimeout(signal, VIDEO_REQUEST_TIMEOUT_MS),
    redirect: 'error'
  })
  if (!resp.ok) {
    const text = (await resp.text().catch(() => '')).slice(0, 220)
    throw new Error(`视频任务轮询失败：HTTP ${resp.status}${text ? `：${text}` : ''}`)
  }
  const json: unknown = await resp.json().catch(() => null)
  const state = parseVideoPoll(json, proto, { baseUrl, taskId })
  if (state.state === 'pending') return { state: 'pending', rawStatus: state.rawStatus }
  if (state.state === 'failed') return { state: 'failed', message: state.message }
  if (state.state === 'result_missing') return { state: 'result_missing', message: state.message }
  const buf = await downloadVideoResultBuffer({ url: state.url, baseUrl, authHeadersOnly, fetchFn, signal })
  return { state: 'success', buf, model: proto.model, taskId }
}
