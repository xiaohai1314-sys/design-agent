import { describe, expect, it as test } from 'vitest'
import { normalizeImageGenConfig, sanitizeDepthProtocol } from '../src/shared/imageChannels'
import {
  buildDepthSubmitBody,
  parseDepthResult,
  resolveDepthProtocol,
  runDepthEstimation
} from '../src/runtime/tools/depthChannelExec'

const enabledDepth = { enabled: true }

describe('depth 协议清洗（imageChannels）', () => {
  test('enabled 必须显式 true，字符串字段清洗', () => {
    const out = sanitizeDepthProtocol({
      enabled: true,
      model: ' depth-x ',
      submitPath: '/d',
      imageField: 'img',
      resultField: 'data.depth',
      junk: 1
    })
    expect(out).toEqual({
      enabled: true,
      model: 'depth-x',
      submitPath: '/d',
      imageField: 'img',
      resultField: 'data.depth'
    })
    expect(sanitizeDepthProtocol({ enabled: 1 })?.enabled).toBe(false)
    expect(sanitizeDepthProtocol(null)).toBeUndefined()
  })

  test('异步轮询字段不被规范化剥掉', () => {
    const out = sanitizeDepthProtocol({
      enabled: true,
      pollPath: ' /depth/tasks/{taskId} ',
      taskIdField: 'data.task_id',
      statusField: 'data.status',
      pollIntervalMs: 2500.7
    })
    expect(out?.pollPath).toBe('/depth/tasks/{taskId}')
    expect(out?.taskIdField).toBe('data.task_id')
    expect(out?.statusField).toBe('data.status')
    expect(out?.pollIntervalMs).toBe(2500)
    expect(sanitizeDepthProtocol({ enabled: true, pollIntervalMs: -5 })?.pollIntervalMs).toBeUndefined()
  })

  test('normalizeImageGenConfig 保留 depth 子协议（不被剥掉）', () => {
    const config = normalizeImageGenConfig({
      channels: [
        {
          id: 'c1',
          name: '主渠道',
          enabled: true,
          baseUrl: 'https://api.example.com/v1',
          apiKey: 'k',
          model: 'm',
          depth: {
            enabled: true,
            submitPath: '/depth',
            pollPath: '/depth/tasks/{taskId}',
            taskIdField: 'data.task_id'
          }
        }
      ]
    } as never)
    expect(config.channels?.[0].depth?.enabled).toBe(true)
    expect(config.channels?.[0].depth?.submitPath).toBe('/depth')
    expect(config.channels?.[0].depth?.pollPath).toBe('/depth/tasks/{taskId}')
    expect(config.channels?.[0].depth?.taskIdField).toBe('data.task_id')
  })
})

describe('depthChannelExec resolve / body / parse', () => {
  test('未启用返回 null，启用给默认值', () => {
    expect(resolveDepthProtocol(undefined, 'm')).toBeNull()
    expect(resolveDepthProtocol({ enabled: false }, 'm')).toBeNull()
    expect(resolveDepthProtocol(enabledDepth, 'chan-model')).toEqual({
      model: 'chan-model',
      submitPath: '/depth',
      imageField: 'image',
      resultField: 'depth_image',
      // 未配 pollPath/taskIdField → 同步模式
      async: false,
      pollPath: undefined,
      taskIdField: undefined,
      statusField: 'status',
      pollIntervalMs: 3000
    })
  })

  test('请求体按配置字段名组装', () => {
    const proto = resolveDepthProtocol({ enabled: true, imageField: 'img', model: 'dm' }, 'cm')!
    expect(buildDepthSubmitBody({ proto, imageDataUrl: 'data:image/png;base64,AA' })).toEqual({
      model: 'dm',
      img: 'data:image/png;base64,AA'
    })
  })

  test('结果解析：URL / base64 / 点号路径 / 缺失', () => {
    const proto = resolveDepthProtocol(enabledDepth, 'm')!
    expect(parseDepthResult({ depth_image: 'https://x/d.png' }, proto)).toEqual({
      kind: 'url',
      url: 'https://x/d.png'
    })
    const b64 = 'A'.repeat(200)
    expect(parseDepthResult({ depth_image: b64 }, proto)).toEqual({ kind: 'base64', base64: b64 })
    const nested = resolveDepthProtocol({ enabled: true, resultField: 'data.depth_image' }, 'm')!
    expect(parseDepthResult({ data: { depth_image: 'https://x/d.png' } }, nested).kind).toBe('url')
    expect(parseDepthResult({ other: 1 }, proto)).toEqual({ kind: 'none' })
    expect(parseDepthResult({ depth_image: 'error: bad image' }, proto)).toEqual({ kind: 'none' })
  })
})

describe('depthChannelExec run（注入 fetch）', () => {
  const proto = resolveDepthProtocol(enabledDepth, 'm')!

  test('响应本身是图片时直接用响应体', async () => {
    const bytes = new Uint8Array([1, 2, 3])
    const fetchImpl = (async () =>
      new Response(bytes, { headers: { 'Content-Type': 'image/png' } })) as unknown as typeof fetch
    const out = await runDepthEstimation(
      { baseUrl: 'https://api.example.com/v1', apiKey: 'k', proto, imageDataUrl: 'data:,' },
      { fetchImpl }
    )
    expect(Array.from(out)).toEqual([1, 2, 3])
  })

  test('JSON 里给 URL 时再下载', async () => {
    const fetchImpl = (async (url: string) => {
      if (String(url).includes('/depth')) {
        return new Response(JSON.stringify({ depth_image: 'https://cdn.example.com/d.png' }), {
          headers: { 'Content-Type': 'application/json' }
        })
      }
      return new Response(new Uint8Array([9, 9]), { headers: { 'Content-Type': 'image/png' } })
    }) as unknown as typeof fetch
    const out = await runDepthEstimation(
      { baseUrl: 'https://api.example.com/v1', apiKey: '', proto, imageDataUrl: 'data:,' },
      { fetchImpl }
    )
    expect(Array.from(out)).toEqual([9, 9])
  })

  test('服务报错时抛带状态码的错误', async () => {
    const fetchImpl = (async () =>
      new Response('quota exceeded', { status: 429 })) as unknown as typeof fetch
    await expect(
      runDepthEstimation(
        { baseUrl: 'https://api.example.com', apiKey: '', proto, imageDataUrl: 'data:,' },
        { fetchImpl }
      )
    ).rejects.toThrow(/429/)
  })
})
