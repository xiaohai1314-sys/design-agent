import { afterEach, describe, expect, it as test, vi } from 'vitest'
import { runWebSearch } from '../src/shared/webSearch'

const signal = (): AbortSignal => new AbortController().signal

const ddgHtml = `
<div class="result">
  <a class="result__a" href="https://example.com/a">Title A</a>
  <div class="result__extra">no snippet in this block</div>
</div>
<div class="result">
  <a class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fb&amp;rut=1">Title B</a>
  <a class="result__snippet">Snippet B</a>
</div>
<div class="result">
  <a class="result__a" href="javascript:alert(1)">Evil</a>
  <a class="result__snippet">Snippet Evil</a>
</div>
<div class="result">
  <a class="result__a" href="//duckduckgo.com/l/?kh=-1&amp;uddg=https%3A%2F%2Fexample.com%2Fc&amp;rut=2">Title C</a>
  <a class="result__snippet">Snippet C</a>
</div>
`

describe('runWebSearch（联网检索通道）', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  test('DuckDuckGo：摘要只在本条结果内匹配，不跨段错配；过滤非 http(s) URL', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(ddgHtml, { status: 200 }))
    )
    const { provider, results } = await runWebSearch({
      config: { enabled: true, provider: 'duckduckgo', apiKey: '' },
      query: '测试',
      signal: signal()
    })
    expect(provider).toBe('duckduckgo')
    expect(results).toHaveLength(3)
    expect(results[0]).toMatchObject({ title: 'Title A', url: 'https://example.com/a', snippet: '' })
    expect(results[1].url).toBe('https://example.com/b')
    expect(results[1].snippet).toBe('Snippet B')
    // href 里的 &amp; 必须先解码，否则 uddg 不是首个参数时会失配丢结果
    expect(results[2].url).toBe('https://example.com/c')
  })

  test('DuckDuckGo：反爬验证页给出明确错误而不是空结果', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response('<html><body>unusual traffic detected, please verify you are human</body></html>', {
            status: 200
          })
      )
    )
    await expect(
      runWebSearch({
        config: { enabled: true, provider: 'duckduckgo', apiKey: '' },
        query: '测试',
        signal: signal()
      })
    ).rejects.toThrow(/反爬验证/)
  })

  test('Bocha：优先取 summary（更长摘要）', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              data: {
                webPages: {
                  value: [{ name: '博查结果', url: 'https://example.com/x', snippet: '短摘要', summary: '长摘要内容' }]
                }
              }
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          )
      )
    )
    const { provider, results } = await runWebSearch({
      config: { enabled: true, provider: 'bocha', apiKey: 'sk-test' },
      query: '测试',
      signal: signal()
    })
    expect(provider).toBe('bocha')
    expect(results[0].snippet).toBe('长摘要内容')
  })

  test('Tavily：丢弃非 http(s) 的结果 URL', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              results: [
                { title: 'bad', url: 'javascript:alert(1)', content: 'x' },
                { title: 'good', url: 'https://example.com/ok', content: 'y' }
              ]
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          )
      )
    )
    const { results } = await runWebSearch({
      config: { enabled: true, provider: 'tavily', apiKey: 'tvly-test' },
      query: '测试',
      signal: signal()
    })
    expect(results).toHaveLength(1)
    expect(results[0].url).toBe('https://example.com/ok')
  })

  test('maxResults 截断条数；DDG 把 timeRange 映射成 df 参数', async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) =>
      new Response(ddgHtml, { status: 200 })
    )
    vi.stubGlobal('fetch', fetchMock)
    const { results } = await runWebSearch({
      config: { enabled: true, provider: 'duckduckgo', apiKey: '' },
      query: '测试',
      signal: signal(),
      options: { maxResults: 1, timeRange: 'week' }
    })
    expect(results).toHaveLength(1)
    const calledUrl = String(fetchMock.mock.calls[0]?.[0] ?? '')
    expect(calledUrl).toContain('df=w')
  })

  test('博查通道把条数与时间范围映射为 count / freshness', async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) =>
      new Response(JSON.stringify({ data: { webPages: { value: [] } } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      })
    )
    vi.stubGlobal('fetch', fetchMock)
    await runWebSearch({
      config: { enabled: true, provider: 'bocha', apiKey: 'sk-test' },
      query: '测试',
      signal: signal(),
      options: { maxResults: 3, timeRange: 'month' }
    })
    const body = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body ?? '{}')) as {
      count?: number
      freshness?: string
    }
    expect(body.count).toBe(3)
    expect(body.freshness).toBe('oneMonth')
  })

  test('瞬时 5xx 退避后重试一次并采用第二次结果', async () => {
    let calls = 0
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        calls += 1
        if (calls === 1) return new Response('busy', { status: 503 })
        return new Response(
          JSON.stringify({ results: [{ title: 'ok', url: 'https://example.com/x', content: 'body' }] }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      })
    )
    const { provider, results } = await runWebSearch({
      config: { enabled: true, provider: 'tavily', apiKey: 'tvly-test' },
      query: '测试',
      signal: signal()
    })
    expect(calls).toBe(2)
    expect(provider).toBe('tavily')
    expect(results[0]).toMatchObject({ title: 'ok', url: 'https://example.com/x' })
  })
})
