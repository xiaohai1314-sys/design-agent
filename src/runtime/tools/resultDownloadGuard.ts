/**
 * 生成结果下载的公共安全防护（视频 / 图生 3D / 深度渠道共用）：
 * SSRF 校验（拒绝内网与本机、可选白名单）与流式限量读取（超限 cancel 防 OOM）。
 * 独立成模块避免 videoChannelExec ↔ meshChannelExec 循环依赖。
 */

function ipv4ToInt(ip: string): number | null {
  const parts = ip.split('.')
  if (parts.length !== 4) return null
  let n = 0
  for (const p of parts) {
    if (!/^\d{1,3}$/.test(p)) return null
    const v = Number(p)
    if (v > 255) return null
    n = n * 256 + v
  }
  return n >>> 0
}

function isPrivateIPv4(ip: string): boolean {
  const n = ipv4ToInt(ip)
  if (n === null) return false
  const inRange = (base: string, bits: number): boolean => {
    const b = ipv4ToInt(base)!
    const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0
    return ((n & mask) >>> 0) === ((b & mask) >>> 0)
  }
  return (
    inRange('0.0.0.0', 8) || // 本网络 / 未指定
    inRange('10.0.0.0', 8) ||
    inRange('100.64.0.0', 10) || // CGNAT，含阿里云 100.100.100.200 IMDS
    inRange('127.0.0.0', 8) ||
    inRange('169.254.0.0', 16) || // link-local / 云厂商 IMDS
    inRange('172.16.0.0', 12) ||
    inRange('192.0.0.0', 24) ||
    inRange('192.168.0.0', 16) ||
    inRange('198.18.0.0', 15) || // 基准测试段，常见于内网映射
    inRange('198.51.100.0', 24) ||
    inRange('203.0.113.0', 24) ||
    inRange('224.0.0.0', 4) || // 组播
    inRange('240.0.0.0', 4) // 保留 + 广播
  )
}

function isPrivateIPv6(h: string): boolean {
  if (h === '::' || h === '::1') return true
  if (/^f[cd][0-9a-f]{0,2}:/.test(h)) return true // fc00::/7 唯一本地地址
  if (/^fe[89ab][0-9a-f]?:/.test(h)) return true // fe80::/10 链路本地
  // IPv4 映射地址：URL 会把 [::ffff:127.0.0.1] 规范成 [::ffff:7f00:1]
  const mapped = /^::ffff:(.+)$/.exec(h)
  if (mapped) {
    const rest = mapped[1]
    if (rest.includes('.')) return isPrivateIPv4(rest)
    const groups = rest.split(':')
    if (groups.length === 2) {
      const hi = parseInt(groups[0], 16)
      const lo = parseInt(groups[1], 16)
      if (Number.isFinite(hi) && Number.isFinite(lo)) {
        const ip = `${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`
        return isPrivateIPv4(ip)
      }
    }
  }
  return false
}

function isPrivateHost(hostname: string): boolean {
  // 尾点形式（localhost. / 127.0.0.1.）绕过所有后缀判断，先统一去掉
  const h = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '')
  if (h === 'localhost' || h.endsWith('.localhost')) return true
  if (h.includes(':')) return isPrivateIPv6(h)
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(h)) return isPrivateIPv4(h)
  // 域名形式：同步校验无法解析 DNS，解析到内网的域名不在本防护范围（由调用方白名单兜底）
  return false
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
  const host = url.hostname.toLowerCase().replace(/\.+$/, '')
  if (allowedHosts) {
    const normalized = new Set([...allowedHosts].map((h) => h.toLowerCase().replace(/\.+$/, '')))
    if (!normalized.has(host)) {
      throw new Error(`生成结果主机不在白名单：${url.hostname}`)
    }
  }
  if (!allowedHosts && isPrivateHost(url.hostname)) {
    throw new Error(`生成结果地址指向内网或本机，已拒绝：${url.hostname}`)
  }
  return url
}

function hostOf(baseUrl: string): string {
  try {
    return new URL(baseUrl).hostname.toLowerCase().replace(/\.+$/, '')
  } catch {
    return ''
  }
}

/**
 * 渠道结果下载校验：除常规 SSRF 防护外，放行「渠道自身 baseUrl 主机」——
 * 本地 ComfyUI / localhost 图床把结果放在自己的地址上，属于用户显式配置的
 * 可信来源，不能按内网地址一律拒绝。
 */
export function assertSafeResultUrlForChannel(
  raw: string,
  channelBaseUrl: string,
  allowedHosts?: ReadonlySet<string>
): URL {
  if (allowedHosts) return assertSafeResultUrl(raw, allowedHosts)
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    throw new Error(`生成结果地址不是合法 URL：${raw.slice(0, 160)}`)
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new Error(`生成结果地址协议不允许：${url.protocol}`)
  }
  const own = hostOf(channelBaseUrl)
  if (own && url.hostname.toLowerCase().replace(/\.+$/, '') === own) return url
  return assertSafeResultUrl(raw)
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
