import { protocol } from 'electron'
import { createReadStream, statSync } from 'node:fs'
import { extname } from 'node:path'
import { Readable } from 'node:stream'
import { parseByteRange } from './byteRange'
import { buildPreviewHeaders, parsePreviewPath, previewHostForRoot } from '@shared/previewOrigin'
import { isPathWithinRoot } from '@shared/workspacePaths'

/**
 * 预览协议：把授权目录内的本地文件以 URL 形式交给渲染层 iframe / 媒体元素。
 * 三维交互网页等单文件 HTML 动辄 5~40MB，走 readPreview 的 IPC 整文件读入内存
 * 会卡死渲染层；这里改为浏览器原生按 URL 流式加载。
 *
 * URL 形如 agent-preview://<目录哈希>/<encoded-path>（见 @shared/previewOrigin）。
 * 每个目录一个独立 origin：相对资源仍可解析，跨工作区则因 origin 隔离无法读取。
 * standard 特权让相对资源（./assets/x.png）能正常解析，secure 让它对 iframe 可用。
 *
 * 媒体支持（画布视频节点，第 5 项）：自定义协议源在 vite dev（http 源）与打包版
 * 都可达，file:// 则会被 dev 源拦截；视频播放还需要 Range 请求支持拖动/分段，
 * 因此处理器改为流式响应并实现 bytes Range（206 + Content-Range），
 * 不再整文件读入内存。
 */
export const PREVIEW_SCHEME = 'agent-preview'

// 必须在 app ready 前调用（本模块在 index.ts 顶部导入，导入即执行）
protocol.registerSchemesAsPrivileged([
  {
    scheme: PREVIEW_SCHEME,
    privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true }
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
  '.mov': 'video/quicktime',
  '.m4v': 'video/mp4',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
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
      const parsed = parsePreviewPath(url.pathname)
      if (!parsed) return new Response('preview origin mismatch', { status: 403 })
      // host 必须与 URL 里声明的 root 匹配，且文件必须落在该 root 内；
      // 两个条件合起来保证拿着 A 目录的 origin 无法读 B 目录的文件
      if (
        url.host !== previewHostForRoot(parsed.root) ||
        !isPathWithinRoot(parsed.root, parsed.file)
      ) {
        return new Response('preview origin mismatch', { status: 403 })
      }
      const filePath = parsed.file
      const authorized = assertAuthorizedReadPath(filePath)
      const { size } = statSync(authorized)
      const mime = PREVIEW_MIMES[extname(authorized).toLowerCase()] ?? 'application/octet-stream'
      const origin = request.headers.get('origin')
      const baseHeaders = buildPreviewHeaders(mime, origin)
      if (request.method === 'OPTIONS') {
        return new Response(null, {
          status: 204,
          headers: {
            ...baseHeaders,
            ...(baseHeaders['access-control-allow-origin']
              ? {
                  'access-control-allow-methods': 'GET, HEAD, OPTIONS',
                  'access-control-allow-headers': 'Range, Content-Type'
                }
              : {})
          }
        })
      }
      const streamHeaders = { ...baseHeaders, 'content-type': mime, 'content-length': String(size) }
      if (request.method === 'HEAD') {
        return new Response(null, { status: 200, headers: streamHeaders })
      }
      const range = request.method === 'HEAD' ? null : parseByteRange(request.headers.get('range'), size)
      if (range) {
        const stream = Readable.toWeb(
          createReadStream(authorized, { start: range.start, end: range.end })
        )
        return new Response(stream as unknown as ReadableStream, {
          status: 206,
          headers: {
            ...baseHeaders,
            'content-type': mime,
            'content-length': String(range.end - range.start + 1),
            'content-range': `bytes ${range.start}-${range.end}/${size}`
          }
        })
      }
      const stream = Readable.toWeb(createReadStream(authorized))
      return new Response(stream as unknown as ReadableStream, {
        status: 200,
        headers: {
          ...baseHeaders,
          'content-type': mime,
          'content-length': String(size)
        }
      })
    } catch {
      return new Response('preview unavailable', { status: 403 })
    }
  })
}
