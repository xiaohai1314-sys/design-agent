import { describe, expect, it as test, vi, afterEach } from 'vitest'
import { readLimitedBuffer, assertSafeResultUrl } from '../src/runtime/tools/resultDownloadGuard'
import { RegulationCorpusService } from '../src/main/regulationCorpusService'

function limitedRes(chunks: Uint8Array[], headers: Record<string, string> = {}): Response {
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const c of chunks) controller.enqueue(c)
      controller.close()
    }
  })
  return new Response(stream, { headers })
}

describe('readLimitedBuffer 流式限量读取', () => {
  test('正常读取合并全部 chunk', async () => {
    const buf = await readLimitedBuffer(limitedRes([new Uint8Array([1, 2]), new Uint8Array([3])]), 100)
    expect(buf).toEqual(Buffer.from([1, 2, 3]))
  })

  test('超限立即抛错（不等流读完）', async () => {
    await expect(
      readLimitedBuffer(limitedRes([new Uint8Array(50), new Uint8Array(60)]), 64)
    ).rejects.toThrow(/超过大小上限/)
  })

  test('content-length 已声明超限直接拒绝', async () => {
    await expect(
      readLimitedBuffer(limitedRes([new Uint8Array([1])], { 'content-length': '999' }), 64)
    ).rejects.toThrow(/声明/)
  })

  test('没有 body 时退化为 arrayBuffer', async () => {
    await expect(readLimitedBuffer(new Response('hi'), 64)).resolves.toEqual(Buffer.from('hi'))
  })
})

describe('语料拉取 SSRF（受控重定向）', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  function makeService(timeoutMs = 15000): RegulationCorpusService {
    return new RegulationCorpusService({
      userDataDir: 'X:/unused',
      managedDir: 'X:/managed',
      bundledDir: 'X:/bundled',
      defaultDir: 'X:/default',
      resolveFolder: () => 'X:/managed',
      resolveManifestUrl: () => null,
      getStats: async () => ({ folderPath: '', fileCount: 0, chunkCount: 0, sampleFiles: [] }),
      timeoutMs
    })
  }

  const manifestBody = JSON.stringify({
    corpusVersion: '2026.1.1',
    files: { 'a.md': { sha256: '0'.repeat(64) } }
  })

  test('https → http 内网重定向被拒绝', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(null, { status: 302, headers: { location: 'http://169.254.169.254/latest/meta-data' } }))
    )
    await expect(makeService().check('https://cdn.example.com/manifest.json')).resolves.toMatchObject({
      ok: false,
      error: expect.stringMatching(/内网|https/)
    })
    // 只请求了一次原始地址，内网跳转在本地校验就拦下，不会再 fetch
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  test('https → https 公网重定向正常跟随', async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (String(url).startsWith('https://cdn.example.com/')) {
        return new Response(null, { status: 302, headers: { location: 'https://mirror.example.com/manifest.json' } })
      }
      return new Response(manifestBody, { status: 200, headers: { 'content-type': 'application/json' } })
    })
    vi.stubGlobal('fetch', fetchMock)
    const r = await makeService().check('https://cdn.example.com/manifest.json')
    expect(r.ok).toBe(true)
    expect(r.remoteVersion).toBe('2026.1.1')
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  test('重定向次数超过 3 次被拒绝', async () => {
    const fetchMock = vi.fn(async () =>
      new Response(null, { status: 302, headers: { location: 'https://cdn.example.com/next' } })
    )
    vi.stubGlobal('fetch', fetchMock)
    const r = await makeService().check('https://cdn.example.com/manifest.json')
    expect(r.ok).toBe(false)
    expect(r.error).toMatch(/重定向/)
  })

  test('初始清单地址不允许内网 https（assertHttpsUrl 收紧）', () => {
    expect(() => assertSafeResultUrl('https://127.0.0.1/manifest.json')).toThrow()
    expect(() => assertSafeResultUrl('https://169.254.169.254/manifest.json')).toThrow()
  })

  test('清单超过 1MB 被流式限量拒绝', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('x'.repeat(2 * 1024 * 1024), { status: 200 }))
    )
    const r = await makeService().check('https://cdn.example.com/manifest.json')
    expect(r.ok).toBe(false)
    expect(r.error).toMatch(/上限/)
  })
})
