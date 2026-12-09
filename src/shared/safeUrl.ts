/**
 * URL 属性白名单校验：实体编码（如 java&#x09;script:）解码后属性值可能含控制字符，
 * 不能只 trim/startsWith——先剥掉全部空白与控制字符再比对协议。
 */
export function isSafeUrlAttr(raw: string): boolean {
  const compact = raw.replace(/[\s\u0000- ]+/g, '').toLowerCase()
  if (compact === '' || compact.startsWith('#')) return true // 相对路径 / 锚点
  if (compact.startsWith('http:') || compact.startsWith('https:') || compact.startsWith('mailto:'))
    return true
  if (/^data:image\/(png|jpeg|jpg|gif|webp);base64,/.test(compact)) return true
  // 无协议前缀（冒号不出现在首个 / 前）视为相对路径
  const colon = compact.indexOf(':')
  if (colon < 0) return true
  const slash = compact.indexOf('/')
  return slash >= 0 && slash < colon
}
