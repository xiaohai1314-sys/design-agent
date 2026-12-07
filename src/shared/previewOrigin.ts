/**
 * 预览协议的分源规则（纯函数，主进程与渲染层共用）。
 *
 * URL 形如 agent-preview://<root哈希>/__root__/<编码root>/<文件绝对路径>
 * - host 是 root 目录的稳定哈希：每个预览根目录一个独立 origin；
 * - root 显式写进路径，浏览器解析 `./assets/x.png` 这类相对资源时会保留 host 与 root 段，
 *   所以同一预览内的子目录资源仍可加载；
 * - 主进程 handler 校验「文件在 root 内 + host 与 root 匹配」，跨目录因 origin 隔离不可读。
 *
 * 不依赖 node:crypto —— 渲染层也要用它拼 URL。
 */

function hashPath(input: string): string {
  // FNV-1a 64 位；用 BigInt 避免 JS 位运算截断
  let h = 0xcbf29ce484222325n
  const prime = 0x100000001b3n
  const mask = 0xffffffffffffffffn
  for (let i = 0; i < input.length; i++) {
    h ^= BigInt(input.charCodeAt(i))
    h = (h * prime) & mask
  }
  return h.toString(16).padStart(16, '0')
}

const ROOT_MARKER = '/__root__/'

export function normalizePreviewRoot(root: string): string {
  return root.replace(/\\/g, '/').toLowerCase().replace(/\/+$/, '')
}

export function previewHostForRoot(root: string): string {
  return `d${hashPath(normalizePreviewRoot(root)).slice(0, 12)}`
}

export function previewUrlFor(filePath: string, rootDir?: string): string {
  const fileNorm = filePath.replace(/\\/g, '/')
  const normalizedRoot = rootDir ? normalizePreviewRoot(rootDir) : ''
  const fileLower = fileNorm.toLowerCase()
  // 只在文件确实落在传入 rootDir 内时才用它分源。注册表里当前工作目录可能已经
  // 切到子目录（renders/），而预览目标是父目录的交付物；直接用它当 root 会被
  // 主进程的 isPathWithinRoot 拒绝，导致「资料库 / 跨目录 HTML 预览」必报 403。
  const usableRoot =
    normalizedRoot &&
    (fileLower === normalizedRoot || fileLower.startsWith(`${normalizedRoot}/`))
      ? normalizedRoot
      : normalizePreviewRoot(fileNorm.slice(0, fileNorm.lastIndexOf('/')))
  const encodedRoot = encodeURIComponent(usableRoot)
  const encodedFile = encodeURI(fileNorm)
    .replace(/#/g, '%23')
    .replace(/\?/g, '%3F')
  return `agent-preview://${previewHostForRoot(usableRoot)}${ROOT_MARKER}${encodedRoot}/${encodedFile}`
}

export function isAllowedModelCorsOrigin(origin: string | null): origin is string {
  if (!origin) return false
  if (origin === 'null' || origin.startsWith('file://')) return true
  return /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origin)
}

/** 预览响应的安全头：nosniff 防 MIME 嗅探；HTML/SVG/JS 加 CSP；仅对本应用源下的 GLB/GLTF 放开 CORS */
export function buildPreviewHeaders(
  mime: string,
  requestOrigin: string | null
): Record<string, string> {
  const headers: Record<string, string> = {
    'x-content-type-options': 'nosniff',
    'accept-ranges': 'bytes'
  }
  if (/^(text\/html|image\/svg\+xml|text\/javascript|application\/javascript)/i.test(mime)) {
    headers['content-security-policy'] =
      "default-src 'self' data: blob:; script-src 'self' 'unsafe-inline' 'unsafe-eval' blob:; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' data: blob:; connect-src 'self' data: blob:; frame-src 'none'; object-src 'none'; base-uri 'self'"
  }
  if (
    (mime === 'model/gltf-binary' || mime === 'model/gltf+json') &&
    isAllowedModelCorsOrigin(requestOrigin)
  ) {
    headers['access-control-allow-origin'] = requestOrigin
    headers['vary'] = 'Origin'
    headers['cache-control'] = 'private'
  }
  if (/^model\/gltf/i.test(mime)) headers['vary'] = 'Origin'
  return headers
}

/** 解析预览 URL 的 pathname；格式不对返回 null */
export function parsePreviewPath(pathname: string): { root: string; file: string } | null {
  const idx = pathname.indexOf(ROOT_MARKER)
  if (idx < 0) return null
  const rootPart = pathname.slice(idx + ROOT_MARKER.length).split('/')[0]
  const filePart = pathname.slice(idx + ROOT_MARKER.length + rootPart.length + 1)
  if (!rootPart || !filePart) return null
  try {
    return { root: decodeURIComponent(rootPart), file: decodeURIComponent(filePart) }
  } catch {
    return null
  }
}
