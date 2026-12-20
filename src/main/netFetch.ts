import { createRequire } from 'node:module'
import { join } from 'node:path'

/**
 * 主进程统一网络入口：优先走 Electron Chromium 网络栈（net.fetch），
 * 自动跟随 defaultSession 的系统代理设置；在无 Electron 的单元测试环境回退全局 fetch。
 *
 * 注意：打包版启动时 process.cwd() 往往不是应用目录，必须用当前模块的 __filename 作为
 * createRequire 基准才能解析 Electron 内置模块；只缓存解析成功的结果，失败下次重试。
 */
type NetFetch = (input: string | Request, init?: RequestInit) => Promise<Response>

let netFetchFn: NetFetch | null = null

function resolveNetFetch(): NetFetch | null {
  if (netFetchFn) return netFetchFn
  // 非 Electron 环境（vitest / 纯 Node 脚本）直接回退，不做无谓解析
  if (!process.versions.electron) return null
  try {
    const base =
      typeof __filename === 'string' && __filename
        ? __filename
        : join(process.cwd(), 'package.json')
    const requireFromApp = createRequire(base)
    const electron = requireFromApp('electron') as unknown as {
      net?: { fetch?: NetFetch }
    }
    if (typeof electron?.net?.fetch === 'function') {
      netFetchFn = electron.net.fetch.bind(electron.net)
    }
  } catch {
    // 解析失败不缓存，下次调用重试
  }
  return netFetchFn
}

export async function mainFetch(
  input: string | URL | Request,
  init?: RequestInit
): Promise<Response> {
  const netFetch = resolveNetFetch()
  if (netFetch) {
    const target =
      typeof input === 'string' ? input : input instanceof URL ? input.toString() : input
    return netFetch(target, init)
  }
  return fetch(input, init)
}
