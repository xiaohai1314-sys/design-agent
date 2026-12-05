import { protocol } from 'electron'
import { readFileSync } from 'node:fs'
import { extname } from 'node:path'

/**
 * 预览协议：把授权目录内的本地文件以 URL 形式交给渲染层 iframe。
 * 三维交互网页等单文件 HTML 动辄 5~40MB，走 readPreview 的 IPC 整文件读入内存
 * 会卡死渲染层；这里改为浏览器原生按 URL 流式加载。
 *
 * URL 形如 agent-preview://file/C:/path/to/page.html（正斜杠、URI 编码）。
 * standard 特权让相对资源（./assets/x.png）能正常解析，secure 让它对 iframe 可用。
 */
export const PREVIEW_SCHEME = 'agent-preview'

// 必须在 app ready 前调用（本模块在 index.ts 顶部导入，导入即执行）
protocol.registerSchemesAsPrivileged([
  {
    scheme: PREVIEW_SCHEME,
    privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true }
  }
])

const PREVIEW_MIMES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.bmp': 'image/bmp',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.glb': 'model/gltf-binary',
  '.gltf': 'model/gltf+json'
}

/**
 * 安装 agent-preview:// 处理器（app ready 后调用）。
 * 每个请求都过 assertAuthorizedReadPath 的目录授权，越权路径返回 403。
 */
export function installPreviewProtocol(assertAuthorizedReadPath: (p: string) => string): void {
  protocol.handle(PREVIEW_SCHEME, async (request) => {
    try {
      const url = new URL(request.url)
      const encoded = url.pathname.replace(/^\/+/, '')
      const filePath = decodeURIComponent(encoded)
      const authorized = assertAuthorizedReadPath(filePath)
      const data = readFileSync(authorized)
      const mime = PREVIEW_MIMES[extname(authorized).toLowerCase()] ?? 'application/octet-stream'
      return new Response(new Uint8Array(data), {
        status: 200,
        headers: { 'content-type': mime }
      })
    } catch {
      return new Response('preview unavailable', { status: 403 })
    }
  })
}
