import type { ImageGenChannel } from '@shared/protocol'
import type { ImageVideoProtocol, VideoVendorPreset } from '@shared/videoTypes'
import { normalizeOpenAiBaseUrl, withRequestTimeout } from './imageChannelExec'
import { assertSafeResultUrlForChannel, readLimitedBuffer } from './resultDownloadGuard'

/**
 * 视频渠道执行（功能三）：异步任务型接口「提交 → 轮询 → 取回文件」。
 * 协议全部显式配置（ImageVideoProtocol）：提交/轮询端点、任务 id / 状态 / 结果
 * 字段路径都可配，下面的常量只是缺省值。纯逻辑（字段路径读取、请求组装、
 * 状态解析）与 IO（runVideoGeneration，fetch/sleep 可注入）分离，便于单测。
 * 真实渠道未实测：各家视频接口字段差异大，配错字段路径时报错会带回原始响应摘要。
 */

/**
 * 主流厂商预设：只描述各家差异最大的端点/字段/鉴权口径，显式配置仍优先。
 * 不内置任何 API Key 或模型权重；用户填 baseUrl + Key 即可。
 */
interface VideoVendorSpec {
  submitPath: string
  pollPath: string
  taskIdField: string
  statusField: string
  resultField: string
  firstFrameField: string
  authHeader: (apiKey: string) => Record<string, string>
  /** 提交前把 baseUrl 归一化的方式：openai 追加 /v1；other 原样（厂商路径自带版本） */
  baseStyle: 'openai' | 'raw'
}

const VIDEO_VENDOR_PRESETS: Record<Exclude<VideoVendorPreset, 'custom' | undefined>, VideoVendorSpec> = {
  kling: {
    submitPath: '/v1/videos/image2video',
    pollPath: '/v1/videos/image2video/{taskId}',
    taskIdField: 'data.task_id',
    statusField: 'data.task_status',
    resultField: 'data.task_result.videos.0.url',
    firstFrameField: 'image',
    authHeader: (k) => ({ Authorization: `Bearer ${k}` }),
    baseStyle: 'raw'
  },
  seedance: {
    submitPath: '/api/v3/contents/generations/tasks',
    pollPath: '/api/v3/contents/generations/tasks/{taskId}',
    taskIdField: 'id',
    statusField: 'status',
    resultField: 'content.video_url',
    firstFrameField: 'content.0.image_url.url',
    authHeader: (k) => ({ Authorization: `Bearer ${k}` }),
    baseStyle: 'raw'
  },
  runway: {
    submitPath: '/v1/image_to_video',
    pollPath: '/v1/image_to_video/{taskId}',
    taskIdField: 'id',
    statusField: 'status',
    resultField: 'output.0',
    firstFrameField: 'promptImage',
    authHeader: (k) => ({ Authorization: `Bearer ${k}`, 'X-Runway-Version': '2024-11-06' }),
    baseStyle: 'raw'
  },
  veo: {
    submitPath: '/v1beta/models/veo-3:predictLongRunning',
    pollPath: '/v1beta/{taskId}',
    taskIdField: 'name',
    statusField: 'done',
    resultField: 'response.generateVideoResponse.generatedSamples.0.uri',
    firstFrameField: 'instances.0.image',
    authHeader: (k) => ({ 'x-goog-api-key': k }),
    baseStyle: 'raw'
  },
  sora: {
    submitPath: '/v1/videos',
    pollPath: '/v1/videos/{taskId}',
    taskIdField: 'id',
    statusField: 'status',
    resultField: 'id',
    firstFrameField: 'input_reference',
    authHeader: (k) => ({ Authorization: `Bearer ${k}` }),
    baseStyle: 'openai'
  },
  wan: {
    submitPath: '/api/v1/services/aigc/video-generation/video-synthesis',
    pollPath: '/api/v1/services/aigc/video-generation/video-synthesis/{taskId}',
    taskIdField: 'output.task_id',
    statusField: 'output.task_status',
    resultField: 'output.video_url',
    firstFrameField: 'input.img_url',
    authHeader: (k) => ({ Authorization: `Bearer ${k}`, 'X-DashScope-Async': 'enable' }),
    baseStyle: 'raw'
  },
  vidu: {
    submitPath: '/v1/video-generation',
    pollPath: '/v1/video-generation/{taskId}',
    taskIdField: 'task_id',
    statusField: 'state',
    resultField: 'creations.0.url',
    firstFrameField: 'images.0',
    authHeader: (k) => ({ Token: k }),
    baseStyle: 'raw'
  }
}

export function videoVendorSpec(preset: VideoVendorPreset | undefined): VideoVendorSpec | null {
  return preset && preset !== 'custom' ? VIDEO_VENDOR_PRESETS[preset] ?? null : null
}

export interface ResolvedVideoProtocol {
  model: string
  submitPath: string
  pollPath: string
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
}

export function resolveVideoProtocol(
  channel: ImageGenChannel
): ResolvedVideoProtocol | null {
  const v: ImageVideoProtocol | undefined = channel.video
  if (!v?.enabled) return null
  const spec = videoVendorSpec(v.preset)
  return {
    model: (v.model || channel.model || '').trim(),
    submitPath: v.submitPath?.trim() || spec?.submitPath || '/videos',
    pollPath: v.pollPath?.trim() || spec?.pollPath || '/videos/{taskId}',
    taskIdField: v.taskIdField?.trim() || spec?.taskIdField || 'id',
    statusField: v.statusField?.trim() || spec?.statusField || 'status',
    resultField: v.resultField?.trim() || spec?.resultField || 'video_url',
    firstFrameField: v.firstFrameField?.trim() || spec?.firstFrameField || 'image',
    lastFrameField: v.lastFrameField?.trim() || undefined,
    durationField: v.durationField?.trim() || undefined,
    ratioField: v.ratioField?.trim() || undefined,
    resolutionField: v.resolutionField?.trim() || undefined,
    preset: v.preset,
    baseStyle: spec?.baseStyle ?? 'openai'
  }
}

/** 按点号路径写值（数组下标用数字段），供厂商预设的嵌套请求体字段使用 */
export function setByPath(obj: Record<string, unknown>, path: string, value: unknown): void {
  const segs = path.split('.').filter(Boolean)
  if (segs.length === 0) return
  let holder: Record<string, unknown> | unknown[] = obj
  for (let i = 0; i < segs.length - 1; i++) {
    const seg = segs[i]
    const nextSeg = segs[i + 1]
    if (Array.isArray(holder)) {
      const idx = Number(seg)
      const existing = holder[idx]
      if (existing && typeof existing === 'object') {
        holder = existing as Record<string, unknown> | unknown[]
      } else {
        const created: unknown = /^\d+$/.test(nextSeg) ? [] : {}
        holder[idx] = created
        holder = created as Record<string, unknown> | unknown[]
      }
    } else {
      const existing = holder[seg]
      if (existing && typeof existing === 'object') {
        holder = existing as Record<string, unknown> | unknown[]
      } else {
        const created: unknown = /^\d+$/.test(nextSeg) ? [] : {}
        holder[seg] = created
        holder = created as Record<string, unknown> | unknown[]
      }
    }
  }
  const last = segs[segs.length - 1]
  if (Array.isArray(holder)) {
    const idx = Number(last)
    if (Number.isInteger(idx) && idx >= 0) holder[idx] = value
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
    if (Array.isArray(cur)) {
      const idx = Number(seg)
      if (!Number.isInteger(idx)) return undefined
      cur = cur[idx]
    } else if (typeof cur === 'object') {
      cur = (cur as Record<string, unknown>)[seg]
    } else {
      return undefined
    }
  }
  return cur
}

export function buildVideoSubmitBody(input: {
  proto: ResolvedVideoProtocol
  prompt: string
  firstFrameDataUrl?: string
  lastFrameDataUrl?: string
  duration?: number
  ratio?: string
  resolution?: string
}): Record<string, unknown> {
  const body: Record<string, unknown> = {
    model: input.proto.model,
    prompt: input.prompt
  }
  if (input.firstFrameDataUrl) {
    if (input.proto.firstFrameField.includes('.')) {
      setByPath(body, input.proto.firstFrameField, input.firstFrameDataUrl)
    } else {
      body[input.proto.firstFrameField] = input.firstFrameDataUrl
    }
  }
  if (input.lastFrameDataUrl && input.proto.lastFrameField) {
    if (input.proto.lastFrameField.includes('.')) {
      setByPath(body, input.proto.lastFrameField, input.lastFrameDataUrl)
    } else {
      body[input.proto.lastFrameField] = input.lastFrameDataUrl
    }
  }
  if (input.duration && input.proto.durationField) body[input.proto.durationField] = input.duration
  if (input.ratio && input.proto.ratioField) body[input.proto.ratioField] = input.ratio
  if (input.resolution && input.proto.resolutionField) body[input.proto.resolutionField] = input.resolution
  return body
}

export function buildPollUrl(baseUrl: string, proto: ResolvedVideoProtocol, taskId: string): string {
  const path = proto.pollPath.includes('{taskId}')
    ? proto.pollPath.replace('{taskId}', encodeURIComponent(taskId))
    : `${proto.pollPath.replace(/\/+$/, '')}/${encodeURIComponent(taskId)}`
  // 轮询端点也可能是绝对 URL（与 buildSubmitUrl 同口径）
  if (/^https?:\/\//i.test(path)) return path
  return `${baseUrl}${path.startsWith('/') ? '' : '/'}${path}`
}

/** 提交端点拼接：绝对 URL 直接用，相对路径补斜杠（与 buildPollUrl 同口径） */
function buildSubmitUrl(baseUrl: string, proto: ResolvedVideoProtocol): string {
  if (/^https?:\/\//i.test(proto.submitPath)) return proto.submitPath
  const base = baseUrl.replace(/\/+$/, '')
  return base + (proto.submitPath.startsWith('/') ? proto.submitPath : `/${proto.submitPath}`)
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
const SUCCESS_STATUSES = new Set(['succeeded', 'success', 'completed', 'complete', 'done'])
const FAILED_STATUSES = new Set(['failed', 'failure', 'error', 'cancelled', 'canceled', 'expired', 'timeout', 'rejected'])
const DEFAULT_MAX_VIDEO_DOWNLOAD_BYTES = 512 * 1024 * 1024
// 单请求超时（提交/轮询/下载各自独立计时，总时长仍由 timeoutMs 控制）
const VIDEO_REQUEST_TIMEOUT_MS = 60_000

export function parseVideoPoll(json: unknown, proto: ResolvedVideoProtocol): VideoTaskState {
  const rawStatus = getByPath(json, proto.statusField)
  // 数字状态码与布尔：常见于国内厂商，字符串化后映射
  const status = typeof rawStatus === 'string'
    ? rawStatus.trim().toLowerCase()
    : typeof rawStatus === 'number'
      ? String(rawStatus)
      : typeof rawStatus === 'boolean'
        ? (rawStatus ? 'succeeded' : 'pending')
        : ''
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
    return { state: 'failed', message: `任务已完成但结果字段 ${proto.resultField} 未取到视频地址` }
  }
  if (status && PENDING_STATUSES.has(status)) return { state: 'pending', rawStatus: status }
  // 状态字段缺失/为空时：若结果地址已出现也算成功（部分接口无状态字段、直接给结果）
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
    const t = setTimeout(resolve, ms)
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(t)
        reject(new Error('操作已取消'))
      },
      { once: true }
    )
  })

export async function runVideoGeneration(params: {
  channel: ImageGenChannel
  prompt: string
  firstFrameDataUrl?: string
  lastFrameDataUrl?: string
  duration?: number
  ratio?: string
  resolution?: string
  signal: AbortSignal
  deps?: VideoRunDeps
}): Promise<{ buf: Buffer; model: string }> {
  const { channel, prompt, signal } = params
  const proto = resolveVideoProtocol(channel)
  if (!proto) throw new Error(`渠道「${channel.name}」未启用视频协议`)
  if (!proto.model) throw new Error(`渠道「${channel.name}」未配置视频模型`)
  const fetchFn = params.deps?.fetchFn ?? fetch
  const sleep = params.deps?.sleep ?? defaultSleep
  const pollIntervalMs = params.deps?.pollIntervalMs ?? 5000
  const timeoutMs = params.deps?.timeoutMs ?? 600_000
  // 预设渠道路径自带版本段，不能强制追加 /v1（否则 .../v1/v1/videos）
  const baseUrl =
    proto.baseStyle === 'raw' ? channel.baseUrl.trim() || 'https://api.klingai.com' : normalizeOpenAiBaseUrl(channel.baseUrl)
  const spec = videoVendorSpec(proto.preset)
  const headers = {
    'Content-Type': 'application/json',
    ...(spec ? spec.authHeader(channel.apiKey) : { Authorization: `Bearer ${channel.apiKey}` })
  }

  const submitResp = await fetchFn(buildSubmitUrl(baseUrl, proto), {
    method: 'POST',
    headers,
    body: JSON.stringify(
      buildVideoSubmitBody({
        proto,
        prompt,
        firstFrameDataUrl: params.firstFrameDataUrl,
        lastFrameDataUrl: params.lastFrameDataUrl,
        duration: params.duration,
        ratio: params.ratio,
        resolution: params.resolution
      })
    ),
    signal: withRequestTimeout(signal, VIDEO_REQUEST_TIMEOUT_MS)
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

  const deadline = Date.now() + timeoutMs
  for (;;) {
    if (signal.aborted) throw new Error('操作已取消')
    if (Date.now() > deadline) {
      throw new Error(`视频任务轮询超时（${Math.round(timeoutMs / 1000)} 秒未完成，任务 id ${taskId}）`)
    }
    await sleep(pollIntervalMs, signal)
    const pollResp = await fetchFn(buildPollUrl(baseUrl, proto, taskId), {
      method: 'GET',
      headers,
      signal: withRequestTimeout(signal, VIDEO_REQUEST_TIMEOUT_MS)
    })
    if (!pollResp.ok) {
      const text = (await pollResp.text().catch(() => '')).slice(0, 220)
      throw new Error(`视频任务轮询失败：HTTP ${pollResp.status}${text ? `：${text}` : ''}`)
    }
    const pollJson: unknown = await pollResp.json().catch(() => null)
    const state = parseVideoPoll(pollJson, proto)
    if (state.state === 'failed') throw new Error(state.message)
    if (state.state === 'success') {
      // SSRF 防护 + 禁重定向 + 大小上限 + 单请求超时；渠道自身 baseUrl 主机（本地
      // ComfyUI 图床等）按可信来源放行
      assertSafeResultUrlForChannel(state.url, baseUrl)
      const dl = await fetchFn(state.url, {
        signal: withRequestTimeout(signal, VIDEO_REQUEST_TIMEOUT_MS),
        redirect: 'error'
      })
      if (!dl.ok) throw new Error(`下载生成的视频失败：HTTP ${dl.status}`)
      const buf = await readLimitedBuffer(dl, DEFAULT_MAX_VIDEO_DOWNLOAD_BYTES)
      return { buf, model: proto.model }
    }
  }
}
