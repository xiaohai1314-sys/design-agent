import { describe, expect, it } from 'vitest'
import type { ImageGenChannel } from '../src/shared/protocol'
import { getVideoVendorMeta } from '../src/shared/videoPresets'
import {
  buildPollUrl,
  buildVideoHeaders,
  buildVideoSubmitBody,
  getByPath,
  parseVideoPoll,
  parseVideoTaskId,
  resolveVideoProtocol,
  runVideoGeneration
} from '../src/runtime/tools/videoChannelExec'

function channel(partial: Partial<ImageGenChannel> = {}): ImageGenChannel {
  return {
    id: 'c1',
    name: '渠道1',
    enabled: true,
    baseUrl: 'https://relay.example.com',
    apiKey: 'sk-test',
    model: 'img-model',
    protocol: 'auto',
    ...partial
  }
}

const proto = resolveVideoProtocol(
  channel({ video: { enabled: true, model: 'kling-v1' } })
)!

describe('videoChannelExec · 协议解析与字段路径', () => {
  it('未启用视频协议 → null；启用后给默认值', () => {
    expect(resolveVideoProtocol(channel())).toBeNull()
    expect(resolveVideoProtocol(channel({ video: { enabled: false } }))).toBeNull()
    expect(proto.model).toBe('kling-v1')
    expect(proto.submitPath).toBe('/videos')
    expect(proto.pollPath).toBe('/videos/{taskId}')
    expect(proto.taskIdField).toBe('id')
    expect(proto.statusField).toBe('status')
    expect(proto.resultField).toBe('video_url')
    expect(proto.firstFrameField).toBe('image')
  })

  it('getByPath 支持嵌套对象与数组下标', () => {
    const obj = { data: { items: [{ url: 'a' }, { url: 'b' }] } }
    expect(getByPath(obj, 'data.items.1.url')).toBe('b')
    expect(getByPath(obj, 'data.missing.x')).toBeUndefined()
    expect(getByPath(null, 'id')).toBeUndefined()
    expect(getByPath({ id: 42 }, 'id')).toBe(42)
  })

  it('buildVideoSubmitBody 带模型/提示词与可配首帧字段', () => {
    expect(buildVideoSubmitBody({ proto, prompt: '镜头推进' })).toEqual({
      model: 'kling-v1',
      prompt: '镜头推进'
    })
    const withFrame = buildVideoSubmitBody({
      proto,
      prompt: '动起来',
      firstFrameDataUrl: 'data:image/png;base64,AA'
    })
    expect(withFrame.image).toBe('data:image/png;base64,AA')
    const custom = resolveVideoProtocol(
      channel({ video: { enabled: true, firstFrameField: 'input_image' } })
    )!
    expect(
      buildVideoSubmitBody({ proto: custom, prompt: 'p', firstFrameDataUrl: 'data:x' })
        .input_image
    ).toBe('data:x')
  })

  it('buildPollUrl 替换 {taskId} 并做 URL 编码', () => {
    expect(buildPollUrl('https://api.example.com/v1', proto, 'task 1')).toBe(
      'https://api.example.com/v1/videos/task%201'
    )
    const seedance = resolveVideoProtocol(
      channel({ video: { enabled: true, preset: 'seedance', model: 'seedance' } })
    )!
    expect(buildPollUrl('https://ark.cn-beijing.volces.com/api/v3', seedance, 't1')).toBe(
      'https://ark.cn-beijing.volces.com/api/v3/contents/generations/tasks/t1'
    )
  })

  it('Veo/Vidu 预设与 token 鉴权修正', () => {
    expect(getVideoVendorMeta('veo')?.resultField).toBe(
      'response.generateVideoResponse.generatedSamples.0.video.uri'
    )
    const vidu = getVideoVendorMeta('vidu')!
    expect(vidu.submitPath).toBe('/ent/v2/video-generation')
    expect(vidu.pollPath).toBe('/ent/v2/video-generation/{taskId}')
    expect(buildVideoHeaders(channel({ apiKey: 'tk' }), vidu).pollHeaders.Authorization).toBe('Token tk')
    expect(buildVideoHeaders(channel({ apiKey: 'tk' }), vidu).pollHeaders.Token).toBeUndefined()
  })

  it('parseVideoTaskId 按字段路径取 id（字符串/数字）', () => {
    expect(parseVideoTaskId({ id: 't-1' }, proto)).toBe('t-1')
    const nested = resolveVideoProtocol(
      channel({ video: { enabled: true, taskIdField: 'data.task_id' } })
    )!
    expect(parseVideoTaskId({ data: { task_id: 123 } }, nested)).toBe('123')
    expect(parseVideoTaskId({ data: {} }, nested)).toBeNull()
  })

  it('parseVideoPoll 状态机：进行中/成功/失败/无状态但有结果', () => {
    expect(parseVideoPoll({ status: 'processing' }, proto).state).toBe('pending')
    expect(parseVideoPoll({ status: 'queued' }, proto).state).toBe('pending')
    const ok = parseVideoPoll({ status: 'succeeded', video_url: 'https://v/x.mp4' }, proto)
    expect(ok).toEqual({ state: 'success', url: 'https://v/x.mp4' })
    const failed = parseVideoPoll({ status: 'failed', error: { message: '额度不足' } }, proto)
    expect(failed.state).toBe('failed')
    if (failed.state === 'failed') expect(failed.message).toBe('额度不足')
    expect(parseVideoPoll({ video_url: 'https://v/y.mp4' }, proto).state).toBe('success')
    const doneNoUrl = parseVideoPoll({ status: 'completed' }, proto)
    expect(doneNoUrl.state).toBe('result_missing')
    if (doneNoUrl.state === 'result_missing') expect(doneNoUrl.message).toContain('video_url')
  })
})

describe('videoChannelExec · 提交→轮询→下载全流程（假 fetch）', () => {
  it('两轮轮询后成功并下载视频字节', async () => {
    const calls: string[] = []
    let pollCount = 0
    const fakeFetch = (async (url: string, init?: RequestInit) => {
      calls.push(`${init?.method ?? 'GET'} ${url}`)
      if (url.endsWith('/videos') && init?.method === 'POST') {
        return new Response(JSON.stringify({ id: 'task-9' }), { status: 200 })
      }
      if (url.includes('/videos/task-9')) {
        pollCount += 1
        return new Response(
          JSON.stringify(
            pollCount < 2
              ? { status: 'processing' }
              : { status: 'succeeded', video_url: 'https://cdn.example.com/out.mp4' }
          ),
          { status: 200 }
        )
      }
      if (url === 'https://cdn.example.com/out.mp4') {
        return new Response(new Uint8Array([1, 2, 3, 4]), { status: 200 })
      }
      throw new Error(`unexpected ${url}`)
    }) as unknown as typeof fetch

    const { buf, model } = await runVideoGeneration({
      channel: channel({ video: { enabled: true, model: 'kling-v1' } }),
      prompt: '镜头缓推',
      signal: new AbortController().signal,
      deps: { fetchFn: fakeFetch, sleep: async () => {}, pollIntervalMs: 1 }
    })
    expect(model).toBe('kling-v1')
    expect(Array.from(buf)).toEqual([1, 2, 3, 4])
    expect(pollCount).toBe(2)
    expect(calls[0]).toContain('POST')
    expect(calls[0]).toContain('/v1/videos')
  })

  it('跨源 302 下载剥离鉴权头并跟随到签名 CDN', async () => {
    const headersByUrl: Record<string, Record<string, string> | undefined> = {}
    const fakeFetch = (async (url: string, init?: RequestInit) => {
      headersByUrl[url] = init?.headers as Record<string, string> | undefined
      if (init?.method === 'POST') {
        return new Response(JSON.stringify({ id: 'poll-task-302' }), { status: 200 })
      }
      if (url.includes('/poll-task-302')) {
        return new Response(
          JSON.stringify({ status: 'succeeded', video_url: 'https://relay.example.com/download-task-302' }),
          { status: 200 }
        )
      }
      if (url === 'https://relay.example.com/download-task-302') {
        return new Response(null, {
          status: 302,
          headers: { Location: 'https://cdn.example.com/signed.mp4' }
        })
      }
      if (url === 'https://cdn.example.com/signed.mp4') {
        return new Response(new Uint8Array([9, 8, 7]), { status: 200 })
      }
      throw new Error(`unexpected ${url}`)
    }) as unknown as typeof fetch

    const { buf } = await runVideoGeneration({
      channel: channel({ video: { enabled: true, model: 'kling-v1' } }),
      prompt: 'p',
      signal: new AbortController().signal,
      deps: { fetchFn: fakeFetch, sleep: async () => {}, pollIntervalMs: 1 }
    })
    expect(Array.from(buf)).toEqual([9, 8, 7])
    expect(headersByUrl['https://relay.example.com/download-task-302']?.Authorization).toBe('Bearer sk-test')
    expect(headersByUrl['https://cdn.example.com/signed.mp4']?.Authorization).toBeUndefined()
  })

  it('提交响应缺任务 id → 报错提示核对 taskIdField', async () => {
    const fakeFetch = (async () =>
      new Response(JSON.stringify({ nope: 1 }), { status: 200 })) as unknown as typeof fetch
    await expect(
      runVideoGeneration({
        channel: channel({ video: { enabled: true } }),
        prompt: 'p',
        signal: new AbortController().signal,
        deps: { fetchFn: fakeFetch, sleep: async () => {} }
      })
    ).rejects.toThrow(/taskIdField/)
  })

  it('轮询返回失败状态 → 抛出渠道错误信息', async () => {
    let first = true
    const fakeFetch = (async (url: string, init?: RequestInit) => {
      if (init?.method === 'POST') {
        return new Response(JSON.stringify({ id: 't' }), { status: 200 })
      }
      if (first) {
        first = false
        return new Response(JSON.stringify({ status: 'failed', message: '内容违规' }), {
          status: 200
        })
      }
      throw new Error('unreachable')
    }) as unknown as typeof fetch
    await expect(
      runVideoGeneration({
        channel: channel({ video: { enabled: true } }),
        prompt: 'p',
        signal: new AbortController().signal,
        deps: { fetchFn: fakeFetch, sleep: async () => {} }
      })
    ).rejects.toThrow(/内容违规/)
  })
})
