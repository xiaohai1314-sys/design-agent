/**
 * 深度估计通道执行（建模真实度第 3 项）：把渠道 depth 协议（相对路径 +
 * 字段名，见 @shared/modelingTypes 的 DepthEstimationProtocol）解析成一次
 * 同步请求。纯逻辑（resolve / buildBody / parse）与 IO（fetch 注入）分离，
 * 范式同 videoChannelExec.ts。
 *
 * 协议：POST <baseUrl><submitPath>，JSON 体 { model, <imageField>: dataURL }；
 * 结果取法按顺序试：① 响应本身是图片（Content-Type image/*）→ 直接用响应体；
 * ② 按 resultField 点号路径取字符串 → http(s) 链接下载 / base64 解码；
 * ③ 取不到 → 报错（不猜、不假装成功）。
 */
import type { DepthEstimationProtocol } from '../../shared/modelingTypes'
import { getByPath } from './videoChannelExec'
import { assertSafeResultUrlForChannel, readLimitedBuffer } from './resultDownloadGuard'
import { withRequestTimeout } from './imageChannelExec'

const DEPTH_REQUEST_TIMEOUT_MS = 60_000
const DEPTH_POLL_TIMEOUT_MS = 600_000
const DEPTH_SUCCESS_STATUSES = new Set(['succeeded', 'succeed', 'success', 'completed', 'complete', 'done'])
const DEPTH_FAILED_STATUSES = new Set(['failed', 'failure', 'error', 'cancelled', 'canceled', 'expired', 'timeout'])
const DEFAULT_MAX_DEPTH_DOWNLOAD_BYTES = 64 * 1024 * 1024

export interface ResolvedDepthProtocol {
  model: string
  submitPath: string
  imageField: string
  resultField: string
  /** 异步模式：提交只返回任务 id，需轮询取图 */
  async: boolean
  pollPath?: string
  taskIdField?: string
  statusField: string
  pollIntervalMs: number
}

export function resolveDepthProtocol(
  depth: DepthEstimationProtocol | undefined,
  channelModel: string
): ResolvedDepthProtocol | null {
  if (!depth || depth.enabled !== true) return null
  const pollPath = depth.pollPath?.trim() || undefined
  const taskIdField = depth.taskIdField?.trim() || undefined
  return {
    model: depth.model?.trim() || channelModel,
    submitPath: depth.submitPath?.trim() || '/depth',
    imageField: depth.imageField?.trim() || 'image',
    resultField: depth.resultField?.trim() || 'depth_image',
    // 两者同时配置才进异步模式，避免只填一半时误判
    async: Boolean(pollPath && taskIdField),
    pollPath,
    taskIdField,
    statusField: depth.statusField?.trim() || 'status',
    pollIntervalMs: Math.max(500, depth.pollIntervalMs ?? 3000)
  }
}

export function buildDepthSubmitBody(input: {
  proto: ResolvedDepthProtocol
  imageDataUrl: string
}): Record<string, unknown> {
  const body: Record<string, unknown> = { [input.proto.imageField]: input.imageDataUrl }
  if (input.proto.model) body.model = input.proto.model
  return body
}

export type DepthResult =
  | { kind: 'url'; url: string }
  | { kind: 'base64'; base64: string }
  | { kind: 'none' }

/** 从 JSON 响应里按 resultField 取深度图（URL 或 base64）；响应是图片字节时由 run 层处理 */
export function parseDepthResult(json: unknown, proto: ResolvedDepthProtocol): DepthResult {
  const value = getByPath(json, proto.resultField)
  if (typeof value !== 'string' || !value.trim()) return { kind: 'none' }
  const text = value.trim()
  if (/^https?:\/\//i.test(text)) return { kind: 'url', url: text }
  const base64 = text.startsWith('data:')
    ? (text.split(',', 2)[1] ?? '')
    : text.replace(/\s+/g, '')
  // base64 深度图通常几十 KB 起；太短的字符串多半是报错文案，不当图用
  if (base64.length >= 128 && /^[A-Za-z0-9+/=]+$/.test(base64)) {
    return { kind: 'base64', base64 }
  }
  return { kind: 'none' }
}

export interface DepthRunDeps {
  fetchImpl?: typeof fetch
}

function joinUrl(baseUrl: string, path: string): string {
  if (/^https?:\/\//i.test(path)) {
    // 绝对端点必须与 baseUrl 同源：防用户把 submitPath 改成第三方地址后 API Key 被写进其 Header
    const target = new URL(path)
    const base = new URL(baseUrl)
    if (target.origin !== base.origin) {
      throw new Error(`深度服务端点与 baseUrl 不同源，已拒绝：${path.slice(0, 120)}`)
    }
    return target.toString()
  }
  const base = baseUrl.replace(/\/+$/, '')
  return base + (path.startsWith('/') ? path : `/${path}`)
}

async function readErrorText(res: Response): Promise<string> {
  try {
    return (await res.text()).slice(0, 300)
  } catch {
    return ''
  }
}

/** 深度图字节落地：URL 下载（含同源与体积守卫）/ base64 解码 */
async function toDepthBytes(
  parsed: DepthResult,
  proto: ResolvedDepthProtocol,
  baseUrl: string,
  fetchImpl: typeof fetch,
  signal: AbortSignal
): Promise<Uint8Array> {
  if (parsed.kind === 'url') {
    assertSafeResultUrlForChannel(parsed.url, baseUrl)
    const imgRes = await fetchImpl(parsed.url, {
      signal: withRequestTimeout(signal, DEPTH_REQUEST_TIMEOUT_MS),
      redirect: 'error'
    })
    if (!imgRes.ok) throw new Error(`深度图下载失败（${imgRes.status}）`)
    return new Uint8Array(await readLimitedBuffer(imgRes, DEFAULT_MAX_DEPTH_DOWNLOAD_BYTES))
  }
  if (parsed.kind === 'base64') return new Uint8Array(Buffer.from(parsed.base64, 'base64'))
  throw new Error(`深度服务响应里没找到深度图字段「${proto.resultField}」`)
}

function sleepWithSignal(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new Error('操作已取消'))
      return
    }
    const timer = setTimeout(resolve, ms)
    signal.addEventListener(
      'abort',
      () => {
        clearTimeout(timer)
        reject(new Error('操作已取消'))
      },
      { once: true }
    )
  })
}

/**
 * 跑一次深度估计，返回深度图字节；任何一步失败抛带原因的 Error（由工具层汇总降级）。
 * 两种模式：
 * - 同步（默认）：POST 直接返回深度图或结果字段；
 * - 异步（协议配了 pollPath + taskIdField）：POST 拿任务 id → 轮询到完成 → 取深度图。
 */
export async function runDepthEstimation(
  params: {
    baseUrl: string
    apiKey: string
    proto: ResolvedDepthProtocol
    imageDataUrl: string
    signal?: AbortSignal
  },
  deps: DepthRunDeps = {}
): Promise<Uint8Array> {
  const fetchImpl = deps.fetchImpl ?? fetch
  const signal = params.signal ?? new AbortController().signal
  const authHeaders: Record<string, string> = params.apiKey
    ? { Authorization: `Bearer ${params.apiKey}` }
    : {}
  const res = await fetchImpl(joinUrl(params.baseUrl, params.proto.submitPath), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...authHeaders },
    body: JSON.stringify(buildDepthSubmitBody({ proto: params.proto, imageDataUrl: params.imageDataUrl })),
    signal: withRequestTimeout(signal, DEPTH_REQUEST_TIMEOUT_MS),
    redirect: 'error'
  })
  if (!res.ok) {
    throw new Error(`深度服务返回 ${res.status}：${await readErrorText(res)}`)
  }
  const contentType = res.headers.get('content-type') ?? ''
  if (contentType.startsWith('image/')) {
    // 直出图片也要限量：错误响应可能伪装成 image/* 超大字节流
    return new Uint8Array(await readLimitedBuffer(res, DEFAULT_MAX_DEPTH_DOWNLOAD_BYTES))
  }
  let json: unknown
  try {
    json = await res.json()
  } catch {
    throw new Error('深度服务响应不是图片也不是 JSON，无法解析')
  }
  if (!params.proto.async) {
    return toDepthBytes(parseDepthResult(json, params.proto), params.proto, params.baseUrl, fetchImpl, signal)
  }

  const taskIdRaw = getByPath(json, params.proto.taskIdField ?? '')
  const taskId = typeof taskIdRaw === 'string' || typeof taskIdRaw === 'number' ? String(taskIdRaw) : ''
  if (!taskId) {
    throw new Error(
      `深度任务提交响应里没找到任务 id（字段路径 ${params.proto.taskIdField}），请在渠道深度协议里核对 taskIdField`
    )
  }
  const deadline = Date.now() + DEPTH_POLL_TIMEOUT_MS
  for (;;) {
    if (signal.aborted) throw new Error('操作已取消')
    if (Date.now() > deadline) {
      throw new Error(`深度任务轮询超时（${Math.round(DEPTH_POLL_TIMEOUT_MS / 1000)} 秒未完成，任务 id ${taskId}）`)
    }
    await sleepWithSignal(params.proto.pollIntervalMs, signal)
    const pollUrl = joinUrl(
      params.baseUrl,
      (params.proto.pollPath ?? '').replace('{taskId}', encodeURIComponent(taskId))
    )
    const pollRes = await fetchImpl(pollUrl, {
      method: 'GET',
      headers: authHeaders,
      signal: withRequestTimeout(signal, DEPTH_REQUEST_TIMEOUT_MS),
      redirect: 'error'
    })
    if (!pollRes.ok) {
      throw new Error(`深度任务轮询失败：HTTP ${pollRes.status}：${await readErrorText(pollRes)}`)
    }
    const pollJson: unknown = await pollRes.json().catch(() => null)
    const statusRaw = getByPath(pollJson, params.proto.statusField)
    const status = typeof statusRaw === 'string' ? statusRaw.toLowerCase() : ''
    if (DEPTH_FAILED_STATUSES.has(status)) {
      throw new Error(`深度任务失败（status=${status}，任务 id ${taskId}）`)
    }
    if (DEPTH_SUCCESS_STATUSES.has(status)) {
      const parsed = parseDepthResult(pollJson, params.proto)
      if (parsed.kind === 'none') {
        throw new Error(`深度任务已完成但结果字段「${params.proto.resultField}」未取到深度图（任务 id ${taskId}）`)
      }
      return toDepthBytes(parsed, params.proto, params.baseUrl, fetchImpl, signal)
    }
    // 状态字段缺失或不在已知集合：只要结果字段已就绪就直接取（兼容不回状态的服务）
    const maybe = parseDepthResult(pollJson, params.proto)
    if (maybe.kind !== 'none') {
      return toDepthBytes(maybe, params.proto, params.baseUrl, fetchImpl, signal)
    }
  }
}
