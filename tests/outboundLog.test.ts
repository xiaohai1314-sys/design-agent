import { afterEach, describe, expect, it } from 'vitest'
import {
  OUTBOUND_LOG_LIMIT,
  installOutboundMonitor,
  normalizeOutboundMethod,
  pushOutbound,
  sanitizeOutboundUrl,
  type OutboundRecord
} from '../src/shared/outboundLog'

describe('sanitizeOutboundUrl', () => {
  it('去掉查询串、哈希与 userinfo，只留主机与路径', () => {
    expect(
      sanitizeOutboundUrl('https://user:pass@API.Example.com/v1/chat/completions?api_key=secret#x')
    ).toEqual({ host: 'api.example.com', path: '/v1/chat/completions' })
  })

  it('无路径时补 /，并截断超长路径', () => {
    expect(sanitizeOutboundUrl('https://a.com')?.path).toBe('/')
    expect(sanitizeOutboundUrl(`https://a.com/${'x'.repeat(300)}`)?.path).toHaveLength(160)
  })

  it('拒绝非 http(s) 与非法 URL', () => {
    expect(sanitizeOutboundUrl('file:///c:/x')).toBeNull()
    expect(sanitizeOutboundUrl('data:text/plain,hi')).toBeNull()
    expect(sanitizeOutboundUrl('not a url')).toBeNull()
  })
})

describe('normalizeOutboundMethod / pushOutbound', () => {
  it('方法统一大写并兜底 GET', () => {
    expect(normalizeOutboundMethod('post')).toBe('POST')
    expect(normalizeOutboundMethod(undefined)).toBe('GET')
    expect(normalizeOutboundMethod('IN VALID')).toBe('GET')
  })

  it('新的在前，超过上限丢弃最旧', () => {
    const rec = (n: number): OutboundRecord => ({
      at: n,
      source: 'main',
      method: 'GET',
      host: 'a.com',
      path: `/${n}`
    })
    let list: OutboundRecord[] = []
    for (let i = 0; i < OUTBOUND_LOG_LIMIT + 5; i++) list = pushOutbound(list, rec(i))
    expect(list).toHaveLength(OUTBOUND_LOG_LIMIT)
    expect(list[0].path).toBe(`/${OUTBOUND_LOG_LIMIT + 4}`)
    expect(list[list.length - 1].path).toBe('/5')
  })
})

describe('installOutboundMonitor', () => {
  const original = globalThis.fetch
  afterEach(() => {
    globalThis.fetch = original
  })

  it('包装 fetch 上报一次，重复安装不叠加', async () => {
    let calls = 0
    globalThis.fetch = (async () => {
      calls++
      return new Response('ok')
    }) as typeof fetch
    const seen: string[] = []
    installOutboundMonitor((url, method) => seen.push(`${method} ${url}`))
    await fetch('https://api.example.com/v1/chat?key=secret', { method: 'POST' })
    installOutboundMonitor(() => {
      throw new Error('不应再次包装')
    })
    await fetch('https://api.example.com/v1/chat')
    expect(seen).toEqual([
      'POST https://api.example.com/v1/chat?key=secret',
      'GET https://api.example.com/v1/chat'
    ])
    expect(calls).toBe(2)
  })
})
