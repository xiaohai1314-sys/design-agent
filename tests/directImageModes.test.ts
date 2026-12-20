import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PNG } from 'pngjs'
import type { ImageGenChannel } from '../src/shared/protocol'

/**
 * 画布生成节点（第二批）运行时编排：高清放大、图层分解、风格迁移、多角度、分镜拼图。
 * 渠道链与落盘用 mock 记录调用参数；高清放大与分镜拼图走真实像素实现（校验尺寸/拼图）。
 */

const chainCalls: Array<Record<string, unknown>> = []
const saveCalls: Array<Record<string, unknown>> = []
let candidateChannels: ImageGenChannel[] = []

function pngBuf(w: number, h: number, v = 128): Buffer {
  const png = new PNG({ width: w, height: h })
  png.data.fill(v)
  return PNG.sync.write(png)
}

const OUT_PNG = pngBuf(4, 4, 200)

vi.mock('../src/runtime/tools/imageGenerateCore', () => ({
  resolveCandidateImageChannels: vi.fn(() => candidateChannels),
  runImageWithChannelChain: vi.fn(async (params: Record<string, unknown>) => {
    chainCalls.push(params)
    const req = params.req as { refPaths?: string[]; prompt?: string; kind?: string }
    return {
      buf: OUT_PNG,
      bufs: [OUT_PNG],
      channel: { id: 'c1', name: '渠道' },
      model: 'm1',
      usedRefCount: req.refPaths?.length ?? 0
    }
  }),
  sanitizeImageName: (name?: string) => name ?? 'render_fixed',
  saveRenderedImages: vi.fn((params: Record<string, unknown>) => {
    saveCalls.push(params)
    const bufs = params.bufs as Buffer[]
    return bufs.map((_, i) => `C:/proj/renders/${String(params.safeName)}${i > 0 ? `_${i + 1}` : ''}.png`)
  })
}))

const { runDirectImage } = await import('../src/runtime/directImage')

const dir = mkdtempSync(join(tmpdir(), 'da-direct-modes-'))
const refA = join(dir, 'base.png')
const refB = join(dir, 'style.png')
writeFileSync(refA, pngBuf(4, 4, 100))
writeFileSync(refB, pngBuf(4, 4, 150))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

const signal = new AbortController().signal
const msg = (patch: Record<string, unknown> = {}) =>
  ({
    type: 'direct_image',
    requestId: 'r1',
    rootDir: dir,
    prompt: '',
    ...patch
  }) as never

describe('runDirectImage 生成模式', () => {
  beforeEach(() => {
    chainCalls.length = 0
    saveCalls.length = 0
    candidateChannels = [{ id: 'c1', name: '渠道' } as ImageGenChannel]
  })

  it('高清放大：本地 Lanczos 2×，不调用生图渠道，无渠道配置也可用', async () => {
    candidateChannels = []
    const res = await runDirectImage(
      msg({ mode: 'upscale', refPaths: [refA], upscaleFactor: 2, upscaleSharpen: true }),
      signal
    )
    expect(chainCalls).toHaveLength(0)
    expect(res.paths).toHaveLength(1)
    expect(res.channelName).toBe('本地高清放大')
    expect(res.note).toContain('8×8')
    const saved = saveCalls[0]
    expect(String(saved.sourceTool)).toBe('direct_image_upscale')
    expect(String(saved.safeName)).toMatch(/^高清放大_2x_/)
    const out = PNG.sync.read((saved.bufs as Buffer[])[0])
    expect(out.width).toBe(8)
    expect(out.height).toBe(8)
  })

  it('高清放大缺少底图时明确报错', async () => {
    await expect(runDirectImage(msg({ mode: 'upscale' }), signal)).rejects.toThrow('需要先连入一张底图')
  })

  it('图层分解：调用两次 edit，分别生成主体层与背景层', async () => {
    const res = await runDirectImage(
      msg({ mode: 'layerSplit', refPaths: [refA], prompt: '沙发与茶几' }),
      signal
    )
    expect(chainCalls).toHaveLength(2)
    const reqs = chainCalls.map((c) => c.req as { kind: string; prompt: string; refPaths: string[] })
    expect(reqs[0].kind).toBe('edit')
    expect(reqs[0].refPaths).toEqual([refA])
    expect(reqs[0].prompt).toContain('主体')
    expect(reqs[0].prompt).toContain('沙发与茶几')
    expect(reqs[1].prompt).toContain('背景')
    expect(res.paths).toHaveLength(2)
    expect(res.note).toContain('主体层与背景层')
    expect(String(saveCalls[0].safeName)).toMatch(/^图层_主体_/)
    expect(String(saveCalls[1].safeName)).toMatch(/^图层_背景_/)
  })

  it('风格迁移：单图 + 灯光预设', async () => {
    const res = await runDirectImage(
      msg({ mode: 'styleTransfer', refPaths: [refA], stylePreset: 'night' }),
      signal
    )
    expect(chainCalls).toHaveLength(1)
    const req = chainCalls[0].req as { kind: string; prompt: string; refPaths: string[] }
    expect(req.kind).toBe('edit')
    expect(req.refPaths).toEqual([refA])
    expect(req.prompt).toContain('夜晚')
    expect(res.requestedRefCount).toBe(1)
    expect(String(saveCalls[0].safeName)).toContain('夜景灯光')
  })

  it('风格迁移：连入两张图即风格复刻，两张参考图都送入', async () => {
    const res = await runDirectImage(
      msg({ mode: 'styleTransfer', refPaths: [refA, refB] }),
      signal
    )
    const req = chainCalls[0].req as { prompt: string; refPaths: string[] }
    expect(req.refPaths).toEqual([refA, refB])
    expect(req.prompt).toContain('图2')
    expect(req.prompt).toContain('风格')
    expect(res.requestedRefCount).toBe(2)
    expect(String(saveCalls[0].safeName)).toContain('风格复刻')
  })

  it('风格迁移：无预设、无提示词、无风格参考图时报错', async () => {
    await expect(
      runDirectImage(msg({ mode: 'styleTransfer', refPaths: [refA] }), signal)
    ).rejects.toThrow('请选择灯光/风格预设或填写提示词')
  })

  it('多角度：按所选机位逐个调用，返回多个视角结果', async () => {
    const res = await runDirectImage(
      msg({ mode: 'multiAngle', refPaths: [refA], angles: ['front', 'left45'], prompt: '保持暖光' }),
      signal
    )
    expect(chainCalls).toHaveLength(2)
    const prompts = chainCalls.map((c) => (c.req as { prompt: string }).prompt)
    expect(prompts[0]).toContain('正面')
    expect(prompts[0]).toContain('保持暖光')
    expect(prompts[1]).toContain('左侧45°')
    expect(res.paths).toHaveLength(2)
    expect(res.note).toContain('2 个视角')
    expect(String(saveCalls[0].safeName)).toMatch(/^多角度_正面_/)
    expect(String(saveCalls[1].safeName)).toMatch(/^多角度_左侧45°_/)
  })

  it('多角度：未传 angles 时回落默认四视角', async () => {
    const res = await runDirectImage(msg({ mode: 'multiAngle', refPaths: [refA] }), signal)
    expect(chainCalls).toHaveLength(4)
    expect(res.paths).toHaveLength(4)
  })

  it('分镜拼图：无参考图走文生图逐格生成并自动拼图', async () => {
    const res = await runDirectImage(
      msg({ mode: 'storyboard', prompt: '清晨客厅\n午后阅读\n夜晚灯光', storyboardShots: 3 }),
      signal
    )
    expect(chainCalls).toHaveLength(3)
    const reqs = chainCalls.map((c) => c.req as { kind: string; prompt: string; refPaths?: string[] })
    expect(reqs.every((r) => r.kind === 'generate')).toBe(true)
    expect(reqs[0].prompt).toContain('第 1/3 格')
    expect(reqs[0].prompt).toContain('清晨客厅')
    expect(reqs[1].prompt).toContain('午后阅读')
    expect(reqs[2].prompt).toContain('夜晚灯光')
    // 3 格分镜 + 1 张拼图
    expect(res.paths).toHaveLength(4)
    expect(saveCalls).toHaveLength(4)
    expect(String(saveCalls[3].safeName)).toMatch(/^分镜拼图_\d+_3格/)
    const grid = PNG.sync.read((saveCalls[3].bufs as Buffer[])[0])
    expect(grid.width).toBe(3 * 4 + 2 * 12)
    expect(grid.height).toBe(4)
    expect(res.note).toContain('已拼成')
  })

  it('分镜拼图：带参考图时走图生图并保持参考图一致', async () => {
    const res = await runDirectImage(
      msg({
        mode: 'storyboard',
        prompt: '一组镜头',
        refPaths: [refA],
        storyboardShots: 2,
        storyboardCollage: false
      }),
      signal
    )
    expect(chainCalls).toHaveLength(2)
    const req = chainCalls[0].req as { kind: string; refPaths: string[]; prompt: string }
    expect(req.kind).toBe('edit')
    expect(req.refPaths).toEqual([refA])
    expect(req.prompt).toContain('以参考图')
    expect(res.paths).toHaveLength(2)
    expect(res.note).not.toContain('拼图')
  })

  it('分镜拼图缺少描述时报错', async () => {
    await expect(runDirectImage(msg({ mode: 'storyboard' }), signal)).rejects.toThrow(
      '请填写分镜故事'
    )
  })
})
