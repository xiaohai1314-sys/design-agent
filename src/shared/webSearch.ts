import type { WebSearchConfig, WebSearchResultItem } from './protocol'

/**
 * 联网检索的三种通道实现（运行时 web_search 工具与设置页「测试搜索」共用）。
 * 放在 shared 层：runtime 与 main 都能引用，且不反向依赖任何上层模块。
 */

export const WEB_SEARCH_FETCH_TIMEOUT_MS = 15_000

export function withSearchTimeout(signal: AbortSignal): AbortSignal {
  return AbortSignal.any([signal, AbortSignal.timeout(WEB_SEARCH_FETCH_TIMEOUT_MS)])
}

function stripHtmlTags(s: string): string {
  return s
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#x27;/g, "'")
    .replace(/&#39;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

/** 只接受 http/https 结果 URL；其它协议（javascript:、file: 等）一律丢弃 */
function safeResultUrl(raw: string): string | null {
  try {
    const url = new URL(raw)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
    return url.toString()
  } catch {
    return null
  }
}

/** 可被取消的退避等待：中止时立即返回，不再白等 */
function delay(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout>
    const onAbort = (): void => {
      clearTimeout(timer)
      reject(new Error('aborted'))
    }
    timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    if (signal.aborted) {
      onAbort()
      return
    }
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

/** 429/5xx 视为瞬时失败，退避后重试一次；其它状态直接抛错 */
async function fetchWithRetry(
  input: string,
  init: RequestInit,
  signal: AbortSignal
): Promise<Response> {
  const doFetch = (): Promise<Response> => fetch(input, { ...init, signal: withSearchTimeout(signal) })
  let resp = await doFetch()
  if (resp.status === 429 || resp.status >= 500) {
    // 先释放首个失败响应的连接再重试，避免未消费的 body 占着 socket 直到 GC
    try {
      await resp.body?.cancel()
    } catch {
      // 取消失败无碍，照常重试
    }
    await delay(800, signal)
    resp = await doFetch()
  }
  return resp
}

export type WebSearchTimeRange = 'day' | 'week' | 'month' | 'year'

const TIME_RANGE_DAYS: Record<WebSearchTimeRange, number> = {
  day: 1,
  week: 7,
  month: 30,
  year: 365
}
const BOCHA_FRESHNESS: Record<WebSearchTimeRange, string> = {
  day: 'oneDay',
  week: 'oneWeek',
  month: 'oneMonth',
  year: 'oneYear'
}
const DDG_DF: Record<WebSearchTimeRange, string> = {
  day: 'd',
  week: 'w',
  month: 'm',
  year: 'y'
}
/** Bing 的时间筛选代码（ex1:"ez1" 24 小时 / ez2 一周 / ez3 一月 / ez5 一年） */
const BING_FILTER: Record<WebSearchTimeRange, string> = {
  day: 'ez1',
  week: 'ez2',
  month: 'ez3',
  year: 'ez5'
}
const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36'

export interface WebSearchOptions {
  /** 返回条数（1–10，缺省 6） */
  maxResults?: number
  /** 时间范围过滤：各通道按自身参数映射 */
  timeRange?: WebSearchTimeRange
}

function clampMaxResults(n?: number): number {
  if (!n || !Number.isFinite(n)) return 6
  return Math.min(10, Math.max(1, Math.trunc(n)))
}

async function searchDuckDuckGo(
  query: string,
  signal: AbortSignal,
  opts?: WebSearchOptions
): Promise<WebSearchResultItem[]> {
  const limit = clampMaxResults(opts?.maxResults)
  const df = opts?.timeRange ? `&df=${DDG_DF[opts.timeRange]}` : ''
  const url = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}${df}`
  const resp = await fetchWithRetry(
    url,
    {
      headers: {
        'User-Agent': BROWSER_UA
      }
    },
    signal
  )
  if (!resp.ok) throw new Error(`DuckDuckGo 返回 HTTP ${resp.status}`)
  const html = await resp.text()

  // 逐条解析：先取每个结果锚点，再只在该锚点到下一个锚点之间找摘要，
  // 避免单个结果缺摘要时正则跨段把下一条的摘要错配过来
  const anchorRe =
    /<a[^>]*class="[^"]*result__a[^"]*"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi
  const anchors = [...html.matchAll(anchorRe)]
  const results: WebSearchResultItem[] = []
  for (let i = 0; i < anchors.length && results.length < limit; i++) {
    const m = anchors[i]
    // HTML 属性里的分隔符是 &amp;：先解码再匹配，否则 uddg 不是首个参数时会失配
    let rawUrl = (m[1] ?? '').replace(/&amp;/g, '&')
    const uddg = /[?&]uddg=([^&]+)/.exec(rawUrl)
    if (uddg) {
      try {
        rawUrl = decodeURIComponent(uddg[1])
      } catch {
        // uddg 含未转义 % 序列时 URIError：保留原始编码 URL
      }
    }
    const safe = safeResultUrl(rawUrl)
    if (!safe) continue
    const nextStart = i + 1 < anchors.length ? (anchors[i + 1].index ?? html.length) : html.length
    const window = html.slice((m.index ?? 0) + m[0].length, nextStart)
    const snippetMatch =
      /class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/(?:a|div|span)>/i.exec(window)
    const title = stripHtmlTags(m[2] ?? '')
    const snippet = stripHtmlTags(snippetMatch?.[1] ?? '')
    if (title) results.push({ title, url: safe, snippet })
  }

  // 国内直连 DDG 常被反爬拦成验证页：0 结果且页面出现验证特征时给出明确原因，而不是当成空结果
  if (results.length === 0 && /anomaly|unusual traffic|captcha|verify you are human/i.test(html)) {
    throw new Error('DuckDuckGo 返回了反爬验证页（国内直连常被拦截），请改用博查或 Tavily 通道')
  }
  return results
}

/**
 * Bing 结果链接可能包一层 /ck/a?...&u=a1<base64url> 跳转；能解出原始 URL 就解，
 * 解不出时保留跳转链接（仍是合法 http(s)，只是多一跳）。
 */
function decodeBingRedirect(raw: string): string {
  const m = /[?&]u=a1([^&]+)/.exec(raw)
  if (!m) return raw
  try {
    const b64 = m[1].replace(/-/g, '+').replace(/_/g, '/')
    const padded = b64 + '='.repeat((4 - (b64.length % 4)) % 4)
    const decoded = Buffer.from(padded, 'base64').toString('utf8')
    return /^https?:\/\//i.test(decoded) ? decoded : raw
  } catch {
    return raw
  }
}

/**
 * Bing 中国站 HTML 检索（免 Key）。国内网络可直连，作为 DuckDuckGo 被反爬拦截时的回退通道。
 * 解析口径与 DDG 相同：逐条 <li class="b_algo"> 取标题/链接/摘要，只接受 http(s) 结果 URL。
 */
async function searchBing(
  query: string,
  signal: AbortSignal,
  opts?: WebSearchOptions
): Promise<WebSearchResultItem[]> {
  const limit = clampMaxResults(opts?.maxResults)
  const filter = opts?.timeRange
    ? `&filters=${encodeURIComponent(`ex1:"${BING_FILTER[opts.timeRange]}"`)}`
    : ''
  const url = `https://cn.bing.com/search?q=${encodeURIComponent(query)}&mkt=zh-CN&setlang=zh-Hans${filter}`
  const resp = await fetchWithRetry(
    url,
    {
      headers: {
        'User-Agent': BROWSER_UA,
        'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8'
      }
    },
    signal
  )
  if (!resp.ok) throw new Error(`Bing 返回 HTTP ${resp.status}`)
  const html = await resp.text()

  const blocks = html.split(/<li[^>]*class="[^"]*b_algo[^"]*"[^>]*>/i).slice(1)
  const results: WebSearchResultItem[] = []
  for (const block of blocks) {
    if (results.length >= limit) break
    const h2 = /<h2[^>]*>([\s\S]*?)<\/h2>/i.exec(block)
    const anchor = h2 ? /<a[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i.exec(h2[1]) : null
    if (!anchor) continue
    const rawUrl = (anchor[1] ?? '').replace(/&amp;/g, '&')
    const safe = safeResultUrl(decodeBingRedirect(rawUrl))
    if (!safe) continue
    const title = stripHtmlTags(anchor[2] ?? '')
    if (!title) continue
    const caption = /<div class="b_caption"[^>]*>[\s\S]*?<p[^>]*>([\s\S]*?)<\/p>/i.exec(block)
    results.push({
      title,
      url: safe,
      snippet: stripHtmlTags(caption?.[1] ?? '')
    })
  }

  // 验证页/人机校验：给明确原因，别当成空结果
  if (
    results.length === 0 &&
    /captcha|verify you are human|unusual traffic|安全验证|验证码/i.test(html)
  ) {
    throw new Error('Bing 返回了人机验证页')
  }
  return results
}

async function searchTavily(
  query: string,
  apiKey: string,
  signal: AbortSignal,
  opts?: WebSearchOptions
): Promise<WebSearchResultItem[]> {
  const limit = clampMaxResults(opts?.maxResults)
  const resp = await fetchWithRetry(
    'https://api.tavily.com/search',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        api_key: apiKey,
        query,
        max_results: limit,
        include_answer: false,
        ...(opts?.timeRange ? { days: TIME_RANGE_DAYS[opts.timeRange] } : {})
      })
    },
    signal
  )
  if (!resp.ok) throw new Error(`Tavily API 返回 HTTP ${resp.status}`)
  const data = (await resp.json()) as {
    results?: Array<{ title?: string; url?: string; content?: string }>
  }
  const out: WebSearchResultItem[] = []
  for (const r of (data.results ?? []).slice(0, limit)) {
    const safe = safeResultUrl(r.url ?? '')
    if (!safe) continue
    out.push({
      title: r.title ?? r.url ?? '搜索结果',
      url: safe,
      snippet: (r.content ?? '').slice(0, 800)
    })
  }
  return out
}

async function searchBocha(
  query: string,
  apiKey: string,
  signal: AbortSignal,
  opts?: WebSearchOptions
): Promise<WebSearchResultItem[]> {
  const limit = clampMaxResults(opts?.maxResults)
  const resp = await fetchWithRetry(
    'https://api.bochaai.com/v1/web-search',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`
      },
      body: JSON.stringify({
        query,
        summary: true,
        count: limit,
        ...(opts?.timeRange ? { freshness: BOCHA_FRESHNESS[opts.timeRange] } : {})
      })
    },
    signal
  )
  if (!resp.ok) throw new Error(`博查 API 返回 HTTP ${resp.status}`)
  const data = (await resp.json()) as {
    data?: {
      webPages?: {
        value?: Array<{ name?: string; url?: string; snippet?: string; summary?: string }>
      }
    }
  }
  const out: WebSearchResultItem[] = []
  for (const r of (data.data?.webPages?.value ?? []).slice(0, limit)) {
    const safe = safeResultUrl(r.url ?? '')
    if (!safe) continue
    out.push({
      title: r.name ?? r.url ?? '搜索结果',
      url: safe,
      // Bocha 传了 summary:true 会返回更长摘要（~600字），snippet 仅 100 字左右：优先取 summary
      snippet: (r.summary || r.snippet || '').slice(0, 800)
    })
  }
  return out
}

/** 按配置执行一次联网检索（web_search 工具与设置页测试共用同一实现） */
export async function runWebSearch(params: {
  config?: WebSearchConfig
  query: string
  signal: AbortSignal
  /** 返回条数（1–10）与时间范围过滤；各通道按自身参数映射 */
  options?: WebSearchOptions
}): Promise<{ provider: string; results: WebSearchResultItem[] }> {
  const provider = params.config?.provider ?? 'duckduckgo'
  const apiKey = params.config?.apiKey?.trim() ?? ''
  // 返回实际使用的检索服务（配置了 Tavily / 博查但没填 Key 时会回退到免费通道）
  let used: string = provider
  let results: WebSearchResultItem[]
  if (provider === 'tavily' && apiKey) {
    results = await searchTavily(params.query, apiKey, params.signal, params.options)
  } else if (provider === 'bocha' && apiKey) {
    results = await searchBocha(params.query, apiKey, params.signal, params.options)
  } else if (provider === 'bing') {
    results = await searchBing(params.query, params.signal, params.options)
  } else {
    // 免费通道：DuckDuckGo 在国内常被反爬拦成验证页，失败时自动回退 Bing 中国站，
    // 不把「被反爬」直接甩给用户；两条都失败时把两边原因一起报出来。
    used = 'duckduckgo'
    try {
      results = await searchDuckDuckGo(params.query, params.signal, params.options)
    } catch (err) {
      if (params.signal.aborted) throw err
      const ddgReason = err instanceof Error ? err.message : String(err)
      try {
        used = 'bing'
        results = await searchBing(params.query, params.signal, params.options)
      } catch (bingErr) {
        const bingReason = bingErr instanceof Error ? bingErr.message : String(bingErr)
        throw new Error(`DuckDuckGo 检索失败：${ddgReason}；Bing 回退也失败：${bingReason}`)
      }
    }
  }
  return { provider: used, results }
}
