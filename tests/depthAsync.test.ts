import { describe, expect, it } from 'vitest'
import {
  resolveDepthProtocol,
  runDepthEstimation,
  type ResolvedDepthProtocol
} from '../src/runtime/tools/depthChannelExec'
import { testImageChannelConnection } from '../src/main/imageChannelTestService'

/**
 * 深度通道两种模式：
 * - 同步：POST 直接返回深度图或结果字段（既有行为，不能回归）；
 * - 异步：POST 只回任务 id → 轮询到完成 → 取图（本轮新增）。
 */

const BASE64_IMG = 'A'.repeat(200)
/** 200 个 base64 字符解码后是 150 字节（不是 200） */
const IMG_BYTES = Buffer.from(BASE64_IMG, 'base64').length

const proto = (patch: Partial<ResolvedDepthProtocol> = {}): ResolvedDepthProtocol => ({
  model: 'depth-anything',
  submitPath: '/depth',
  imageField: 'image',
  resultField: 'depth_image',
  async: false,
  statusField: 'status',
  pollIntervalMs: 500,
  ...patch
})

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

describe('resolveDepthProtocol 模式判定', () => {
  it('未配置 pollPath/taskIdField 时为同步模式', () => {
    const resolved = resolveDepthProtocol({ enabled: true }, 'm')!
    expect(resolved.async).toBe(false)
  })

  it('两者齐全才进异步模式（只填一半不算）', () => {
    expect(resolveDepthProtocol({ enabled: true, pollPath: '/t/{taskId}' }, 'm')!.async).toBe(false)
    expect(resolveDepthProtocol({ enabled: true, taskIdField: 'id' }, 'm')!.async).toBe(false)
    expect(
      resolveDepthProtocol({ enabled: true, pollPath: '/t/{taskId}', taskIdField: 'id' }, 'm')!.async
    ).toBe(true)
  })

  it('轮询间隔有下限，避免把服务打爆', () => {
    expect(resolveDepthProtocol({ enabled: true, pollIntervalMs: 10 }, 'm')!.pollIntervalMs).toBe(500)
  })
})

describe('runDepthEstimation 同步模式', () => {
  it('直接返回 base64 深度图', async () => {
    const fetchImpl = (async () => json({ depth_image: `data:image/png;base64,${BASE64_IMG}` })) as unknown as typeof fetch
    const bytes = await runDepthEstimation(
      { baseUrl: 'https://d.example.com', apiKey: 'k', proto: proto(), imageDataUrl: 'data:image/png;base64,AA' },
      { fetchImpl }
    )
    expect(bytes.length).toBe(IMG_BYTES)
  })

  it('结果字段缺失时报错，不假装成功', async () => {
    const fetchImpl = (async () => json({ ok: true })) as unknown as typeof fetch
    await expect(
      runDepthEstimation(
        { baseUrl: 'https://d.example.com', apiKey: 'k', proto: proto(), imageDataUrl: 'data:image/png;base64,AA' },
        { fetchImpl }
      )
    ).rejects.toThrow('没找到深度图字段')
  })
})

describe('runDepthEstimation 异步模式', () => {
  const asyncProto = proto({
    async: true,
    submitPath: '/depth/tasks',
    pollPath: '/depth/tasks/{taskId}',
    taskIdField: 'data.task_id',
    resultField: 'data.depth_image',
    statusField: 'data.status'
  })

  it('提交拿任务 id → 轮询两次后取图', async () => {
    const urls: string[] = []
    let pollCount = 0
    const fetchImpl = (async (url: string) => {
      urls.push(url)
      if (url.endsWith('/depth/tasks')) return json({ data: { task_id: 't-1' } })
      pollCount += 1
      if (pollCount === 1) return json({ data: { status: 'processing' } })
      return json({ data: { status: 'succeeded', depth_image: `data:image/png;base64,${BASE64_IMG}` } })
    }) as unknown as typeof fetch

    const bytes = await runDepthEstimation(
      { baseUrl: 'https://d.example.com', apiKey: 'k', proto: asyncProto, imageDataUrl: 'data:image/png;base64,AA' },
      { fetchImpl }
    )
    expect(bytes.length).toBe(IMG_BYTES)
    expect(pollCount).toBe(2)
    // 轮询地址带任务 id
    expect(urls[1]).toBe('https://d.example.com/depth/tasks/t-1')
  })

  it('失败状态直接抛错并带任务 id', async () => {
    const fetchImpl = (async (url: string) => {
      if (url.endsWith('/depth/tasks')) return json({ data: { task_id: 't-2' } })
      return json({ data: { status: 'failed' } })
    }) as unknown as typeof fetch

    await expect(
      runDepthEstimation(
        { baseUrl: 'https://d.example.com', apiKey: 'k', proto: asyncProto, imageDataUrl: 'data:image/png;base64,AA' },
        { fetchImpl }
      )
    ).rejects.toThrow(/深度任务失败.*t-2/)
  })

  it('提交响应缺任务 id 时报错并指出字段路径', async () => {
    const fetchImpl = (async () => json({ data: {} })) as unknown as typeof fetch
    await expect(
      runDepthEstimation(
        { baseUrl: 'https://d.example.com', apiKey: 'k', proto: asyncProto, imageDataUrl: 'data:image/png;base64,AA' },
        { fetchImpl }
      )
    ).rejects.toThrow('data.task_id')
  })

  it('状态字段缺失但结果已就绪时直接取图（兼容不回状态的服务）', async () => {
    const fetchImpl = (async (url: string) => {
      if (url.endsWith('/depth/tasks')) return json({ data: { task_id: 't-3' } })
      return json({ data: { depth_image: `data:image/png;base64,${BASE64_IMG}` } })
    }) as unknown as typeof fetch

    const bytes = await runDepthEstimation(
      { baseUrl: 'https://d.example.com', apiKey: 'k', proto: asyncProto, imageDataUrl: 'data:image/png;base64,AA' },
      { fetchImpl }
    )
    expect(bytes.length).toBe(IMG_BYTES)
  })
})

describe('testImageChannelConnection 深度协议探活前置校验', () => {
  it('baseUrl 为空时明确提示未配置 Base URL，不误报探活地址不安全', async () => {
    const res = await testImageChannelConnection(
      {
        id: 'd1',
        name: '深度测试',
        enabled: true,
        baseUrl: '',
        apiKey: 'sk-test',
        model: 'depth-anything',
        protocol: 'auto',
        depth: { enabled: true, submitPath: '/depth' }
      },
      'depth'
    )
    expect(res.ok).toBe(false)
    expect(res.error).toContain('未配置 Base URL')
    expect(res.error).not.toContain('探活地址不安全')
  })

  it('baseUrl 缺少协议头时提示地址格式无效，不误报探活地址不安全', async () => {
    const res = await testImageChannelConnection(
      {
        id: 'd2',
        name: '深度测试',
        enabled: true,
        baseUrl: 'depth.example.com',
        apiKey: 'sk-test',
        model: 'depth-anything',
        protocol: 'auto',
        depth: { enabled: true, submitPath: '/depth' }
      },
      'depth'
    )
    expect(res.ok).toBe(false)
    expect(res.error).toContain('探活地址格式无效')
    expect(res.error).not.toContain('探活地址不安全')
  })
})
