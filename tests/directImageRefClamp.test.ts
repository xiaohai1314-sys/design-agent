import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ImageGenChannel } from '../src/shared/protocol'

/**
 * 直连图生图的参考图裁剪：有参考图时走 kind=edit，并按渠道 maxRefImages 截断，
 * 避免多图 image[] 被严格渠道 400 拒绝后整条渠道作废。
 */

const calls: Array<{ channel: string; kind: string; refPaths?: string[] }> = []

vi.mock('../src/runtime/tools/imageChannelExec', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/runtime/tools/imageChannelExec')>()
  return {
    ...actual,
    runImageOnChannel: vi.fn(
      async (params: {
        channel: ImageGenChannel
        req: { kind: string; refPaths?: string[] }
      }) => {
        calls.push({
          channel: params.channel.id,
          kind: params.req.kind,
          refPaths: params.req.refPaths
        })
        const buf = Buffer.from('png')
        return { buf, bufs: [buf], model: 'm' }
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
    expect(calls[0]).toEqual({ channel: 'c1', kind: 'edit', refPaths: ['a.png'] })
  })
})
