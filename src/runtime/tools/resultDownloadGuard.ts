/**
 * 生成结果下载的公共安全防护（视频 / 图生 3D / 深度渠道共用）：
 * SSRF 校验（拒绝内网与本机、可选白名单）与流式限量读取（超限 cancel 防 OOM）。
 * 独立成模块避免 videoChannelExec ↔ meshChannelExec 循环依赖。
 */

function isPrivateHost(hostname: string): boolean {
  const h = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '')
  if (h === 'localhost' || h === '::1' || h.endsWith('.localhost')) return true
  if (/^127(?:\.\d{1,3}){3}$/.test(h) || /^10(?:\.\d{1,3}){3}$/.test(h)) return true
  if (/^192\.168\.\d{1,3}\.\d{1,3}$/.test(h)) return true
  if (/^172\.(1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}$/.test(h)) return true
  return /^(169\.254|0\.|100\.64|192\.0\.0|192\.0\.2|198\.18|198\.51\.100|203\.0\.113)\./.test(h)
}

/** 结果地址 SSRF 防护：拒绝内网/本机；配置白名单时只放行白名单主机 */
export function assertSafeResultUrl(raw: string, allowedHosts?: ReadonlySet<string>): URL {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    throw new Error(`生成结果地址不是合法 URL：${raw.slice(0, 160)}`)
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new Error(`生成结果地址协议不允许：${url.protocol}`)
  }
  if (allowedHosts && !allowedHosts.has(url.hostname.toLowerCase())) {
    throw new Error(`生成结果主机不在白名单：${url.hostname}`)
  }
  if (!allowedHosts && isPrivateHost(url.hostname)) {
    throw new Error(`生成结果地址指向内网或本机，已拒绝：${url.hostname}`)
  }
  return url
}

/** 流式限量读取：超限即 cancel，避免 arrayBuffer 全量落内存 OOM */
export async function readLimitedBuffer(res: Response, maxBytes: number): Promise<Buffer> {
  const declared = Number(res.headers.get('content-length') ?? 0)
  if (Number.isFinite(declared) && declared > maxBytes) {
    throw new Error(`文件超过大小上限 ${Math.round(maxBytes / 1024 / 1024)}MB（声明 ${declared} bytes）`)
  }
  if (!res.body) return Buffer.from(await res.arrayBuffer())
  const reader = res.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    if (!value) continue
    total += value.byteLength
    if (total > maxBytes) {
      await reader.cancel()
      throw new Error(`文件超过大小上限 ${Math.round(maxBytes / 1024 / 1024)}MB`)
    }
    chunks.push(value)
  }
  return Buffer.concat(chunks.map((chunk) => Buffer.from(chunk)), total)
}
