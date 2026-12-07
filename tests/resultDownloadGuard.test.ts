import { describe, expect, it as test } from 'vitest'
import {
  assertSafeResultUrl,
  assertSafeResultUrlForChannel
} from '../src/runtime/tools/resultDownloadGuard'

describe('SSRF 防护（resultDownloadGuard）', () => {
  const privateUrls = [
    'http://localhost/m.glb',
    'http://localhost./m.glb', // 尾点绕过
    'http://127.0.0.1./m.glb',
    'http://[::]/m.glb', // IPv6 未指定地址
    'http://[::1]/m.glb',
    'http://[::ffff:127.0.0.1]/m.glb', // IPv4 映射
    'http://[::ffff:169.254.169.254]/latest/meta-data',
    'http://[fd00::1]/m.glb', // 唯一本地地址
    'http://[fe80::1]/m.glb', // 链路本地
    'http://100.100.100.200/latest/meta-data', // 阿里云 IMDS（100.64/10）
    'http://198.19.0.1/m.glb', // 198.18/15
    'http://224.0.0.1/m.glb', // 组播
    'http://0.0.0.0/m.glb',
    'http://255.255.255.255/m.glb',
    'http://169.254.169.254/latest/meta-data',
    'http://172.20.0.1/m.glb',
    'http://192.168.1.1/m.glb'
  ]
  for (const url of privateUrls) {
    test(`拒绝内网/本机地址 ${url}`, () => {
      expect(() => assertSafeResultUrl(url)).toThrow()
    })
  }

  test('放行公网地址', () => {
    expect(assertSafeResultUrl('https://cdn.example.com/m.glb').hostname).toBe('cdn.example.com')
    expect(assertSafeResultUrl('http://100.128.0.1/m.glb').hostname).toBe('100.128.0.1')
    expect(assertSafeResultUrl('http://198.20.0.1/m.glb').hostname).toBe('198.20.0.1')
  })

  test('协议限制', () => {
    expect(() => assertSafeResultUrl('file:///C:/temp/m.glb')).toThrow(/协议/)
    expect(() => assertSafeResultUrl('ftp://example.com/m.glb')).toThrow(/协议/)
  })

  test('白名单只放行名单主机', () => {
    const allow = new Set(['cdn.example.com'])
    expect(assertSafeResultUrl('https://cdn.example.com/m.glb', allow).hostname).toBe('cdn.example.com')
    expect(() => assertSafeResultUrl('https://evil.example.com/m.glb', allow)).toThrow(/白名单/)
  })

  test('渠道自身主机放行（本地 ComfyUI 图床），其他内网主机仍拒绝', () => {
    expect(
      assertSafeResultUrlForChannel('http://127.0.0.1:8188/view?f=a.png', 'http://127.0.0.1:8188')
        .hostname
    ).toBe('127.0.0.1')
    expect(() => assertSafeResultUrlForChannel('http://127.0.0.2/x', 'http://127.0.0.1:8188')).toThrow()
    expect(
      assertSafeResultUrlForChannel('https://cdn.example.com/v.mp4', 'https://api.example.com/v1')
        .hostname
    ).toBe('cdn.example.com')
  })
})
