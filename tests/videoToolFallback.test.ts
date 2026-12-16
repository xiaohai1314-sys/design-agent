import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createVideoTools } from '../src/runtime/tools/videoTools'
import { pendingVideoTasks, readVideoTaskLedger } from '../src/runtime/tools/videoTaskLedger'

const MP4_MAGIC = Buffer.from([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d, 0, 0, 0, 0])

function twoChannelConfig() {
  return {
    enabled: true,
    baseUrl: 'https://a.example.com',
    apiKey: 'sk-a',
    model: 'm-a',
    channels: [
      {
        id: 'a',
        name: '渠道A',
        enabled: true,
        baseUrl: 'https://a.example.com',
        apiKey: 'sk-a',
        model: 'm-a',
        protocol: 'auto' as const,
        video: { enabled: true, model: 'kling-v1' }
      },
      {
        id: 'b',
        name: '渠道B',
        enabled: true,
        baseUrl: 'https://b.example.com',
        apiKey: 'sk-b',
        model: 'm-b',
        protocol: 'auto' as const,
        video: { enabled: true, model: 'kling-v1' }
      }
    ]
  }
}

const dirs: string[] = []
function tempRoot(): string {
  const d = mkdtempSync(join(tmpdir(), 'video-tool-fallback-'))
  dirs.push(d)
  return d
}

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

describe('generate_video 渠道降级与重复扣费保护', () => {
  it('提交后轮询遇临时网络错误：记 interrupted、不切下一渠道、进入续查列表', async () => {
    vi.useFakeTimers()
    const root = tempRoot()
    const calls: string[] = []
    const fakeFetch = (async (url: string, init?: RequestInit) => {
      calls.push(`${init?.method ?? 'GET'} ${url}`)
      if (init?.method === 'POST' && String(url).startsWith('https://a.example.com')) {
        return new Response(JSON.stringify({ id: 'task-a' }), { status: 200 })
      }
      if (String(url).includes('task-a')) {
        throw new TypeError('fetch failed')
      }
      throw new Error(`unexpected ${url}`)
    }) as unknown as typeof fetch
    vi.stubGlobal('fetch', fakeFetch)

    const tool = createVideoTools({
      rootDir: root,
      imageGenConfig: twoChannelConfig(),
      signal: new AbortController().signal,
      requireApproval: async () => {},
      recordToolData: () => {}
    }).find((t) => t.name === 'generate_video')!

    const assertion = expect(
      tool.func({ prompt: '镜头缓推', video_name: 'v1' }, {} as never, {} as never)
    ).rejects.toThrow(/resume_video_tasks/)
    await vi.advanceTimersByTimeAsync(5000)
    await assertion

    // 不得向渠道 B 重复提交
    expect(calls.some((c) => c.includes('b.example.com'))).toBe(false)
    const ledger = readVideoTaskLedger(root)
    expect(ledger.find((t) => t.taskId === 'task-a')?.status).toBe('interrupted')
    expect(pendingVideoTasks(root).map((t) => t.taskId)).toEqual(['task-a'])
  })

  it('远端已完成但响应缺少结果地址：记 interrupted、不切下一渠道重提', async () => {
    vi.useFakeTimers()
    const root = tempRoot()
    const calls: string[] = []
    const fakeFetch = (async (url: string, init?: RequestInit) => {
      calls.push(`${init?.method ?? 'GET'} ${url}`)
      if (init?.method === 'POST' && String(url).startsWith('https://a.example.com')) {
        return new Response(JSON.stringify({ id: 'task-a' }), { status: 200 })
      }
      if (String(url).includes('task-a')) {
        return new Response(JSON.stringify({ status: 'completed' }), { status: 200 })
      }
      throw new Error(`unexpected ${url}`)
    }) as unknown as typeof fetch
    vi.stubGlobal('fetch', fakeFetch)

    const tool = createVideoTools({
      rootDir: root,
      imageGenConfig: twoChannelConfig(),
      signal: new AbortController().signal,
      requireApproval: async () => {},
      recordToolData: () => {}
    }).find((t) => t.name === 'generate_video')!

    const assertion = expect(
      tool.func({ prompt: '镜头缓推', video_name: 'v3' }, {} as never, {} as never)
    ).rejects.toThrow(/resume_video_tasks/)
    await vi.advanceTimersByTimeAsync(5000)
    await assertion

    expect(calls.some((c) => c.includes('b.example.com'))).toBe(false)
    const ledger = readVideoTaskLedger(root)
    expect(ledger.find((t) => t.taskId === 'task-a')?.status).toBe('interrupted')
    expect(pendingVideoTasks(root).map((t) => t.taskId)).toEqual(['task-a'])
  })

  it('远端明确返回终态失败：记 failed 并继续尝试下一渠道', async () => {
    vi.useFakeTimers()
    const root = tempRoot()
    const calls: string[] = []
    const fakeFetch = (async (url: string, init?: RequestInit) => {
      calls.push(`${init?.method ?? 'GET'} ${url}`)
      if (init?.method === 'POST' && String(url).startsWith('https://a.example.com')) {
        return new Response(JSON.stringify({ id: 'task-a' }), { status: 200 })
      }
      if (String(url).includes('task-a')) {
        return new Response(JSON.stringify({ status: 'failed', message: '内容违规' }), { status: 200 })
      }
      if (init?.method === 'POST' && String(url).startsWith('https://b.example.com')) {
        return new Response(JSON.stringify({ id: 'task-b' }), { status: 200 })
      }
      if (String(url).includes('task-b')) {
        return new Response(
          JSON.stringify({ status: 'succeeded', video_url: 'https://b.example.com/out.mp4' }),
          { status: 200 }
        )
      }
      if (String(url) === 'https://b.example.com/out.mp4') {
        return new Response(MP4_MAGIC, { status: 200 })
      }
      throw new Error(`unexpected ${url}`)
    }) as unknown as typeof fetch
    vi.stubGlobal('fetch', fakeFetch)

    const tool = createVideoTools({
      rootDir: root,
      imageGenConfig: twoChannelConfig(),
      signal: new AbortController().signal,
      requireApproval: async () => {},
      recordToolData: () => {}
    }).find((t) => t.name === 'generate_video')!

    const pending = tool.func({ prompt: '镜头缓推', video_name: 'v2' }, {} as never, {} as never)
    await vi.advanceTimersByTimeAsync(5000)
    await vi.advanceTimersByTimeAsync(5000)
    const result = String(await pending)
    expect(result).toContain('renders/v2.mp4')
    expect(calls.some((c) => c.includes('b.example.com'))).toBe(true)
    const ledger = readVideoTaskLedger(root)
    expect(ledger.find((t) => t.taskId === 'task-a')?.status).toBe('failed')
    expect(ledger.find((t) => t.taskId === 'task-b')?.status).toBe('succeeded')
  })
})
