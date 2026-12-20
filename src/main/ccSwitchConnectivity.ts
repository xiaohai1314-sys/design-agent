import { HumanMessage } from '../runtime/modelAdapter'
import type { AnthropicAuthStyle, ModelProviderProfile } from '@shared/protocol'
import { createChatModel } from '../runtime/modelFactory'
import { mainFetch } from './netFetch'

// 32×32 纯色 PNG：红、蓝各一张。只发一张问颜色，模型随口蒙对一个词也能通过；
// 两张不同颜色一起问，必须都认对才算真能看图。
const VISION_PROBE_RED =
  'iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAIAAAD8GO2jAAAAKklEQVR42u3NMQEAAAQAMATRP5QwSvBtBZbTHZ8qngkEAoFAIBAIBIIrC9KAAVhVsgYjAAAAAElFTkSuQmCC'
const VISION_PROBE_BLUE =
  'iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAIAAAD8GO2jAAAAKklEQVR4nGOQs7lDU8QwasGoBaMWjFowasGoBaMWjFowasGoBaMWDBULAEyE2D2G6f7QAAAAAElFTkSuQmCC'

/**
 * 判断测活回答是否真的“看见”了两张图：
 * - 先排除“看不到图 / 无法判断”这类回答（纯文本模型常这样说，而且会顺带提到红色、蓝色）；
 * - 再要求回答很短，且第一个颜色是红、第二个颜色是蓝（顺序对才算，防止蒙）。
 */
export function visionProbeAnswerOk(answer: string): boolean {
  const text = answer.trim()
  if (!text || text.length > 40) return false
  if (/无法|不能|看不|没有图|未提供|抱歉|sorry|cannot|can't|unable|no image|not able/i.test(text)) return false
  const colors = [...text.matchAll(/红|蓝|绿|黄|黑|白|灰|紫|橙|粉|\b(red|blue|green|yellow|black|white|gr[ae]y|purple|orange|pink)\b/gi)].map((m) =>
    m[0].toLowerCase()
  )
  if (colors.length < 2) return false
  const isRed = (c: string): boolean => c === '红' || c === 'red'
  const isBlue = (c: string): boolean => c === '蓝' || c === 'blue'
  return isRed(colors[0]) && isBlue(colors[1])
}

/**
 * 视觉模型测活：先按普通对话测通接口，再发一红一蓝两张小图要求按顺序说出颜色。
 * 只通过第一步说明 Key、地址可用但模型不能看图（例如把 deepseek-chat 填成了视觉模型）。
 */
export async function testVisionProfileConnection(
  profile: ModelProviderProfile
): Promise<{
  ok: boolean
  latencyMs: number
  detail?: string
  error?: string
  /** true 能看图；false 接口通但看不了图；undefined 连接本身失败，无法判断 */
  visionSupported?: boolean
  resolvedBaseUrl?: string
  resolvedUseResponsesApi?: boolean
  resolvedAuthStyle?: AnthropicAuthStyle
}> {
  const base = await testModelProfileConnection(profile)
  if (!base.ok) return { ok: false, latencyMs: base.latencyMs, error: base.error }
  const resolved = {
    ...(base.resolvedBaseUrl ? { resolvedBaseUrl: base.resolvedBaseUrl } : {}),
    ...(base.resolvedUseResponsesApi !== undefined ? { resolvedUseResponsesApi: base.resolvedUseResponsesApi } : {}),
    ...(base.resolvedAuthStyle ? { resolvedAuthStyle: base.resolvedAuthStyle } : {})
  }
  const started = Date.now()
  const target: ModelProviderProfile = {
    ...profile,
    ...(base.resolvedBaseUrl ? { baseUrl: base.resolvedBaseUrl } : {}),
    ...(base.resolvedUseResponsesApi !== undefined ? { useResponsesApi: base.resolvedUseResponsesApi } : {}),
    ...(base.resolvedAuthStyle ? { authStyle: base.resolvedAuthStyle } : {})
  }
  const model = createChatModel({ ...target, maxOutputTokens: 64 }, { thinking: false })
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 30000)
  try {
    const res = await model.invoke(
      [
        new HumanMessage({
          content: [
            { type: 'text', text: '按顺序说出这两张图片各自的主要颜色，只回答两个颜色词，用逗号分隔。' },
            { type: 'image_url', image_url: { url: `data:image/png;base64,${VISION_PROBE_RED}` } },
            { type: 'image_url', image_url: { url: `data:image/png;base64,${VISION_PROBE_BLUE}` } }
          ] as never
        })
      ],
      { signal: controller.signal }
    )
    const text = (typeof res.content === 'string' ? res.content : JSON.stringify(res.content)).trim()
    const latencyMs = base.latencyMs + (Date.now() - started)
    const adapted = base.resolvedBaseUrl ? `（地址已自动适配为 ${base.resolvedBaseUrl}）` : ''
    if (visionProbeAnswerOk(text)) {
      return { ok: true, visionSupported: true, ...resolved, latencyMs, detail: `能看图：两张测试图都认对了（回答：${text.slice(0, 30)}）${adapted}` }
    }
    return {
      ok: false,
      visionSupported: false,
      ...resolved,
      latencyMs,
      error: `接口可用，但没认出测试图（回答：${text.slice(0, 40) || '空'}），判定为不能看图${adapted}`
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    // 超时、限流、5xx 只是「这次没成功」，不能据此把模型标成不能看图
    const inconclusive =
      /\b(429|5\d{2})\b|timeout|timed out|abort|ECONN|ENOTFOUND|ETIMEDOUT|fetch failed|network/i.test(message)
    return {
      ok: false,
      ...(inconclusive ? {} : { visionSupported: false }),
      ...resolved,
      latencyMs: base.latencyMs + (Date.now() - started),
      error: inconclusive
        ? `接口可用，但发图请求失败，无法判断能否看图：${message.slice(0, 160)}`
        : `接口可用，但发送图片被拒绝，判定为不能看图：${message.slice(0, 200)}`
    }
  } finally {
    clearTimeout(timer)
  }
}

export async function testModelProfileConnection(
  profile: ModelProviderProfile
): Promise<{
  ok: boolean
  latencyMs: number
  detail?: string
  error?: string
  resolvedBaseUrl?: string
  resolvedUseResponsesApi?: boolean
  resolvedAuthStyle?: AnthropicAuthStyle
}> {
  const started = Date.now()
  const invokeOnce = async (candidate: ModelProviderProfile): Promise<string> => {
    const model = createChatModel({ ...candidate, maxOutputTokens: 64 }, { thinking: false })
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 15000)
    try {
      const res = await model.invoke([new HumanMessage('Reply with OK only.')], {
        signal: controller.signal
      })
      return typeof res.content === 'string'
        ? res.content.trim()
        : JSON.stringify(res.content).slice(0, 80)
    } finally {
      clearTimeout(timer)
    }
  }

  try {
    const rawText = await invokeOnce(profile)
    const latencyMs = Date.now() - started
    return {
      ok: true,
      latencyMs,
      detail: rawText ? `响应：${rawText.slice(0, 60)}` : '握手成功'
    }
  } catch (err) {
    const firstMsg = err instanceof Error ? err.message : String(err)
    const is404 = /\b404\b|not found/i.test(firstMsg)

    // Codex / 反代配置常省略 /v1 后缀或仅开放 /chat/completions；遇到 404 时自动探测标准兼容路径
    if (is404 && profile.protocol === 'openai') {
      const cleanBase = profile.baseUrl.trim().replace(/\/+$/, '') || 'https://api.openai.com/v1'
      const hasVersionSuffix = /\/v\d+$/i.test(cleanBase)
      const useResp = Boolean(profile.useResponsesApi)
      const fallbacks: Array<{ baseUrl: string; useResponsesApi: boolean }> = []
      if (!hasVersionSuffix) {
        fallbacks.push({ baseUrl: `${cleanBase}/v1`, useResponsesApi: useResp })
        fallbacks.push({ baseUrl: `${cleanBase}/v1`, useResponsesApi: !useResp })
      }
      fallbacks.push({ baseUrl: cleanBase, useResponsesApi: !useResp })

      for (const fb of fallbacks) {
        try {
          const rawText = await invokeOnce({
            ...profile,
            baseUrl: fb.baseUrl,
            useResponsesApi: fb.useResponsesApi
          })
          const latencyMs = Date.now() - started
          const modeLabel = fb.useResponsesApi ? 'Responses API' : 'Chat Completions'
          return {
            ok: true,
            latencyMs,
            detail: `${rawText ? `响应：${rawText.slice(0, 40)}` : '握手成功'}（已自动适配 ${fb.baseUrl} · ${modeLabel}）`,
            resolvedBaseUrl: fb.baseUrl,
            resolvedUseResponsesApi: fb.useResponsesApi
          }
        } catch {
          // continue trying remaining OpenAI route shapes
        }
      }

      const latencyMs = Date.now() - started
      return {
        ok: false,
        latencyMs,
        error: `404 未找到 OpenAI 兼容接口（已依次尝试 ${cleanBase} 与 /v1 下的 /responses、/chat/completions 均返回 404）。请确认本地代理已启动且提供 OpenAI 接口，或确认该端点的真实路径。`
      }
    }

    // Anthropic 中转若严格区分 Bearer 与 x-api-key（401/403），自动切换鉴权头试探
    const isAuthErr = /\b40[13]\b|unauthorized|authentication|invalid.*key|x-api-key|bearer/i.test(
      firstMsg
    )
    if (isAuthErr && profile.protocol === 'anthropic') {
      const currentStyle: AnthropicAuthStyle = profile.authStyle ?? 'auto'
      const candidateStyles: AnthropicAuthStyle[] = (
        ['bearer', 'x-api-key', 'auto'] as AnthropicAuthStyle[]
      ).filter((s) => s !== currentStyle)

      for (const altStyle of candidateStyles) {
        try {
          const rawText = await invokeOnce({ ...profile, authStyle: altStyle })
          const latencyMs = Date.now() - started
          const styleLabel =
            altStyle === 'bearer'
              ? 'Authorization: Bearer'
              : altStyle === 'x-api-key'
                ? 'x-api-key'
                : 'Bearer + x-api-key'
          return {
            ok: true,
            latencyMs,
            detail: `${rawText ? `响应：${rawText.slice(0, 40)}` : '握手成功'}（已自动适配 ${styleLabel}）`,
            resolvedAuthStyle: altStyle
          }
        } catch {
          // try remaining auth style
        }
      }
    }

    const latencyMs = Date.now() - started
    return {
      ok: false,
      latencyMs,
      error: firstMsg.slice(0, 220)
    }
  }
}

/**
 * 从中转站 / API 渠道拉取完整可用模型列表（兼容 OpenAI / Anthropic / New-API / aistudio2api / Gemini 等格式）。
 * 会自动依次尝试 /v1/models 与 /models，并兼容 Bearer 与 x-api-key 鉴权头。
 */
export async function fetchChannelModels(opts: {
  baseUrl: string
  apiKey: string
  protocol?: 'openai' | 'anthropic'
  authStyle?: AnthropicAuthStyle
}): Promise<{ ok: boolean; models: string[]; latencyMs: number; error?: string }> {
  const started = Date.now()
  const rawBase = (opts.baseUrl || '').trim().replace(/\/+$/, '')
  if (!rawBase) {
    return { ok: false, models: [], latencyMs: 0, error: '请先填写 Base URL' }
  }

  const candidateUrls: string[] = []
  const hasV1 = /\/v\d+(?:beta\d*)?$/i.test(rawBase)
  if (hasV1) {
    candidateUrls.push(`${rawBase}/models`)
    const stripped = rawBase.replace(/\/v\d+(?:beta\d*)?$/i, '')
    if (stripped) candidateUrls.push(`${stripped}/models`)
  } else {
    candidateUrls.push(`${rawBase}/v1/models`)
    candidateUrls.push(`${rawBase}/models`)
  }

  const headers: Record<string, string> = { Accept: 'application/json' }
  const key = (opts.apiKey || '').trim()
  if (key) {
    if (opts.protocol === 'anthropic') {
      const style = opts.authStyle ?? 'auto'
      if (style === 'bearer') {
        headers['Authorization'] = `Bearer ${key}`
      } else if (style === 'x-api-key') {
        headers['x-api-key'] = key
      } else {
        headers['Authorization'] = `Bearer ${key}`
        headers['x-api-key'] = key
      }
      headers['anthropic-version'] = '2023-06-01'
    } else {
      headers['Authorization'] = `Bearer ${key}`
      headers['x-api-key'] = key
    }
  }

  const extractIds = (json: unknown): string[] => {
    const out: string[] = []
    const pushItem = (item: unknown): void => {
      if (typeof item === 'string' && item.trim()) {
        out.push(item.trim())
      } else if (item && typeof item === 'object') {
        const rec = item as Record<string, unknown>
        const raw =
          (typeof rec.id === 'string' && rec.id) ||
          (typeof rec.name === 'string' && rec.name) ||
          (typeof rec.model === 'string' && rec.model) ||
          ''
        if (raw.trim()) {
          out.push(raw.trim().replace(/^models\//i, ''))
        }
      }
    }
    if (Array.isArray(json)) {
      for (const it of json) pushItem(it)
    } else if (json && typeof json === 'object') {
      const rec = json as Record<string, unknown>
      if (Array.isArray(rec.data)) {
        for (const it of rec.data) pushItem(it)
      } else if (Array.isArray(rec.models)) {
        for (const it of rec.models) pushItem(it)
      }
    }
    return [...new Set(out)].sort((a, b) => a.localeCompare(b))
  }

  let lastErr = '未获取到模型列表'
  for (const url of candidateUrls) {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 12000)
    try {
      const resp = await mainFetch(url, { method: 'GET', headers, signal: controller.signal })
      if (!resp.ok) {
        lastErr = `HTTP ${resp.status} (${url})`
        continue
      }
      const data = await resp.json()
      const models = extractIds(data)
      if (models.length > 0) {
        return { ok: true, models, latencyMs: Date.now() - started }
      }
      lastErr = `接口返回空模型列表 (${url})`
    } catch (err) {
      lastErr = err instanceof Error ? err.message : String(err)
    } finally {
      clearTimeout(timer)
    }
  }

  return {
    ok: false,
    models: [],
    latencyMs: Date.now() - started,
    error: `拉取模型列表失败：${lastErr}`
  }
}
