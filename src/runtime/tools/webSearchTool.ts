import { DynamicStructuredTool } from '../modelAdapter'
import { z } from 'zod'
import { resolveToolCallId } from './callId'
import type { WebSearchConfig, WebSearchResultItem, WebSearchToolData } from '@shared/protocol'
import { TOOL_NAMES } from './toolNames'

function stripHtmlTags(s: string): string {
  return s
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#x27;/g, "'")
    .replace(/\s+/g, ' ')
    .trim()
}

// 单请求超时：组合整轮取消信号与 15s 自拍超时（国内直连 DDG 丢包时不能让整轮智能体挂死）
const WEB_SEARCH_FETCH_TIMEOUT_MS = 15_000

function withSearchTimeout(signal: AbortSignal): AbortSignal {
  return AbortSignal.any([signal, AbortSignal.timeout(WEB_SEARCH_FETCH_TIMEOUT_MS)])
}

async function searchDuckDuckGo(query: string, signal: AbortSignal): Promise<WebSearchResultItem[]> {
  const url = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`
  const resp = await fetch(url, {
    headers: {
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36'
    },
    signal: withSearchTimeout(signal)
  })
  if (!resp.ok) throw new Error(`DuckDuckGo 返回 HTTP ${resp.status}`)
  const html = await resp.text()
  const results: WebSearchResultItem[] = []
  const blockRe =
    /<a[^>]*class="[^"]*result__a[^"]*"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>[\s\S]*?(?:class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/(?:a|div|span)>)?/gi
  let m: RegExpExecArray | null
  while ((m = blockRe.exec(html)) !== null && results.length < 6) {
    let rawUrl = m[1] ?? ''
    const uddg = /[?&]uddg=([^&]+)/.exec(rawUrl)
    if (uddg) {
      try {
        rawUrl = decodeURIComponent(uddg[1])
      } catch {
        // uddg 含未转义 % 序列时 URIError：保留原始编码 URL
      }
    }
    const title = stripHtmlTags(m[2] ?? '')
    const snippet = stripHtmlTags(m[3] ?? '')
    if (title && rawUrl.startsWith('http')) {
      results.push({ title, url: rawUrl, snippet })
    }
  }
  return results
}

async function searchTavily(
  query: string,
  apiKey: string,
  signal: AbortSignal
): Promise<WebSearchResultItem[]> {
  const resp = await fetch('https://api.tavily.com/search', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ api_key: apiKey, query, max_results: 6, include_answer: false }),
    signal: withSearchTimeout(signal)
  })
  if (!resp.ok) throw new Error(`Tavily API 返回 HTTP ${resp.status}`)
  const data = (await resp.json()) as {
    results?: Array<{ title?: string; url?: string; content?: string }>
  }
  return (data.results ?? []).slice(0, 6).map((r) => ({
    title: r.title ?? r.url ?? '搜索结果',
    url: r.url ?? '',
    snippet: (r.content ?? '').slice(0, 360)
  }))
}

async function searchBocha(
  query: string,
  apiKey: string,
  signal: AbortSignal
): Promise<WebSearchResultItem[]> {
  const resp = await fetch('https://api.bochaai.com/v1/web-search', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`
    },
    body: JSON.stringify({ query, summary: true, count: 6 }),
    signal: withSearchTimeout(signal)
  })
  if (!resp.ok) throw new Error(`博查 API 返回 HTTP ${resp.status}`)
  const data = (await resp.json()) as {
    data?: { webPages?: { value?: Array<{ name?: string; url?: string; snippet?: string; summary?: string }> } }
  }
  return (data.data?.webPages?.value ?? []).slice(0, 6).map((r) => ({
    title: r.name ?? r.url ?? '搜索结果',
    url: r.url ?? '',
    // Bocha 传了 summary:true 会返回更长摘要（~600字），snippet 仅 100 字左右：优先取 summary
    snippet: (r.summary || r.snippet || '').slice(0, 800)
  }))
}

/** 按配置执行一次联网检索（web_search 工具与 search_inspiration 的联网兜底共用同一实现） */
export async function runWebSearch(params: {
  config?: WebSearchConfig
  query: string
  signal: AbortSignal
}): Promise<{ provider: string; results: WebSearchResultItem[] }> {
  const provider = params.config?.provider ?? 'duckduckgo'
  const apiKey = params.config?.apiKey?.trim() ?? ''
  let results: WebSearchResultItem[] = []
  // M5：返回实际使用的检索服务（配置了 Tavily / 博查但没填 Key 时会回退到 DuckDuckGo）
  let used: string = provider
  if (provider === 'tavily' && apiKey) {
    results = await searchTavily(params.query, apiKey, params.signal)
  } else if (provider === 'bocha' && apiKey) {
    results = await searchBocha(params.query, apiKey, params.signal)
  } else {
    used = 'duckduckgo'
    results = await searchDuckDuckGo(params.query, params.signal)
  }
  return { provider: used, results }
}

export function createWebSearchTool(params: {
  config?: WebSearchConfig
  signal: AbortSignal
  recordToolData: (toolCallId: string, data: WebSearchToolData) => void
}): DynamicStructuredTool | null {
  if (params.config && params.config.enabled === false) return null
  const provider = params.config?.provider ?? 'duckduckgo'

  return new DynamicStructuredTool({
    name: TOOL_NAMES.WEB_SEARCH,
    description:
      '互联网实时检索工具：查询公开设计规范更新、施工材料工艺参数、品牌尺寸或行业参考资料，返回可核验的网页标题、URL 与摘要。',
    schema: z.object({
      query: z.string().min(1).describe('精准的联网搜索关键词')
    }),
    func: async ({ query }, runManager, config) => {
      const callId =
        resolveToolCallId(runManager, config)

      const { provider: usedProvider, results } = await runWebSearch({
        config: params.config,
        query,
        signal: params.signal
      })

      params.recordToolData(callId, {
        kind: 'web_search',
        query,
        provider: usedProvider as typeof provider,
        results
      })

      if (results.length === 0) {
        return `联网检索未返回直接结果（检索词：${query}）。请尝试更换关键词或提示用户确认具体参数。`
      }

      return JSON.stringify({ query, provider: usedProvider, results }, null, 2)
    }
  })
}
