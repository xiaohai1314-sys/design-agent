import { pathToFileURL } from 'node:url'

/**
 * IPC 来源校验纯逻辑（主进程 / 单测共用，不依赖 Electron 运行时）：
 * 只允许应用自身渲染页面（开发服务器同源，或打包后的 renderer/index.html）调用主进程 IPC。
 */

export interface TrustedRendererConfig {
  /** 开发模式：Vite dev server 地址（同源即可） */
  devServerUrl?: string
  /** 生产模式：renderer/index.html 的 file:// URL */
  rendererFileUrl?: string
}

function normalizeFilePath(pathname: string): string {
  let decoded = pathname
  try {
    decoded = decodeURIComponent(pathname)
  } catch {
    // 保留原始 pathname
  }
  return process.platform === 'win32' ? decoded.toLowerCase() : decoded
}

export function isTrustedRendererUrl(
  rawUrl: string | null | undefined,
  config: TrustedRendererConfig
): boolean {
  if (!rawUrl) return false
  let url: URL
  try {
    url = new URL(rawUrl)
  } catch {
    return false
  }
  if (config.devServerUrl) {
    try {
      const dev = new URL(config.devServerUrl)
      if (url.protocol === dev.protocol && url.origin === dev.origin) return true
    } catch {
      // devServerUrl 非法时忽略该分支
    }
  }
  if (config.rendererFileUrl && url.protocol === 'file:') {
    try {
      const expected = new URL(config.rendererFileUrl)
      if (
        expected.protocol === 'file:' &&
        normalizeFilePath(url.pathname) === normalizeFilePath(expected.pathname) &&
        // 必须同时校验 hostname：file://evil.com/C:/... 指向远端 SMB/UNC 共享，不能放行
        url.hostname.toLowerCase() === expected.hostname.toLowerCase()
      ) {
        return true
      }
    } catch {
      // 忽略
    }
  }
  return false
}

export function buildTrustedRendererConfig(options: {
  packaged: boolean
  devServerUrl?: string
  rendererHtmlPath: string
}): TrustedRendererConfig {
  const devServerUrl = !options.packaged ? options.devServerUrl?.trim() : undefined
  if (devServerUrl) return { devServerUrl }
  return { rendererFileUrl: pathToFileURL(options.rendererHtmlPath).href }
}

export function isTrustedIpcSender(
  event: { senderFrame?: { url?: string } | null } | null | undefined,
  config: TrustedRendererConfig
): boolean {
  return isTrustedRendererUrl(event?.senderFrame?.url, config)
}
