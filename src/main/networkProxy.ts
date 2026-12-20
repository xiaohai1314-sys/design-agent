import * as http from 'node:http'
import { session } from 'electron'
import { buildProxyEnv, normalizeProxyUrl, resolveProxyFromEnv } from '@shared/proxyConfig'

/**
 * 主进程网络代理初始化：
 * 1. 让 Electron 默认 session 跟随系统代理（Chromium 网络栈 / net.fetch / 渲染层）；
 * 2. 优先采用环境变量代理（分别保留 HTTP_PROXY / HTTPS_PROXY），否则通过 session.resolveProxy 解析系统代理；
 * 3. 把解析结果写入 process.env（子进程 / Python / Node http 继承）并交给 runtime。
 */

export interface ResolvedSystemProxy {
  proxyUrl: string | null
  httpProxy: string | null
  httpsProxy: string | null
  noProxy: string
  source: 'env' | 'system' | 'direct'
}

/** 用于探测系统代理的代表性地址（PAC 可能按域名返回不同代理，取第一个命中的） */
const PROXY_PROBE_URLS = [
  'https://api.openai.com/',
  'https://api.anthropic.com/',
  'https://www.google.com/'
]

let resolved: ResolvedSystemProxy = {
  proxyUrl: null,
  httpProxy: null,
  httpsProxy: null,
  noProxy: '',
  source: 'direct'
}

/** 单个代理地址转 Chromium 规则值：http 代理用 host:port，https 代理保留协议前缀；凭据不写入规则 */
function toProxyServer(proxyUrl: string): string {
  try {
    const u = new URL(proxyUrl)
    return u.protocol === 'http:' ? u.host : `${u.protocol}//${u.host}`
  } catch {
    return proxyUrl
  }
}

/** Chromium proxyRules：HTTP / HTTPS 代理不同时用 "http=a;https=b" 分别指定 */
function toChromiumProxyRules(httpProxy: string | null, httpsProxy: string | null): string {
  const httpServer = httpProxy ? toProxyServer(httpProxy) : ''
  const httpsServer = httpsProxy ? toProxyServer(httpsProxy) : ''
  if (httpServer && httpsServer && httpServer !== httpsServer) {
    return `http=${httpServer};https=${httpsServer}`
  }
  return httpsServer || httpServer
}

function applyNodeProxyEnv(
  httpProxy: string | null,
  httpsProxy: string | null,
  noProxy: string
): void {
  const env = buildProxyEnv({ httpProxy, httpsProxy, noProxy })
  if (Object.keys(env).length === 0) return
  for (const [k, v] of Object.entries(env)) process.env[k] = v
  // Node 24：让 node:http / node:https 客户端（electron-updater 等）也走环境变量代理
  try {
    ;(http as unknown as { setGlobalProxyFromEnv?: () => void }).setGlobalProxyFromEnv?.()
  } catch {
    // 旧版本 Node 无此 API 时忽略
  }
}

export async function initSystemProxy(): Promise<ResolvedSystemProxy> {
  const fromEnv = resolveProxyFromEnv(process.env)
  let httpProxy: string | null = null
  let httpsProxy: string | null = null
  let source: ResolvedSystemProxy['source'] = 'direct'
  try {
    const ses = session.defaultSession
    if (fromEnv.proxyUrl) {
      // 环境变量代理：分别保留 HTTP_PROXY / HTTPS_PROXY
      httpProxy = fromEnv.httpProxy
      httpsProxy = fromEnv.httpsProxy
      source = 'env'
      await ses.setProxy({
        proxyRules: toChromiumProxyRules(httpProxy, httpsProxy),
        ...(fromEnv.noProxy ? { proxyBypassRules: fromEnv.noProxy } : {})
      })
    } else {
      await ses.setProxy({ mode: 'system' })
      for (const url of PROXY_PROBE_URLS) {
        try {
          const raw = await ses.resolveProxy(url)
          const normalized = normalizeProxyUrl(raw)
          if (normalized) {
            httpProxy = normalized
            httpsProxy = normalized
            source = 'system'
            break
          }
        } catch {
          // 单个探测地址失败不影响继续尝试
        }
      }
    }
  } catch {
    // 代理配置失败不阻断启动：按直连处理
  }
  resolved = {
    proxyUrl: httpsProxy ?? httpProxy,
    httpProxy,
    httpsProxy,
    noProxy: fromEnv.noProxy ?? '',
    source
  }
  applyNodeProxyEnv(httpProxy, httpsProxy, resolved.noProxy)
  return resolved
}

/** 传给 runtime utilityProcess 的代理环境变量 */
export function getRuntimeProxyEnv(): Record<string, string> {
  return buildProxyEnv({
    httpProxy: resolved.httpProxy,
    httpsProxy: resolved.httpsProxy,
    noProxy: resolved.noProxy
  })
}

export function getResolvedProxy(): ResolvedSystemProxy {
  return { ...resolved }
}
