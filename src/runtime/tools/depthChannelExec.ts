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
const DEFAULT_MAX_DEPTH_DOWNLOAD_BYTES = 64 * 1024 * 1024

export interface ResolvedDepthProtocol {
  model: string
  submitPath: string
  imageField: string
  resultField: string
}

export function resolveDepthProtocol(
  depth: DepthEstimationProtocol | undefined,
  channelModel: string
): ResolvedDepthProtocol | null {
  if (!depth || depth.enabled !== true) return null
  return {
    model: depth.model?.trim() || channelModel,
    submitPath: depth.submitPath?.trim() || '/depth',
    imageField: depth.imageField?.trim() || 'image',
    resultField: depth.resultField?.trim() || 'depth_image'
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

/** 跑一次深度估计，返回深度图字节；任何一步失败抛带原因的 Error（由工具层汇总降级） */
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
  const res = await fetchImpl(joinUrl(params.baseUrl, params.proto.submitPath), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(params.apiKey ? { Authorization: `Bearer ${params.apiKey}` } : {})
    },
    body: JSON.stringify(buildDepthSubmitBody({ proto: params.proto, imageDataUrl: params.imageDataUrl })),
    signal: withRequestTimeout(params.signal ?? new AbortController().signal, DEPTH_REQUEST_TIMEOUT_MS),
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
  const parsed = parseDepthResult(json, params.proto)
  if (parsed.kind === 'url') {
    assertSafeResultUrlForChannel(parsed.url, params.baseUrl)
    const imgRes = await fetchImpl(parsed.url, {
      signal: withRequestTimeout(params.signal ?? new AbortController().signal, DEPTH_REQUEST_TIMEOUT_MS),
      redirect: 'error'
    })
    if (!imgRes.ok) throw new Error(`深度图下载失败（${imgRes.status}）`)
    return new Uint8Array(await readLimitedBuffer(imgRes, DEFAULT_MAX_DEPTH_DOWNLOAD_BYTES))
  }
  if (parsed.kind === 'base64') {
    return new Uint8Array(Buffer.from(parsed.base64, 'base64'))
  }
  throw new Error(`深度服务响应里没找到深度图字段「${params.proto.resultField}」`)
}
