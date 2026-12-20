/**
 * 代理配置解析（主进程 / runtime 共用纯函数）：
 * - 优先尊重用户环境变量 HTTP_PROXY / HTTPS_PROXY / ALL_PROXY / NO_PROXY；
 * - 没有环境变量时使用主进程通过 Electron session.resolveProxy 解析出的系统代理；
 * - 输出可注入子进程的环境变量，配合 Node 24 的 NODE_USE_ENV_PROXY=1 让内置 fetch 自动走代理。
 */

export interface ProxyEnvInput {
  httpProxy?: string
  httpsProxy?: string
  allProxy?: string
  noProxy?: string
}

export interface ResolvedProxy {
  /** 优先用于 HTTPS 的代理（兼容旧调用方） */
  proxyUrl: string | null
  /** 分别解析出的 HTTP / HTTPS 代理（用户分别配置时保持各自地址） */
  httpProxy: string | null
  httpsProxy: string | null
  noProxy: string
}

/** 把 host:port / PROXY host:port / 完整 URL 归一为 http://host:port；DIRECT、SOCKS 等返回 null */
export function normalizeProxyUrl(raw: string | undefined | null): string | null {
  const text = (raw ?? '').trim()
  if (!text) return null
  if (/^(direct|none)$/i.test(text)) return null
  // Electron resolveProxy 返回形如 "PROXY 127.0.0.1:7890; DIRECT" / "HTTPS proxy:443; DIRECT"
  const first = text
    .split(';')
    .map((part) => part.trim())
    .find(Boolean)
  if (!first) return null
  const prefixed = /^(PROXY|HTTPS?|SOCKS5?|SOCKS4)\s+(.+)$/i.exec(first)
  if (prefixed) {
    const scheme = prefixed[1].toUpperCase()
    // Node 内置 fetch 的代理只支持 HTTP(S) 代理；SOCKS 由 Chromium 网络栈自行处理
    if (scheme.startsWith('SOCKS')) return null
    return withScheme(prefixed[2].trim())
  }
  return withScheme(first)
}

function withScheme(address: string): string | null {
  const addr = address.trim()
  if (!addr || /^(direct|none)$/i.test(addr)) return null
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(addr)) {
    return /^https?:\/\//i.test(addr) ? addr : null
  }
  // host:port（IPv6 需方括号）
  if (/^(\[[^\]]+\]|[^\s/:]+):\d+$/.test(addr)) return `http://${addr}`
  return null
}

/** 从环境变量读取代理配置（大小写都兼容） */
export function readProxyFromEnv(env: NodeJS.ProcessEnv = process.env): ProxyEnvInput {
  const pick = (...names: string[]): string | undefined => {
    for (const name of names) {
      const v = env[name]
      if (typeof v === 'string' && v.trim()) return v.trim()
    }
    return undefined
  }
  return {
    httpsProxy: pick('HTTPS_PROXY', 'https_proxy'),
    httpProxy: pick('HTTP_PROXY', 'http_proxy'),
    allProxy: pick('ALL_PROXY', 'all_proxy'),
    noProxy: pick('NO_PROXY', 'no_proxy')
  }
}

/**
 * 环境变量代理优先；HTTP_PROXY 与 HTTPS_PROXY 分别配置时各自保留，缺一项才回退到 ALL_PROXY / 另一项。
 * 都没有则 proxyUrl 为 null（由调用方再查系统代理）。
 */
export function resolveProxyFromEnv(env: NodeJS.ProcessEnv = process.env): ResolvedProxy {
  const fromEnv = readProxyFromEnv(env)
  const httpOnly = normalizeProxyUrl(fromEnv.httpProxy)
  const httpsOnly = normalizeProxyUrl(fromEnv.httpsProxy)
  const all = normalizeProxyUrl(fromEnv.allProxy)
  const http = httpOnly ?? all ?? httpsOnly
  const https = httpsOnly ?? all ?? httpOnly
  return {
    proxyUrl: https ?? http,
    httpProxy: http,
    httpsProxy: https,
    noProxy: fromEnv.noProxy ?? ''
  }
}

/**
 * 生成子进程/当前进程使用的代理环境变量。
 * - 分别配置的 HTTP_PROXY / HTTPS_PROXY 保持各自地址，不再互相覆盖；
 * - 两者相同时才补 ALL_PROXY 兜底，避免把 HTTP 流量错送到 HTTPS 代理；
 * - 无代理时返回空对象（不覆盖现有环境）。
 */
export function buildProxyEnv(input: {
  proxyUrl?: string | null
  httpProxy?: string | null
  httpsProxy?: string | null
  noProxy?: string
}): Record<string, string> {
  const http = normalizeProxyUrl(
    input.httpProxy ?? input.proxyUrl ?? input.httpsProxy ?? null
  )
  const https = normalizeProxyUrl(
    input.httpsProxy ?? input.proxyUrl ?? input.httpProxy ?? null
  )
  if (!http && !https) return {}
  const out: Record<string, string> = { NODE_USE_ENV_PROXY: '1' }
  if (http) {
    out.HTTP_PROXY = http
    out.http_proxy = http
  }
  if (https) {
    out.HTTPS_PROXY = https
    out.https_proxy = https
  }
  if (http && https && http === https) {
    out.ALL_PROXY = http
    out.all_proxy = http
  }
  const noProxy = (input.noProxy ?? '').trim()
  if (noProxy) {
    out.NO_PROXY = noProxy
    out.no_proxy = noProxy
  }
  return out
}
