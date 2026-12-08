import { DynamicStructuredTool } from '../modelAdapter'
import { z } from 'zod'
import { TOOL_NAMES } from './toolNames'
import { assertSafeResultUrl, readLimitedBuffer } from './resultDownloadGuard'

const FETCH_TIMEOUT_MS = 20_000
const MAX_REDIRECTS = 3
const MAX_BODY_BYTES = 2 * 1024 * 1024
const DEFAULT_MAX_CHARS = 8000

/** 实体与标签清洗：先去掉脚本/样式整块，再剥标签、解常用实体、压空白 */
function htmlToText(html: string): string {
  return html
    .replace(/<script\b[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript\b[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(?:br|\/p|\/div|\/li|\/h[1-6]|\/tr)[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#x27;|&#39;|&apos;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/[ \t\f\v]+/g, ' ')
    .replace(/\n\s*\n+/g, '\n\n')
    .trim()
}

/**
 * 网页正文抓取（受 SSRF 保护）：联网检索只给 360 字短摘要，规范原文/参数表常被截断；
 * 本工具按 URL 取回正文文本，供模型核对具体数值。
 * 安全边界与视频/3D 结果下载同一套：拒绝内网与本机地址、手动跟跳逐跳复检、
 * 只收文本类响应、2MB 流式上限；域名解析到内网不在同步校验范围（由出口网络兜底）。
 */
export function createWebFetchTool(params: {
  signal: AbortSignal
}): DynamicStructuredTool {
  return new DynamicStructuredTool({
    name: TOOL_NAMES.WEB_FETCH,
    description:
      '网页正文抓取工具：输入一个 http/https 链接，取回页面正文纯文本（HTML 会去标签）。用于核对联网检索摘要之外的具体条文、参数表与数值；不要用它抓取内网/本机地址或下载二进制文件。',
    schema: z.object({
      url: z.string().min(1).describe('要抓取的网页链接（http/https）'),
      max_chars: z
        .number()
        .int()
        .min(1000)
        .max(20000)
        .optional()
        .describe('可选：返回正文的最大字符数（1000–20000，缺省 8000）')
    }),
    func: async ({ url, max_chars }) => {
      const limitChars = max_chars ?? DEFAULT_MAX_CHARS
      let target = assertSafeResultUrl(url.trim()).toString()
      const fetchFn = fetch
      let resp: Response | undefined
      for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
        // 每一跳都重新做公网校验：防被 30x 引到本机/内网/云元数据地址
        assertSafeResultUrl(target)
        resp = await fetchFn(target, {
          headers: {
            'User-Agent':
              'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
            Accept: 'text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.5'
          },
          redirect: 'manual',
          signal: AbortSignal.any([params.signal, AbortSignal.timeout(FETCH_TIMEOUT_MS)])
        })
        if (resp.status >= 300 && resp.status < 400) {
          if (hop === MAX_REDIRECTS) throw new Error('网页重定向次数过多')
          const location = resp.headers.get('location')
          if (!location) throw new Error('网页返回重定向但缺少 Location')
          target = new URL(location, target).toString()
          continue
        }
        break
      }
      if (!resp) throw new Error('网页抓取失败：未取得有效响应')
      if (!resp.ok) throw new Error(`网页抓取失败：HTTP ${resp.status}`)

      const ctype = (resp.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase()
      const textLike =
        ctype === '' ||
        ctype.startsWith('text/') ||
        ctype.includes('json') ||
        ctype.includes('xml')
      if (!textLike) {
        throw new Error(`该链接不是文本类内容（Content-Type: ${ctype || '未知'}），web_fetch 只抓取网页正文`)
      }

      const buf = await readLimitedBuffer(resp, MAX_BODY_BYTES)
      const raw = buf.toString('utf8')
      const isHtml = ctype.includes('html') || /<html[\s>]/i.test(raw.slice(0, 2000))
      const body = isHtml ? htmlToText(raw) : raw.replace(/\r\n/g, '\n').trim()
      const titleMatch = isHtml ? /<title[^>]*>([\s\S]*?)<\/title>/i.exec(raw) : null
      const title = titleMatch ? htmlToText(titleMatch[1]) : ''
      const truncated = body.length > limitChars
      const text = truncated ? `${body.slice(0, limitChars)}…（已截断）` : body

      if (!text.trim()) {
        return `页面已抓取（${target}），但没有可读正文（可能是纯前端渲染页或需要登录）。可改用联网检索摘要，或换一个来源。`
      }
      return JSON.stringify(
        {
          url: target,
          ...(title ? { title } : {}),
          chars: text.length,
          truncated,
          text
        },
        null,
        2
      )
    }
  })
}
