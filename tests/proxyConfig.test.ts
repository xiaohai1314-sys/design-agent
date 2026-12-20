import { describe, expect, it } from 'vitest'
import {
  buildProxyEnv,
  normalizeProxyUrl,
  readProxyFromEnv,
  resolveProxyFromEnv
} from '../src/shared/proxyConfig'

describe('normalizeProxyUrl', () => {
  it('解析 Electron resolveProxy 返回值', () => {
    expect(normalizeProxyUrl('PROXY 127.0.0.1:7890')).toBe('http://127.0.0.1:7890')
    expect(normalizeProxyUrl('PROXY 127.0.0.1:7890; DIRECT')).toBe('http://127.0.0.1:7890')
    expect(normalizeProxyUrl('HTTPS proxy.corp:443; DIRECT')).toBe('http://proxy.corp:443')
    expect(normalizeProxyUrl('DIRECT')).toBeNull()
  })

  it('解析 host:port 与完整 URL', () => {
    expect(normalizeProxyUrl('127.0.0.1:7890')).toBe('http://127.0.0.1:7890')
    expect(normalizeProxyUrl('http://user:pass@127.0.0.1:7890')).toBe('http://user:pass@127.0.0.1:7890')
    expect(normalizeProxyUrl('https://proxy.example.com:8443')).toBe('https://proxy.example.com:8443')
    expect(normalizeProxyUrl('socks5://127.0.0.1:1080')).toBeNull()
    expect(normalizeProxyUrl('SOCKS5 127.0.0.1:1080; DIRECT')).toBeNull()
  })

  it('非法或空值返回 null', () => {
    expect(normalizeProxyUrl('')).toBeNull()
    expect(normalizeProxyUrl(undefined)).toBeNull()
    expect(normalizeProxyUrl('not a proxy')).toBeNull()
    expect(normalizeProxyUrl('ftp://proxy:21')).toBeNull()
  })
})

describe('环境变量代理', () => {
  it('分别配置 HTTP_PROXY / HTTPS_PROXY 时各自保留，缺一项才回退', () => {
    expect(resolveProxyFromEnv({ HTTPS_PROXY: 'http://h:1', HTTP_PROXY: 'http://h:2' })).toEqual({
      proxyUrl: 'http://h:1',
      httpProxy: 'http://h:2',
      httpsProxy: 'http://h:1',
      noProxy: ''
    })
    // 只配 HTTP_PROXY：HTTPS 也回退使用它
    expect(resolveProxyFromEnv({ HTTP_PROXY: 'http://h:2' })).toEqual({
      proxyUrl: 'http://h:2',
      httpProxy: 'http://h:2',
      httpsProxy: 'http://h:2',
      noProxy: ''
    })
    // ALL_PROXY 作为对应协议的兜底
    expect(resolveProxyFromEnv({ http_proxy: 'http://h:2', all_proxy: 'http://h:3' })).toEqual({
      proxyUrl: 'http://h:3',
      httpProxy: 'http://h:2',
      httpsProxy: 'http://h:3',
      noProxy: ''
    })
    expect(resolveProxyFromEnv({ ALL_PROXY: 'http://h:3', NO_PROXY: 'localhost,127.0.0.1' })).toEqual({
      proxyUrl: 'http://h:3',
      httpProxy: 'http://h:3',
      httpsProxy: 'http://h:3',
      noProxy: 'localhost,127.0.0.1'
    })
    expect(resolveProxyFromEnv({})).toEqual({
      proxyUrl: null,
      httpProxy: null,
      httpsProxy: null,
      noProxy: ''
    })
    expect(readProxyFromEnv({ NO_PROXY: 'a' }).noProxy).toBe('a')
  })

  it('buildProxyEnv 输出 Node 24 环境代理变量', () => {
    const env = buildProxyEnv({ proxyUrl: '127.0.0.1:7890', noProxy: 'localhost' })
    expect(env.NODE_USE_ENV_PROXY).toBe('1')
    expect(env.HTTP_PROXY).toBe('http://127.0.0.1:7890')
    expect(env.HTTPS_PROXY).toBe('http://127.0.0.1:7890')
    expect(env.ALL_PROXY).toBe('http://127.0.0.1:7890')
    expect(env.NO_PROXY).toBe('localhost')
    expect(env.no_proxy).toBe('localhost')
  })

  it('buildProxyEnv 对不同的 HTTP / HTTPS 代理互不覆盖，且不写 ALL_PROXY', () => {
    const env = buildProxyEnv({ httpProxy: 'http://a:8080', httpsProxy: 'http://b:8443' })
    expect(env.HTTP_PROXY).toBe('http://a:8080')
    expect(env.http_proxy).toBe('http://a:8080')
    expect(env.HTTPS_PROXY).toBe('http://b:8443')
    expect(env.https_proxy).toBe('http://b:8443')
    expect(env.ALL_PROXY).toBeUndefined()
    expect(env.NODE_USE_ENV_PROXY).toBe('1')
  })

  it('无代理时返回空对象，不覆盖现有环境', () => {
    expect(buildProxyEnv({ proxyUrl: null })).toEqual({})
    expect(buildProxyEnv({ proxyUrl: 'DIRECT' })).toEqual({})
  })
})

