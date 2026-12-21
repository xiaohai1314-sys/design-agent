import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ImageGenChannel } from '../src/shared/protocol'

/**
 * 直连图生图的参考图裁剪：有参考图时走 kind=edit，并按渠道 maxRefImages 截断，
 * 避免多图 image[] 被严格渠道 400 拒绝后整条渠道作废。
 */

const calls: Array<{ channel: string; kind: string; refPaths?: string[]; prompt: string }> = []
/** 测试内可控的渠道失败集合（验证「能力不足渠道兜底」路径） */
const failingChannels = new Set<string>()

vi.mock('../src/runtime/tools/imageChannelExec', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/runtime/tools/imageChannelExec')>()
  return {
    ...actual,
    runImageOnChannel: vi.fn(
      async (params: {
        channel: ImageGenChannel
        req: { kind: string; refPaths?: string[]; prompt: string }
      }) => {
        calls.push({
          channel: params.channel.id,
          kind: params.req.kind,
          refPaths: params.req.refPaths,
          prompt: params.req.prompt
        })
        if (failingChannels.has(params.channel.id)) throw new Error('渠道不可用')
        const buf = Buffer.from('png')
        return { buf, bufs: [buf], model: 'm', usedRefCount: params.req.refPaths?.length ?? 0 }
      }
    )
  }
})

const { runImageWithChannelChain } = await import('../src/runtime/tools/imageGenerateCore')

const channel = (patch: Partial<ImageGenChannel>): ImageGenChannel => ({
  id: 'c1',
  name: '渠道',
  enabled: true,
  baseUrl: 'https://api.example.com',
  apiKey: 'sk',
  model: 'seedream-3.0',
  protocol: 'auto',
  ...patch
})

const signal = new AbortController().signal

describe('runImageWithChannelChain 参考图裁剪', () => {
  beforeEach(() => {
    calls.length = 0
  })

  it('未开启裁剪时原样透传全部参考图', async () => {
    await runImageWithChannelChain({
      channels: [channel({ id: 'c1', maxRefImages: 1 })],
      req: { kind: 'edit', prompt: 'p', refPaths: ['a.png', 'b.png', 'c.png'] },
      signal
    })
    expect(calls[0].refPaths).toEqual(['a.png', 'b.png', 'c.png'])
  })

  it('开启裁剪后按渠道 maxRefImages 截断（默认 1）', async () => {
    await runImageWithChannelChain({
      channels: [channel({ id: 'c1' })],
      req: { kind: 'edit', prompt: 'p', refPaths: ['a.png', 'b.png', 'c.png'] },
      signal,
      clampRefsToChannel: true
    })
    expect(calls[0].refPaths).toEqual(['a.png'])
  })

  it('渠道声明多图能力时按声明值保留', async () => {
    await runImageWithChannelChain({
      channels: [channel({ id: 'c1', maxRefImages: 2 })],
      req: { kind: 'edit', prompt: 'p', refPaths: ['a.png', 'b.png', 'c.png'] },
      signal,
      clampRefsToChannel: true
    })
    expect(calls[0].refPaths).toEqual(['a.png', 'b.png'])
  })

  it('方舟渠道默认允许 10 张，三张参考图全保留', async () => {
    await runImageWithChannelChain({
      channels: [channel({ id: 'c1', protocol: 'ark' })],
      req: { kind: 'edit', prompt: 'p', refPaths: ['a.png', 'b.png', 'c.png'] },
      signal,
      clampRefsToChannel: true
    })
    expect(calls[0].refPaths).toHaveLength(3)
  })

  it('单张参考图不裁剪，kind 保持调用方传入值', async () => {
    await runImageWithChannelChain({
      channels: [channel({ id: 'c1' })],
      req: { kind: 'edit', prompt: 'p', refPaths: ['a.png'] },
      signal,
      clampRefsToChannel: true
    })
    expect(calls[0]).toEqual({ channel: 'c1', kind: 'edit', refPaths: ['a.png'], prompt: 'p' })
  })
})

describe('promptByRefCount 按实际送出张数改写提示词', () => {
  beforeEach(() => {
    calls.length = 0
  })

  it('多图提示词在单图渠道裁剪后自动改写为单图措辞', async () => {
    await runImageWithChannelChain({
      channels: [channel({ id: 'single', maxRefImages: 1 })],
      req: {
        kind: 'edit',
        prompt: '严格对照图2（已生成的正视图）',
        refPaths: ['a.png', 'b.png'],
        promptByRefCount: (n) => (n >= 2 ? '严格对照图2（已生成的正视图）' : '以图1为唯一参考')
      },
      signal,
      clampRefsToChannel: true
    })
    expect(calls[0].refPaths).toEqual(['a.png'])
    expect(calls[0].prompt).toBe('以图1为唯一参考')
  })

  it('能力足够渠道保留多图提示词，降级到单图渠道时改写', async () => {
    failingChannels.add('multi')
    try {
      await runImageWithChannelChain({
        channels: [
          channel({ id: 'single', maxRefImages: 1 }),
          channel({ id: 'multi', maxRefImages: 4 })
        ],
        req: {
          kind: 'edit',
          prompt: 'p',
          refPaths: ['a.png', 'b.png'],
          promptByRefCount: (n) => `refs=${n}`
        },
        signal,
        clampRefsToChannel: true
      })
    } finally {
      failingChannels.delete('multi')
    }
    expect(calls.map((c) => c.channel)).toEqual(['multi', 'single'])
    expect(calls.map((c) => c.prompt)).toEqual(['refs=2', 'refs=1'])
  })
})

describe('多参考图的渠道能力路由', () => {
  beforeEach(() => {
    calls.length = 0
  })

  it('参考图 ≥2 张时，能吃下全部参考图的渠道优先（即便配置顺序在后）', async () => {
    await runImageWithChannelChain({
      channels: [channel({ id: 'single', maxRefImages: 1 }), channel({ id: 'multi', maxRefImages: 4 })],
      req: { kind: 'edit', prompt: 'p', refPaths: ['a.png', 'b.png', 'c.png'] },
      signal,
      clampRefsToChannel: true
    })
    expect(calls[0].channel).toBe('multi')
    expect(calls[0].refPaths).toHaveLength(3)
  })

  it('能力足够的首选渠道失败后，仍降级到能力不足渠道并裁剪（不整单失败）', async () => {
    failingChannels.add('multi')
    try {
      await runImageWithChannelChain({
        channels: [
          channel({ id: 'single', maxRefImages: 1 }),
          channel({ id: 'multi', maxRefImages: 4 })
        ],
        req: { kind: 'edit', prompt: 'p', refPaths: ['a.png', 'b.png', 'c.png'] },
        signal,
        clampRefsToChannel: true
      })
    } finally {
      failingChannels.delete('multi')
    }
    // 先试能力足够的 multi（3 张）→ 失败 → 再试 single（裁剪为 1 张）
    expect(calls.map((c) => c.channel)).toEqual(['multi', 'single'])
    expect(calls[0].refPaths).toHaveLength(3)
    expect(calls[1].refPaths).toEqual(['a.png'])
  })

  it('用户显式指定的单次渠道仍置顶，即使参考图能力不足', async () => {
    await runImageWithChannelChain({
      channels: [channel({ id: 'multi', maxRefImages: 4 }), channel({ id: 'single', maxRefImages: 1 })],
      req: { kind: 'edit', prompt: 'p', refPaths: ['a.png', 'b.png', 'c.png'] },
      signal,
      preferredChannelId: 'single',
      clampRefsToChannel: true
    })
    expect(calls[0].channel).toBe('single')
    // 能力不足 → 只送首图，并由 usedRefCount 如实回传
    expect(calls[0].refPaths).toEqual(['a.png'])
  })

  it('单张参考图不触发能力路由，保持原配置顺序', async () => {
    await runImageWithChannelChain({
      channels: [channel({ id: 'first', maxRefImages: 1 }), channel({ id: 'second', maxRefImages: 4 })],
      req: { kind: 'edit', prompt: 'p', refPaths: ['a.png'] },
      signal,
      clampRefsToChannel: true
    })
    expect(calls[0].channel).toBe('first')
  })
})
