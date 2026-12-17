import { describe, expect, it as test } from 'vitest'
import { sanitizeVideoProtocol } from '@shared/imageChannels'
import type { ImageGenChannel } from '@shared/protocol'
import type { VideoVendorPreset } from '@shared/videoTypes'
import {
  buildPollUrl,
  buildSubmitUrl,
  buildVideoSubmitBody,
  parseVideoPoll,
  resolveVideoBaseUrl,
  resolveVideoProtocol,
  runVideoGeneration,
  setByPath
} from '../src/runtime/tools/videoChannelExec'

const ch = (
  preset: VideoVendorPreset,
  extra: Record<string, unknown> = {},
  baseUrl = ''
): ImageGenChannel =>
  ({
    id: 'v',
    name: '视频',
    enabled: true,
    baseUrl,
    apiKey: 'test-key-123',
    model: 'test-model',
    protocol: 'auto',
    video: { enabled: true, preset, ...extra }
  }) as ImageGenChannel

describe('视频厂商预设全链路与安全防护', () => {
  test('每个预设空 baseUrl 使用各自默认域名，custom 空 baseUrl 直接报错不跨厂商泄露', () => {
    expect(resolveVideoBaseUrl(ch('kling'), resolveVideoProtocol(ch('kling'))!)).toBe('https://api.klingai.com')
    expect(resolveVideoBaseUrl(ch('runway'), resolveVideoProtocol(ch('runway'))!)).toBe('https://api.dev.runwayml.com')
    expect(resolveVideoBaseUrl(ch('veo'), resolveVideoProtocol(ch('veo'))!)).toBe('https://generativelanguage.googleapis.com')
    expect(resolveVideoBaseUrl(ch('sora'), resolveVideoProtocol(ch('sora'))!)).toBe('https://api.openai.com/v1')
    expect(resolveVideoBaseUrl(ch('wan'), resolveVideoProtocol(ch('wan'))!)).toBe('https://dashscope.aliyuncs.com')
    expect(resolveVideoBaseUrl(ch('vidu'), resolveVideoProtocol(ch('vidu'))!)).toBe('https://api.vidu.cn')
    expect(resolveVideoBaseUrl(ch('seedance'), resolveVideoProtocol(ch('seedance'))!)).toBe('https://ark.cn-beijing.volces.com')
    expect(() => resolveVideoBaseUrl(ch('custom'), resolveVideoProtocol(ch('custom'))!)).toThrow('未配置 baseUrl')
  })

  test('预设继承各自参数字段（尾帧/时长/比例/分辨率），显式覆盖仍优先', () => {
    const kling = resolveVideoProtocol(ch('kling'))!
    expect(kling.lastFrameField).toBe('image_tail')
    expect(kling.durationField).toBe('duration')
    expect(kling.ratioField).toBe('aspect_ratio')
    expect(kling.resolutionField).toBe('mode')

    const customSubmit = resolveVideoProtocol(ch('kling', { submitPath: '/custom/submit', durationField: 'sec' }))!
    expect(customSubmit.submitPath).toBe('/custom/submit')
    expect(customSubmit.durationField).toBe('sec')
  })

  test('setByPath 拒绝原型污染与超大数组下标，且支持点号嵌套写入参数', () => {
    const obj: Record<string, unknown> = {}
    expect(() => setByPath(obj, '__proto__.polluted', true)).toThrow('非法字段路径')
    expect(() => setByPath(obj, 'a.constructor.b', 1)).toThrow('非法字段路径')
    expect(() => setByPath(obj, 'a.prototype.b', 1)).toThrow('非法字段路径')
    expect(() => setByPath(obj, 'a.99.b', 1)).toThrow('数组下标越界')
    expect(({} as Record<string, unknown>).polluted).toBeUndefined()

    const wan = resolveVideoProtocol(ch('wan'))!
    const body = buildVideoSubmitBody({
      proto: wan,
      prompt: '建筑光影延时',
      firstFrameDataUrl: 'data:image/png;base64,AA',
      lastFrameDataUrl: 'data:image/png;base64,BB',
      duration: 5,
      ratio: '1280*720',
      resolution: '720P'
    })
    expect((body.input as Record<string, unknown>).prompt).toBe('建筑光影延时')
    expect((body.input as Record<string, unknown>).img_url).toBe('data:image/png;base64,AA')
    expect((body.input as Record<string, unknown>).last_frame_url).toBe('data:image/png;base64,BB')
    expect((body.parameters as Record<string, unknown>).duration).toBe(5)
    expect((body.parameters as Record<string, unknown>).size).toBe('1280*720')
    expect((body.parameters as Record<string, unknown>).resolution).toBe('720P')
  })

  test('Sora 不二次拼 /v1，轮询完成无直链时自动走 /videos/{taskId}/content 且同源下载带鉴权', async () => {
    const calls: Array<{ url: string; method: string; headers: Record<string, string>; body?: unknown }> = []
    const fakeFetch: typeof fetch = async (input, init) => {
      const url = String(input)
      const headers = (init?.headers ?? {}) as Record<string, string>
      calls.push({
        url,
        method: init?.method ?? 'GET',
        headers,
        body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined
      })
      if (url.endsWith('/v1/videos')) {
        return new Response(JSON.stringify({ id: 'vid_99' }), { status: 200 })
      }
      if (url.endsWith('/v1/videos/vid_99')) {
        return new Response(JSON.stringify({ id: 'vid_99', status: 'completed' }), { status: 200 })
      }
      if (url.endsWith('/v1/videos/vid_99/content')) {
        return new Response(Uint8Array.from([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32]), {
          status: 200
        })
      }
      return new Response('not found', { status: 404 })
    }

    const res = await runVideoGeneration({
      channel: ch('sora', { model: 'sora-2' }, 'https://api.openai.com/v1'),
      prompt: 'drone orbit',
      duration: 8,
      signal: new AbortController().signal,
      deps: { fetchFn: fakeFetch, sleep: async () => {} }
    })

    expect(res.buf.byteLength).toBe(12)
    expect(calls[0].url).toBe('https://api.openai.com/v1/videos')
    expect(calls[1].url).toBe('https://api.openai.com/v1/videos/vid_99')
    expect(calls[2].url).toBe('https://api.openai.com/v1/videos/vid_99/content')
    expect(calls[2].headers.Authorization).toBe('Bearer test-key-123')
  })

  test('Veo 替换 {model}、编码保留 operation /、用 x-goog-api-key 提交与下载，且传 inline image 对象', async () => {
    const calls: Array<{ url: string; headers: Record<string, string>; body?: Record<string, unknown> }> = []
    const fakeFetch: typeof fetch = async (input, init) => {
      const url = String(input)
      calls.push({
        url,
        headers: (init?.headers ?? {}) as Record<string, string>,
        body: typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : undefined
      })
      if (url.includes(':predictLongRunning')) {
        return new Response(JSON.stringify({ name: 'models/veo-3.1/operations/op-1' }), { status: 200 })
      }
      if (url.includes('/operations/op-1')) {
        return new Response(
          JSON.stringify({
            done: true,
            response: {
              generateVideoResponse: {
                generatedSamples: [
                  { video: { uri: 'https://generativelanguage.googleapis.com/v1beta/files/v1:download' } }
                ]
              }
            }
          }),
          { status: 200 }
        )
      }
      return new Response(Uint8Array.from([1, 2, 3, 4]), { status: 200 })
    }

    await runVideoGeneration({
      channel: ch('veo', { model: 'veo-3.1' }),
      prompt: 'architectural walkthrough',
      firstFrameDataUrl: 'data:image/jpeg;base64,/9j/AA==',
      duration: 6,
      ratio: '16:9',
      signal: new AbortController().signal,
      deps: { fetchFn: fakeFetch, sleep: async () => {} }
    })

    expect(calls[0].url).toBe(
      'https://generativelanguage.googleapis.com/v1beta/models/veo-3.1:predictLongRunning'
    )
    expect(calls[0].headers['x-goog-api-key']).toBe('test-key-123')
    expect(calls[0].body?.model).toBeUndefined()
    const inst0 = (calls[0].body?.instances as Array<Record<string, unknown>>)[0]
    expect(inst0.prompt).toBe('architectural walkthrough')
    expect(inst0.image).toEqual({ bytesBase64Encoded: '/9j/AA==', mimeType: 'image/jpeg' })
    expect(calls[1].url).toBe('https://generativelanguage.googleapis.com/v1beta/models/veo-3.1/operations/op-1')
    expect(calls[2].headers['x-goog-api-key']).toBe('test-key-123')
  })

  test('Runway / Wan / Kling / Seedance / Vidu 端点、请求体、轮询头与非同源下载不泄露 Key', async () => {
    // Seedance content 数组结构带 type 且兼容首帧下标 0
    const seedance = resolveVideoProtocol(ch('seedance'))!
    const sBody = buildVideoSubmitBody({
      proto: seedance,
      prompt: 'sunset',
      firstFrameDataUrl: 'data:image/png;base64,AA',
      lastFrameDataUrl: 'data:image/png;base64,BB'
    })
    expect(sBody.prompt).toBeUndefined()
    expect((sBody.content as Array<Record<string, unknown>>)[0]).toEqual({
      type: 'image_url',
      image_url: { url: 'data:image/png;base64,AA' },
      role: 'first_frame'
    })
    expect((sBody.content as Array<Record<string, unknown>>)[1]).toEqual({
      type: 'image_url',
      image_url: { url: 'data:image/png;base64,BB' },
      role: 'last_frame'
    })
    expect((sBody.content as Array<Record<string, unknown>>)[2]).toEqual({
      type: 'text',
      text: 'sunset'
    })

    // Runway 端点与 promptText
    const runway = resolveVideoProtocol(ch('runway'))!
    expect(buildSubmitUrl('https://api.dev.runwayml.com', runway)).toBe('https://api.dev.runwayml.com/v1/image_to_video')
    expect(buildPollUrl('https://api.dev.runwayml.com', runway, 't1')).toBe('https://api.dev.runwayml.com/v1/tasks/t1')
    expect(buildVideoSubmitBody({ proto: runway, prompt: 'pan' }).promptText).toBe('pan')

    // Wan 轮询端点与非同源 CDN 下载不携带 Authorization
    const wanCalls: Array<{ url: string; headers: Record<string, string> }> = []
    await runVideoGeneration({
      channel: ch('wan'),
      prompt: 'clouds',
      signal: new AbortController().signal,
      deps: {
        sleep: async () => {},
        fetchFn: async (input, init) => {
          const url = String(input)
          wanCalls.push({ url, headers: (init?.headers ?? {}) as Record<string, string> })
          if (url.includes('/video-synthesis')) {
            return new Response(JSON.stringify({ output: { task_id: 'w1' } }), { status: 200 })
          }
          if (url.includes('/api/v1/tasks/w1')) {
            return new Response(
              JSON.stringify({ output: { task_status: 'SUCCEEDED', video_url: 'https://cdn.example.com/v.mp4' } }),
              { status: 200 }
            )
          }
          return new Response(Uint8Array.from([1, 2]), { status: 200 })
        }
      }
    })
    expect(wanCalls[0].headers['X-DashScope-Async']).toBe('enable')
    expect(wanCalls[1].url).toBe('https://dashscope.aliyuncs.com/api/v1/tasks/w1')
    expect(wanCalls[1].headers['X-DashScope-Async']).toBeUndefined()
    expect(wanCalls[2].headers.Authorization).toBeUndefined()

    // Kling & Vidu 端点与解析（Kling 成功态为 succeed）
    const kling = resolveVideoProtocol(ch('kling'))!
    expect(buildPollUrl('https://api.klingai.com', kling, 'k1')).toBe('https://api.klingai.com/v1/videos/image2video/k1')
    expect(
      parseVideoPoll({ data: { task_status: 'succeed', task_result: { videos: [{ url: 'https://k.test/v.mp4' }] } } }, kling)
    ).toEqual({ state: 'success', url: 'https://k.test/v.mp4' })

    const vidu = resolveVideoProtocol(ch('vidu'))!
    expect(buildPollUrl('https://api.vidu.cn', vidu, 'vd1')).toBe('https://api.vidu.cn/ent/v2/video-generation/vd1')
    expect(
      parseVideoPoll({ state: 'success', creations: [{ url: 'https://v.test/a.mp4' }] }, vidu)
    ).toEqual({ state: 'success', url: 'https://v.test/a.mp4' })
  })

  test('sanitizeVideoProtocol 校验 preset 白名单并保留 seedField / cameraField', () => {
    expect(sanitizeVideoProtocol({ enabled: true, preset: 'veo' })?.preset).toBe('veo')
    expect(sanitizeVideoProtocol({ enabled: true, preset: 'bogus_vendor' })?.preset).toBeUndefined()
    const custom = sanitizeVideoProtocol({
      enabled: true,
      preset: 'custom',
      seedField: ' parameters.seed ',
      cameraField: ' camera_control '
    })
    expect(custom?.seedField).toBe('parameters.seed')
    expect(custom?.cameraField).toBe('camera_control')
    const empty = sanitizeVideoProtocol({ enabled: true, seedField: '  ', cameraField: '' })
    expect(empty?.seedField).toBeUndefined()
    expect(empty?.cameraField).toBeUndefined()
  })
})
