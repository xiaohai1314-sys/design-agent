import { readFileSync } from 'node:fs'
import { basename, extname } from 'node:path'
import type { ImageGenChannel } from '@shared/protocol'
import { channelRefCapacity } from '@shared/imageChannels'
import { runImageOnArkChannel } from './arkImageChannel'
import { runImageOnComfyChannel } from './comfyImageChannel'
import { compressImageUnderLimit } from './imageResize'
import { extFromImageMagic } from './imageMagic'

/**
 * 单个生图渠道的实际出图执行（协议顺序、端点兜底、响应解析）。
 * 从 imageTools.ts 抽出为共享模块：运行时生图工具与设置页「渠道连通性测试」
 * （主进程 imageChannelTestService）共用同一条调用路径，避免两套协议逻辑漂移。
 */

export function mimeForExt(p: string): string {
  const ext = extname(p).toLowerCase()
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg'
  if (ext === '.webp') return 'image/webp'
  return 'image/png'
}

export function normalizeOpenAiBaseUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim().replace(/\/+$/, '').replace(/\/images\/(generations|edits)$/i, '')
  if (!trimmed) return 'https://api.openai.com/v1'
  // 已带版本段（/v1、/v1beta、/v1beta/openai、/v1/...）就不要再加 /v1，
  // 否则 Gemini 兼容层 .../v1beta/openai 会被拼成 .../v1beta/openai/v1
  if (/\/v\d+(?:beta)?(?:\/openai)?$/i.test(trimmed) || /\/v\d+\//i.test(trimmed)) return trimmed
  return `${trimmed}/v1`
}

export function withRequestTimeout(parentSignal: AbortSignal, timeoutMs: number): AbortSignal {
  const timeoutSignal = AbortSignal.timeout(timeoutMs)
  if (typeof AbortSignal.any === 'function') {
    return AbortSignal.any([parentSignal, timeoutSignal])
  }
  const ac = new AbortController()
  const onParentAbort = (): void => ac.abort(parentSignal.reason)
  const onTimeoutAbort = (): void => ac.abort(timeoutSignal.reason)
  if (parentSignal.aborted) ac.abort(parentSignal.reason)
  else {
    parentSignal.addEventListener('abort', onParentAbort, { once: true })
    timeoutSignal.addEventListener('abort', onTimeoutAbort, { once: true })
  }
  return ac.signal
}

// Gemini / Nano-Banana 类中转生图模型通常原生走 /chat/completions，先走对话生图可省去 /images/* 60s 无效等待与重连超时
export const CHAT_IMAGE_FIRST_RE = /(gemini-|nano-?banana|banana)/i
// OpenAI 系生图模型（gpt-image / dall-e）只在 /images/* 暴露：拿它去请求 /chat/completions 必然 400，
// 兜底只会多一次无效请求并把报错搅浑（"This model is not supported on the Chat Completions endpoint"）
export const IMAGE_ONLY_MODEL_RE = /(gpt-image|dall-e)/i
export const IMAGE_REQUEST_TIMEOUT_MS = 90000

export function formatFetchError(err: unknown, parentSignal: AbortSignal, timeoutSec: number): string {
  if (parentSignal.aborted) return '操作已取消'
  const name = (err as { name?: string })?.name ?? ''
  if (name === 'TimeoutError' || name === 'AbortError') {
    return `生图接口请求超时（等待超过 ${timeoutSec} 秒未响应）`
  }
  return err instanceof Error ? err.message : String(err)
}

/** 解码并校验魔数：HTTP 200 错误页/空响应在此抛错，以便 runImageOnChannel 触发多渠道降级 */
export async function decodeImagePayload(params: {
  dataUrlOrUrl?: string
  b64?: string
  signal: AbortSignal
}): Promise<Buffer> {
  const buf = await decodeImagePayloadRaw(params)
  if (!extFromImageMagic(buf)) {
    throw new Error('生图渠道返回的不是有效图片（可能是错误页或空响应）')
  }
  return buf
}

async function decodeImagePayloadRaw(params: {
  dataUrlOrUrl?: string
  b64?: string
  signal: AbortSignal
}): Promise<Buffer> {
  if (params.b64) return Buffer.from(params.b64, 'base64')
  const val = (params.dataUrlOrUrl || '').trim()
  if (!val) throw new Error('响应中未包含有效图片数据')
  const dataMatch = /^data:image\/[a-zA-Z0-9+.-]+;base64,(.+)$/s.exec(val)
  if (dataMatch) return Buffer.from(dataMatch[1], 'base64')
  const resp = await fetch(val, { signal: withRequestTimeout(params.signal, 45000) })
  if (!resp.ok) throw new Error(`下载生成的图片失败：HTTP ${resp.status}`)
  return Buffer.from(await resp.arrayBuffer())
}

export async function tryChatCompletionsImageFallback(params: {
  baseUrl: string
  apiKey: string
  model: string
  prompt: string
  refPaths?: string[]
  /** 画幅尺寸：支持 chat 出图的渠道（如 Gemini 兼容层）会读取它，不能静默丢弃 */
  size?: string
  signal: AbortSignal
  /** 失败原因回调：把 401/429/审核拒绝等真实错误带回调用方，不再静默吞掉 */
  onError?: (message: string) => void
}): Promise<Buffer | null> {
  const endpoint = `${params.baseUrl}/chat/completions`
  const refs = (params.refPaths ?? []).filter(Boolean)
  const userContent: unknown =
    refs.length > 0
      ? [
          { type: 'text', text: params.prompt },
          ...refs.map((p) => ({
            type: 'image_url',
            image_url: { url: refFileToDataUrl(p) }
          }))
        ]
      : params.prompt

  let resp: Response
  try {
    resp = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${params.apiKey}`
      },
      body: JSON.stringify({
        model: params.model,
        messages: [{ role: 'user', content: userContent }],
        ...(params.size ? { size: params.size } : {})
      }),
      signal: withRequestTimeout(params.signal, IMAGE_REQUEST_TIMEOUT_MS)
    })
  } catch (err) {
    if (params.signal.aborted) throw err
    params.onError?.(formatFetchError(err, params.signal, IMAGE_REQUEST_TIMEOUT_MS / 1000))
    return null
  }
  if (!resp.ok) {
    const body = (await resp.text().catch(() => '')).slice(0, 220)
    params.onError?.(`HTTP ${resp.status}${body ? `：${body}` : ''}`)
    return null
  }

  const json = (await resp.json()) as {
    choices?: Array<{
      message?: {
        content?: string | Array<{ type?: string; image_url?: { url?: string }; text?: string }>
        images?: Array<{ image_url?: { url?: string }; b64_json?: string; url?: string }>
      }
    }>
  }
  const msg = json.choices?.[0]?.message
  if (!msg) return null

  const attachedImg = msg.images?.[0]
  if (attachedImg?.b64_json || attachedImg?.url || attachedImg?.image_url?.url) {
    return decodeImagePayload({
      b64: attachedImg.b64_json,
      dataUrlOrUrl: attachedImg.url || attachedImg.image_url?.url,
      signal: params.signal
    })
  }

  if (Array.isArray(msg.content)) {
    for (const part of msg.content) {
      if (part?.type === 'image_url' && part.image_url?.url) {
        return decodeImagePayload({ dataUrlOrUrl: part.image_url.url, signal: params.signal })
      }
    }
  }

  const text =
    typeof msg.content === 'string'
      ? msg.content
      : Array.isArray(msg.content)
        ? msg.content.map((p) => p?.text || '').join('\n')
        : ''

  const dataUriMatch = /data:image\/[a-zA-Z0-9+.-]+;base64,[A-Za-z0-9+/=]+/.exec(text)
  if (dataUriMatch) {
    return decodeImagePayload({ dataUrlOrUrl: dataUriMatch[0], signal: params.signal })
  }
  const mdUrlMatch = /!\[[^\]]*\]\((https?:\/\/[^)\s]+)\)/.exec(text)
  if (mdUrlMatch) {
    return decodeImagePayload({ dataUrlOrUrl: mdUrlMatch[1], signal: params.signal })
  }
  params.onError?.('chat 接口返回了文本但没有图片（可能触发了审核拒绝或该模型不支持在对话里出图）')
  return null
}

export interface ImageRunRequest {
  kind: 'generate' | 'edit'
  prompt: string
  /** 单参考图（兼容旧调用方） */
  refPath?: string
  /** 多参考图，按语义顺序传入；设置后优先于 refPath */
  refPaths?: string[]
  fileBuf?: Buffer
  /**
   * 局部重绘的选区 mask（PNG：透明区 = 待编辑区）。
   * 仅 /images/edits 路径会带上（form 字段 mask）；chat 出图与 Ark/Comfy 路径忽略——
   * 调用方（imageTools）会在结果文案里如实说明 mask 是否真正随请求发出。
   */
  maskBuf?: Buffer
  size?: string
  /** 出图张数（仅 /images/* 路径以 n 参数生效；chat / ark / comfy 路径只出 1 张） */
  count?: number
  /** 随机种子（仅部分渠道支持；images 路径透传 seed 字段，400 未知参数时自动去掉重试） */
  seed?: number
  /** 负向提示词（仅部分渠道支持，同上） */
  negativePrompt?: string
  /** 重绘强度（图生图/局部重绘，0–1；仅 /images/edits 路径透传，400 未知参数时自动去掉重试） */
  strength?: number
  /**
   * 按渠道实际送出的参考图张数改写提示词（降级链按 maxRefImages 裁剪后调用）：
   * 例如两步三视图在只吃 1 张参考图的渠道回落时，提示词需去掉「对照图2」的措辞。
   */
  promptByRefCount?: (refCount: number) => string
}

/** 生图/改图参考图的单张上限：超过即等比压缩，避免大图 base64 触发 413 */
const MAX_REF_IMAGE_BYTES = 6 * 1024 * 1024

/** 参考图 → data URL（超限自动压缩；压缩失败退回原图） */
function refFileToDataUrl(p: string): string {
  const mime = mimeForExt(p)
  const raw = readFileSync(p)
  const compressed = compressImageUnderLimit(raw, mime, MAX_REF_IMAGE_BYTES, 2048) ?? {
    buf: raw,
    mime
  }
  return `data:${compressed.mime};base64,${compressed.buf.toString('base64')}`
}

/** 参考图 → 压缩后的 buffer 与 mime（images/edits 表单用） */
function compressRefImage(buf: Buffer, p: string): { buf: Buffer; mime: string } {
  const mime = mimeForExt(p)
  return compressImageUnderLimit(buf, mime, MAX_REF_IMAGE_BYTES, 2048) ?? { buf, mime }
}

/** 该渠道单次最多能接受的参考图数量（口径在 @shared/imageChannels，界面与运行时共用） */
export function channelMaxRefImages(channel: ImageGenChannel): number {
  return channelRefCapacity(channel)
}

/**
 * 该渠道是否可能把局部重绘 mask 真正送到模型：
 * 只有会走 /images/edits 的渠道（images-first，或 auto 且模型名不是 Gemini/Nano 类对话出图）才认 mask；
 * controlnet / ark / chat-first 一律忽略 mask。
 */
export function channelHonorsMask(channel: ImageGenChannel): boolean {
  if (channel.protocol === 'controlnet' || channel.protocol === 'ark' || channel.protocol === 'chat-first') {
    return false
  }
  if (channel.protocol === 'images-first') return true
  // auto：按 edit 实际使用的模型名判断是否走对话出图
  const model = (channel.editModel || channel.model || '').trim()
  return !CHAT_IMAGE_FIRST_RE.test(model)
}

/**
 * 在单个渠道上出图：协议顺序由渠道 protocol 决定（auto 时沿用按模型名猜测的旧行为），
 * /chat/completions 与 /images/* 互为兜底；失败时抛错，交由调用方（降级链 / 测试服务）处理。
 */
export async function runImageOnChannel(params: {
  channel: ImageGenChannel
  req: ImageRunRequest
  signal: AbortSignal
  /** 渠道未设 defaultSize 时的兜底尺寸（运行时传入全局配置的 defaultSize） */
  fallbackDefaultSize?: string
}): Promise<{ buf: Buffer; bufs: Buffer[]; model: string; usedRefCount: number }> {
  const { channel, req, signal } = params
  const allRefs = req.refPaths ?? (req.refPath ? [req.refPath] : [])
  if (channel.protocol === 'controlnet') {
    const hit = await runImageOnComfyChannel({
      channel,
      req: {
        prompt: req.prompt,
        refPaths: req.refPaths ?? (req.refPath ? [req.refPath] : []),
        size: req.size
      },
      signal,
      fallbackDefaultSize: params.fallbackDefaultSize
    })
    // ComfyUI 内置工作流只吃一张控制图
    return { ...hit, bufs: [hit.buf], usedRefCount: Math.min(1, allRefs.length) }
  }
  if (channel.protocol === 'ark') {
    const hit = await runImageOnArkChannel({
      channel,
      req: {
        kind: req.kind,
        prompt: req.prompt,
        refPaths: req.refPaths ?? (req.refPath ? [req.refPath] : []),
        size: req.size,
        seed: req.seed
      },
      signal,
      fallbackDefaultSize: params.fallbackDefaultSize
    })
    // 方舟硬上限 10 张（见 ARK_MAX_REF_IMAGES）
    return { ...hit, bufs: [hit.buf], usedRefCount: Math.min(allRefs.length, 10) }
  }
  const baseUrl = normalizeOpenAiBaseUrl(channel.baseUrl)
  const targetModel = (
    req.kind === 'edit'
      ? channel.editModel || channel.model || 'gpt-image-1'
      : channel.model || 'dall-e-3'
  ).trim()
  const size = req.size || channel.defaultSize || params.fallbackDefaultSize || '1024x1024'
  const unsupportedLabel = req.kind === 'edit' ? '不支持图生图或响应超时' : '不支持生图或响应超时'
  const refPaths = req.refPaths ?? (req.refPath ? [req.refPath] : [])
  const chatFirst =
    channel.protocol === 'chat-first'
      ? true
      : channel.protocol === 'images-first'
        ? false
        : CHAT_IMAGE_FIRST_RE.test(targetModel)

  const extractFromImagesResp = async (resp: Response): Promise<Buffer[]> => {
    const json = (await resp.json()) as {
      data?: Array<{ b64_json?: string; url?: string }>
    }
    const items = json.data ?? []
    const bufs: Buffer[] = []
    for (const item of items) {
      if (!item?.b64_json && !item?.url) continue
      bufs.push(
        await decodeImagePayload({
          b64: item.b64_json,
          dataUrlOrUrl: item.url,
          signal
        })
      )
    }
    if (bufs.length === 0) throw new Error('接口未返回图片数据')
    return bufs
  }

  let imagesStatus: number | null = null
  let imgBufs: Buffer[] | null = null
  /** images/edits 实际提交的参考图张数（多图被 400 拒绝退化为首图时记为 1） */
  let submittedEditRefs = allRefs.length
  /** 成图来源：images 路径的参考图数需按实际提交值回传，chat 路径则全部送出 */
  let bufsFrom: 'images' | 'chat' | null = null
  let imagesErr = ''
  let chatErr = ''
  const count = Math.min(4, Math.max(1, Math.trunc(req.count ?? 1)))
  // seed / negative_prompt 是非标准参数：支持的渠道（DashScope 等）照常生效，
  // 严格校验的渠道（OpenAI 官方）会以 400 拒绝未知参数——见下面的去掉重试。
  const extraParams: Record<string, unknown> = {
    ...(req.seed !== undefined ? { seed: req.seed } : {}),
    ...(req.negativePrompt?.trim() ? { negative_prompt: req.negativePrompt.trim() } : {})
  }

  const tryImagesApi = async (): Promise<void> => {
    try {
      let resp: Response
      if (req.kind === 'edit') {
        const paths = refPaths.length > 0 ? refPaths : req.refPath ? [req.refPath] : []
        const sendEdit = (use: string[], withStrength: boolean): Promise<Response> => {
          const form = new FormData()
          if (use.length === 1) {
            const p = use[0]
            const { buf, mime } = compressRefImage(req.fileBuf ?? readFileSync(p), p)
            form.append('image', new Blob([new Uint8Array(buf)], { type: mime }), basename(p))
          } else {
            // OpenAI 多图编辑用重复的 image[] 字段
            for (const p of use) {
              const { buf, mime } = compressRefImage(readFileSync(p), p)
              form.append('image[]', new Blob([new Uint8Array(buf)], { type: mime }), basename(p))
            }
          }
          form.append('prompt', req.prompt)
          form.append('model', targetModel)
          form.append('n', String(count))
          form.append('size', size)
          // 局部重绘 mask（OpenAI 约定：与首图同尺寸的 PNG，透明区为待编辑区）
          if (req.maskBuf) {
            form.append(
              'mask',
              new Blob([new Uint8Array(req.maskBuf)], { type: 'image/png' }),
              'mask.png'
            )
          }
          // 重绘强度：仅部分兼容层（SD 系）认这个字段，官方 OpenAI 会以 400 拒绝——见下方去掉重试
          if (withStrength && req.strength !== undefined) {
            form.append('strength', String(req.strength))
          }
          return fetch(`${baseUrl}/images/edits`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${channel.apiKey}` },
            body: form,
            signal: withRequestTimeout(signal, IMAGE_REQUEST_TIMEOUT_MS)
          })
        }
        resp = await sendEdit(paths, true)
        if (!resp.ok && resp.status === 400 && req.strength !== undefined) {
          // 渠道不认识 strength：去掉重试，主体出图不受影响
          resp = await sendEdit(paths, false)
        }
        if (!resp.ok && resp.status === 400 && paths.length > 1) {
          submittedEditRefs = 1
          // 部分兼容层只认单图 image 字段、不认 image[]：退化为首图重试，
          // 避免多图请求被 400 拒绝后整条渠道作废（参考图能力差异在此吸收）
          resp = await sendEdit(paths.slice(0, 1), false)
        }
      } else {
        const baseBody: Record<string, unknown> = {
          model: targetModel,
          prompt: req.prompt,
          n: count,
          size
        }
        const send = (payload: Record<string, unknown>): Promise<Response> =>
          fetch(`${baseUrl}/images/generations`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${channel.apiKey}`
            },
            body: JSON.stringify(payload),
            signal: withRequestTimeout(signal, IMAGE_REQUEST_TIMEOUT_MS)
          })
        resp = await send({ ...baseBody, ...extraParams })
        if (!resp.ok && resp.status === 400 && Object.keys(extraParams).length > 0) {
          // 渠道不认识 seed / negative_prompt：去掉重试，保证主体出图不受影响
          resp = await send(baseBody)
        }
      }
      imagesStatus = resp.status
      if (resp.ok) {
        imgBufs = await extractFromImagesResp(resp)
        bufsFrom = 'images'
      } else {
        const body = (await resp.text().catch(() => '')).slice(0, 220)
        imagesErr = `HTTP ${resp.status}${body ? `：${body}` : ''}`
      }
    } catch (err) {
      if (signal.aborted) throw err
      imagesErr = formatFetchError(err, signal, IMAGE_REQUEST_TIMEOUT_MS / 1000)
    }
  }

  const tryChatApi = async (): Promise<void> => {
    try {
      const single = await tryChatCompletionsImageFallback({
        baseUrl,
        apiKey: channel.apiKey,
        model: targetModel,
        prompt: req.prompt,
        refPaths: refPaths.length > 0 ? refPaths : undefined,
        size,
        signal,
        onError: (msg) => {
          chatErr = msg
        }
      })
      imgBufs = single ? [single] : null
      if (single) bufsFrom = 'chat'
    } catch (err) {
      if (signal.aborted) throw err
      chatErr = formatFetchError(err, signal, IMAGE_REQUEST_TIMEOUT_MS / 1000)
    }
  }

  // OpenAI 系生图模型没有对话出图端点：images 失败后不必再打一次注定 400 的 /chat/completions
  const chatFallbackUsable =
    channel.protocol === 'chat-first' || !IMAGE_ONLY_MODEL_RE.test(targetModel)

  if (chatFirst) {
    await tryChatApi()
    if (!imgBufs) await tryImagesApi()
  } else {
    await tryImagesApi()
    if (!imgBufs && chatFallbackUsable) await tryChatApi()
  }

  if (!imgBufs) {
    // 主协议错误优先展示，避免兜底协议的 404 把主协议的 401/429/审核拒绝覆盖掉
    const primaryErr = chatFirst ? chatErr : imagesErr
    const fallbackErr = chatFirst ? imagesErr : chatErr
    const parts = [primaryErr, fallbackErr && fallbackErr !== primaryErr ? `兜底：${fallbackErr}` : ''].filter(Boolean)
    const detail = parts.join('；') || (imagesStatus ? `HTTP ${imagesStatus}` : '请求异常/超时')
    throw new Error(`模型（${targetModel}）或所在中转渠道${unsupportedLabel}（${detail}）`)
  }
  const usedRefCount =
    bufsFrom === 'images' && req.kind === 'edit' ? submittedEditRefs : allRefs.length
  return { buf: imgBufs[0], bufs: imgBufs, model: targetModel, usedRefCount }
}
