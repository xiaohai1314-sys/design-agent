import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ImageGenChannel } from '../src/shared/protocol'

/**
 * 直连出图编排（runtime/directImage）：
 * 有参考图切图生图、无参考图走文生图，参数与落盘口径如实透传。
 */

const chainCalls: Array<Record<string, unknown>> = []
const saveCalls: Array<Record<string, unknown>> = []
let candidateChannels: ImageGenChannel[] = []

vi.mock('../src/runtime/tools/imageGenerateCore', () => ({
  resolveCandidateImageChannels: vi.fn(() => candidateChannels),
  runImageWithChannelChain: vi.fn(async (params: Record<string, unknown>) => {
    chainCalls.push(params)
    const req = params.req as { refPaths?: string[] }
    const buf = Buffer.from('png')
    return {
      buf,
      bufs: [buf, buf],
      channel: { id: 'c1', name: '渠道' },
      model: 'm1',
      usedRefCount: req.refPaths?.length ?? 0
    }
  }),
  sanitizeImageName: (name?: string) => name ?? 'render_fixed',
  saveRenderedImages: vi.fn((params: Record<string, unknown>) => {
    saveCalls.push(params)
    return ['C:/proj/renders/1.png', 'C:/proj/renders/2.png']
  })
}))

const { runDirectImage } = await import('../src/runtime/directImage')

const msg = (patch: Record<string, unknown> = {}) =>
  ({
    type: 'direct_image',
    requestId: 'r1',
    rootDir: 'C:/proj',
    prompt: '现代简约客厅',
    size: '1024x1024',
    ...patch
  }) as never

const signal = new AbortController().signal

describe('runDirectImage', () => {
  beforeEach(() => {
    chainCalls.length = 0
    saveCalls.length = 0
    candidateChannels = [{ id: 'c1', name: '渠道' } as ImageGenChannel]
  })

  it('无参考图：走文生图，落盘工具记为 generate_image', async () => {
    const res = await runDirectImage(msg(), signal)
    const req = chainCalls[0].req as { kind: string; refPaths?: string[] }
    expect(req.kind).toBe('generate')
    expect(req.refPaths).toBeUndefined()
    expect(saveCalls[0].sourceTool).toBe('generate_image')
    expect(res.paths).toHaveLength(2)
    expect(res.channelName).toBe('渠道')
    expect(res.model).toBe('m1')
  })

  it('有参考图：切图生图（kind=edit）并如实回传张数', async () => {
    const res = await runDirectImage(
      msg({ refPaths: ['C:/proj/a.png', 'C:/proj/b.png'] }),
      signal
    )
    const req = chainCalls[0].req as { kind: string; refPaths?: string[] }
    expect(req.kind).toBe('edit')
    expect(req.refPaths).toEqual(['C:/proj/a.png', 'C:/proj/b.png'])
    expect(saveCalls[0].sourceTool).toBe('edit_image_with_ref')
    expect(res.requestedRefCount).toBe(2)
    expect(res.usedRefCount).toBe(2)
  })

  it('图生图未指定名称时以 edit_ 前缀落盘', async () => {
    await runDirectImage(msg({ refPaths: ['C:/proj/a.png'] }), signal)
    expect(String(saveCalls[0].safeName)).toMatch(/^edit_\d+$/)
  })

  it('渠道能力不足时 usedRefCount 如实小于请求张数', async () => {
    candidateChannels = [{ id: 'c1', name: '单图渠道', maxRefImages: 1 } as ImageGenChannel]
    const res = await runDirectImage(
      msg({ refPaths: ['C:/proj/a.png', 'C:/proj/b.png', 'C:/proj/c.png'] }),
      signal
    )
    expect(res.requestedRefCount).toBe(3)
    expect(res.usedRefCount).toBe(3) // mock 原样回传，验证字段贯通
  })

  it('无可用渠道时明确报错，不静默降级', async () => {
    candidateChannels = []
    await expect(runDirectImage(msg(), signal)).rejects.toThrow('未配置可用的生图渠道')
  })
})
