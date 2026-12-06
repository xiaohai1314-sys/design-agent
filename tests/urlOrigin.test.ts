import { describe, expect, it } from 'vitest'
import { sameOrigin } from '../src/shared/urlOrigin'

describe('sameOrigin（测活 Key 回填的同源校验）', () => {
  it('协议+主机+端口一致才同源', () => {
    expect(sameOrigin('https://api.example.com/v1', 'https://api.example.com/other')).toBe(true)
    expect(sameOrigin('https://api.example.com/v1', 'https://api.example.com:8443/v1')).toBe(false)
    expect(sameOrigin('https://api.example.com/v1', 'http://api.example.com/v1')).toBe(false)
    expect(sameOrigin('https://api.example.com/v1', 'https://evil.example.com/v1')).toBe(false)
  })

  it('非法或空地址一律视为不同源', () => {
    expect(sameOrigin('not-a-url', 'https://api.example.com')).toBe(false)
    expect(sameOrigin('', 'https://api.example.com')).toBe(false)
    expect(sameOrigin(undefined, undefined)).toBe(false)
  })
})
