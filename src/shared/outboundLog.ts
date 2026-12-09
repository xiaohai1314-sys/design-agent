/**
 * 外发请求清单：只记录「谁在什么时候请求了哪个主机与路径」，
 * 不记录查询串、请求头、请求体与响应，避免把 Key / 搜索词写进日志。
 */
export type OutboundSource = 'runtime' | 'main' | 'updater'

export interface OutboundRecord {
  at: number
  source: OutboundSource
  method: string
  host: string
  path: string
}

export const OUTBOUND_LOG_LIMIT = 200

/** 只保留 http(s)；去掉 userinfo、查询串与哈希，路径截断到 160 字符 */
export function sanitizeOutboundUrl(raw: string): { host: string; path: string } | null {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return null
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
  const path = (url.pathname || '/').slice(0, 160)
  return { host: url.host.toLowerCase(), path }
}

export function normalizeOutboundMethod(method?: string): string {
  const upper = (method ?? 'GET').toUpperCase()
  return /^[A-Z]{1,10}$/.test(upper) ? upper : 'GET'
}

export function pushOutbound(
  list: OutboundRecord[],
  record: OutboundRecord,
  limit = OUTBOUND_LOG_LIMIT
): OutboundRecord[] {
  const next = [record, ...list]
  return next.length > limit ? next.slice(0, limit) : next
}

/**
 * 包装 globalThis.fetch，把请求 URL 与方法交给 report。
 * 只影响记录，不改变请求本身；已包装过则跳过。
 */
export function installOutboundMonitor(
  report: (url: string, method: string) => void
): void {
  const g = globalThis as typeof globalThis & {
    fetch?: typeof fetch & { __designAgentOutboundWrapped?: boolean }
  }
  const original = g.fetch
  if (typeof original !== 'function' || original.__designAgentOutboundWrapped) return
  const wrapped = (async (
    input: Parameters<typeof fetch>[0],
    init?: Parameters<typeof fetch>[1]
  ): Promise<Response> => {
    try {
      const url =
        typeof input === 'string'
          ? input
          : input instanceof URL
            ? input.href
            : (input as Request).url
      const method =
        init?.method ?? (typeof input === 'object' && 'method' in input ? (input as Request).method : undefined)
      report(url, method ?? 'GET')
    } catch {
      // 记录失败不能影响请求
    }
    return original(input, init)
  }) as typeof fetch & { __designAgentOutboundWrapped?: boolean }
  wrapped.__designAgentOutboundWrapped = true
  g.fetch = wrapped
}
