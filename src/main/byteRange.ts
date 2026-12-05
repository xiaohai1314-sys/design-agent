/**
 * HTTP bytes Range 头解析（纯函数，供 agent-preview:// 协议的流式媒体响应使用）。
 * 仅支持单段范围；不合法、多段或越界返回 null（调用方回退整流 200 响应）。
 */
export function parseByteRange(
  header: string | null,
  size: number
): { start: number; end: number } | null {
  if (!header || size <= 0) return null
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim())
  if (!m) return null
  let start: number
  let end: number
  if (m[1] === '' && m[2] !== '') {
    const suffix = Number(m[2])
    if (suffix <= 0) return null
    start = Math.max(0, size - suffix)
    end = size - 1
  } else if (m[1] !== '') {
    start = Number(m[1])
    end = m[2] === '' ? size - 1 : Math.min(Number(m[2]), size - 1)
  } else {
    return null
  }
  if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= size) {
    return null
  }
  return { start, end }
}
