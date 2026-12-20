import { afterEach, describe, expect, it, vi } from 'vitest'
import { mainFetch } from '../src/main/netFetch'

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('mainFetch', () => {
  it('无 Electron net.fetch 时回退全局 fetch（单测环境）', async () => {
    const stub = vi.fn(async (_input: unknown, _init?: unknown) => new Response('ok', { status: 200 }))
    vi.stubGlobal('fetch', stub)
    const res = await mainFetch(new URL('https://example.com/api'))
    expect(res.status).toBe(200)
    expect(await res.text()).toBe('ok')
    expect(stub).toHaveBeenCalledTimes(1)
    expect(String(stub.mock.calls[0][0])).toBe('https://example.com/api')
  })
})
