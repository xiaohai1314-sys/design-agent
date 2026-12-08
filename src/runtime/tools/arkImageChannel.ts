import { readFileSync } from 'node:fs'
import { extname } from 'node:path'
import type { ImageGenChannel } from '@shared/protocol'

/**
 * 火山方舟（Doubao Seedream）生图渠道。
 *
 * 与 OpenAI 兼容层的关键差异：
 * - 端点是 {base}/images/generations，没有 /images/edits；图生图同样走 generations，参考图放 image 字段；
 * - image 接受字符串或数组（最多 10 张），元素可以是 https URL 或 data:image/...;base64,...；
 * - size 用 1K / 2K / 4K 档位或显式 WxH；watermark 默认 true，交付图必须显式关掉。
 */

export const ARK_DEFAULT_BASE_URL = 'https://ark.cn-beijing.volces.com/api/v3'
export const ARK_DEFAULT_MODEL = 'doubao-seedream-5-5-261028'
export const ARK_MAX_REF_IMAGES = 10
const ARK_TIMEOUT_MS = 180000
const ARK_DOWNLOAD_TIMEOUT_MS = 60000

export function normalizeArkBaseUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim().replace(/\/+$/, '')
  if (!trimmed) return ARK_DEFAULT_BASE_URL
  return trimmed.replace(/\/images\/generations$/i, '')
}

export function arkMimeForExt(p: string): string {
  const ext = extname(p).toLowerCase()
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg'
  if (ext === '.webp') return 'image/webp'
  if (ext === '.bmp') return 'image/bmp'
  if (ext === '.gif') return 'image/gif'
  return 'image/png'
}

export function toArkImageInput(path: string): string {
  return `data:${arkMimeForExt(path)};base64,${readFileSync(path).toString('base64')}`
}

/** Seedream 只认档位或显式 WxH；OpenAI 风格的 1024x1024 原样透传 */
export function normalizeArkSize(size?: string): string {
  const s = (size || '').trim()
  if (!s) return '2K'
  if (/^auto$/i.test(s)) return 'auto'
  if (/^(1k|2k|4k)$/i.test(s)) return s.toUpperCase()
  if (/^\d+x\d+$/i.test(s)) return s
  return '2K'
}

function withTimeout(parentSignal: AbortSignal, timeoutMs: number): AbortSignal {
  const timeoutSignal = AbortSignal.timeout(timeoutMs)
  if (typeof AbortSignal.any === 'function') {
    return AbortSignal.any([parentSignal, timeoutSignal])
  }
  const ac = new AbortController()
  const onAbort = (): void => ac.abort(parentSignal.reason)
  if (parentSignal.aborted) ac.abort(parentSignal.reason)
  else parentSignal.addEventListener('abort', onAbort, { once: true })
  timeoutSignal.addEventListener('abort', () => ac.abort(timeoutSignal.reason), { once: true })
  return ac.signal
}

function describeFetchError(err: unknown, parentSignal: AbortSignal, timeoutMs: number): string {
  if (parentSignal.aborted) return '操作已取消'
  const name = (err as { name?: string })?.name ?? ''
  if (name === 'TimeoutError' || name === 'AbortError') {
    return `方舟生图接口请求超时（等待超过 ${timeoutMs / 1000} 秒未响应）`
  }
  return err instanceof Error ? err.message : String(err)
}

export interface ArkImageRequest {
  kind: 'generate' | 'edit'
  prompt: string
  /** 参考图本地路径，按语义顺序传入（结构基准 → 深度图 → 材质参考） */
  refPaths?: string[]
  size?: string
  /** 随机种子（方舟 Seedream 支持，便于复现） */
  seed?: number
}

export async function runImageOnArkChannel(params: {
  channel: ImageGenChannel
  req: ArkImageRequest
  signal: AbortSignal
  fallbackDefaultSize?: string
}): Promise<{ buf: Buffer; model: string }> {
  const { channel, req, signal } = params
  const baseUrl = normalizeArkBaseUrl(channel.baseUrl)
  const model = (
    req.kind === 'edit'
      ? channel.editModel || channel.model || ARK_DEFAULT_MODEL
      : channel.model || ARK_DEFAULT_MODEL
  ).trim()

  const refPaths = req.refPaths ?? []
  const limit = Math.min(
    channel.maxRefImages && channel.maxRefImages > 0 ? channel.maxRefImages : ARK_MAX_REF_IMAGES,
    ARK_MAX_REF_IMAGES
  )
  const inputs = refPaths.slice(0, limit).map(toArkImageInput)

  const body: Record<string, unknown> = {
    model,
    prompt: req.prompt,
    size: normalizeArkSize(req.size || channel.defaultSize || params.fallbackDefaultSize),
    output_format: 'png',
    response_format: 'b64_json',
    // 方舟默认加水印，交付图必须关掉
    watermark: false,
    ...(req.seed !== undefined ? { seed: req.seed } : {})
  }
  if (inputs.length === 1) body.image = inputs[0]
  else if (inputs.length > 1) body.image = inputs

  let resp: Response
  try {
    resp = await fetch(`${baseUrl}/images/generations`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${channel.apiKey}`
      },
      body: JSON.stringify(body),
      signal: withTimeout(signal, ARK_TIMEOUT_MS)
    })
  } catch (err) {
    if (signal.aborted) throw err
    throw new Error(describeFetchError(err, signal, ARK_TIMEOUT_MS))
  }

  if (!resp.ok) {
    const detail = (await resp.text().catch(() => '')).slice(0, 220)
    throw new Error(`方舟生图接口返回 HTTP ${resp.status}${detail ? `：${detail}` : ''}`)
  }

  const json = (await resp.json()) as {
    data?: Array<{ b64_json?: string; url?: string }>
    error?: { message?: string }
  }
  if (json.error?.message) throw new Error(`方舟生图失败：${json.error.message}`)

  const first = json.data?.[0]
  if (!first) throw new Error('方舟生图接口未返回图片数据')
  if (first.b64_json) return { buf: Buffer.from(first.b64_json, 'base64'), model }
  if (first.url) {
    let dl: Response
    try {
      dl = await fetch(first.url, { signal: withTimeout(signal, ARK_DOWNLOAD_TIMEOUT_MS) })
    } catch (err) {
      if (signal.aborted) throw err
      throw new Error(describeFetchError(err, signal, ARK_DOWNLOAD_TIMEOUT_MS))
    }
    if (!dl.ok) throw new Error(`下载方舟生成图片失败：HTTP ${dl.status}`)
    return { buf: Buffer.from(await dl.arrayBuffer()), model }
  }
  throw new Error('方舟生图接口未返回可用图片')
}
