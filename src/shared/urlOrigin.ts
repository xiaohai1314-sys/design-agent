/**
 * 判断两个 URL 是否同源（协议 + 主机 + 端口）。
 * 用于「已保存的密钥只在请求地址与保存地址同源时回填」，防止把真实 Key 发往任意地址。
 */
export function sameOrigin(a: string | undefined | null, b: string | undefined | null): boolean {
  if (!a?.trim() || !b?.trim()) return false
  try {
    return new URL(a).origin === new URL(b).origin
  } catch {
    return false
  }
}
