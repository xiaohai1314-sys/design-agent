import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PNG } from 'pngjs'
import type { DirectImageProgress, ImageGenChannel } from '../src/shared/protocol'

/**
 * 画布生成节点（第二批）运行时编排：高清放大、图层分解、风格迁移、多角度、分镜拼图。
 * 渠道链与落盘用 mock 记录调用参数；高清放大与分镜拼图走真实像素实现（校验尺寸/拼图）。
 */

const chainCalls: Array<Record<string, unknown>> = []
const saveCalls: Array<Record<string, unknown>> = []
const chainSignals: AbortSignal[] = []
let candidateChannels: ImageGenChannel[] = []
/** 模拟生图耗时（毫秒）：用于断言三视图并行与失败取消 */
let chainDelayMs = 0
let chainInFlight = 0
let maxChainInFlight = 0
let chainFailMatcher: ((params: Record<string, unknown>) => boolean) | null = null
let chainMaxRefsCap: number | null = null

function pngBuf(w: number, h: number, v = 128): Buffer {
  const png = new PNG({ width: w, height: h })
  png.data.fill(v)
  return PNG.sync.write(png)
}

function solidPng(w: number, h: number, r: number, g: number, b: number, a = 255): Buffer {
  const png = new PNG({ width: w, height: h })
  for (let i = 0; i < png.data.length; i += 4) {
    png.data[i] = r
    png.data[i + 1] = g
    png.data[i + 2] = b
    png.data[i + 3] = a
  }
  return PNG.sync.write(png)
}

const OUT_PNG = pngBuf(4, 4, 200)
let chainBuf: Buffer = OUT_PNG

vi.mock('../src/runtime/tools/imageGenerateCore', () => ({
  resolveCandidateImageChannels: vi.fn(() => candidateChannels),
  runImageWithChannelChain: vi.fn(async (params: Record<string, unknown>) => {
    const req = params.req as {
      refPaths?: string[]
      prompt?: string
      promptByRefCount?: (n: number) => string
    }
    const rawRefs = req.refPaths?.length ?? 0
    const usedRefs = chainMaxRefsCap !== null ? Math.min(rawRefs, chainMaxRefsCap) : rawRefs
    // 模拟真实降级链：按渠道能力裁剪参考图，并按实际送出张数改写提示词
    const effective: Record<string, unknown> =
      chainMaxRefsCap !== null || req.promptByRefCount
        ? {
            ...params,
            req: {
              ...req,
              ...(chainMaxRefsCap !== null && req.refPaths
                ? { refPaths: req.refPaths.slice(0, Math.max(1, usedRefs)) }
                : {}),
              ...(req.promptByRefCount ? { prompt: req.promptByRefCount(usedRefs) } : {})
            }
          }
        : params
    chainCalls.push(effective)
    chainSignals.push(params.signal as AbortSignal)
    chainInFlight += 1
    maxChainInFlight = Math.max(maxChainInFlight, chainInFlight)
    try {
      if (chainFailMatcher?.(effective)) throw new Error('渠道挂了')
      if (chainDelayMs > 0) {
        await new Promise<void>((resolve, reject) => {
          const signal = params.signal as AbortSignal | undefined
          if (signal?.aborted) return reject(new Error('已取消'))
          const timer = setTimeout(resolve, chainDelayMs)
          signal?.addEventListener(
            'abort',
            () => {
              clearTimeout(timer)
              reject(new Error('已取消'))
            },
            { once: true }
          )
        })
      }
      return {
        buf: chainBuf,
        bufs: [chainBuf],
        channel: { id: 'c1', name: '渠道' },
        model: 'm1',
        usedRefCount: usedRefs
      }
    } finally {
      chainInFlight -= 1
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
const refC = join(dir, 'gray100.png')
const refD = join(dir, 'gray200.png')
const refRed = join(dir, 'red.png')
writeFileSync(refA, pngBuf(4, 4, 100))
writeFileSync(refB, pngBuf(4, 4, 150))
writeFileSync(refC, solidPng(4, 4, 100, 100, 100))
writeFileSync(refD, solidPng(4, 4, 200, 200, 200))
writeFileSync(refRed, solidPng(4, 4, 255, 0, 0))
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
    chainSignals.length = 0
    chainDelayMs = 0
    chainInFlight = 0
    maxChainInFlight = 0
    chainFailMatcher = null
    chainMaxRefsCap = null
    chainBuf = OUT_PNG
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

  it('图层分解：主体层与背景层并发（上限 2）生成，结果顺序固定为 主体 → 背景', async () => {
    chainDelayMs = 15
    const res = await runDirectImage(
      msg({ mode: 'layerSplit', refPaths: [refA], prompt: '沙发与茶几' }),
      signal
    )
    expect(maxChainInFlight).toBe(2)
    expect(res.paths).toHaveLength(2)
    expect(res.paths[0]).toMatch(/图层_主体_/)
    expect(res.paths[1]).toMatch(/图层_背景_/)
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

  it('风格迁移：双图复刻遇单图渠道且带预设时，提示词切回单图风格迁移', async () => {
    chainMaxRefsCap = 1
    const res = await runDirectImage(
      msg({ mode: 'styleTransfer', refPaths: [refA, refB], stylePreset: 'night' }),
      signal
    )
    const req = chainCalls[0].req as { prompt: string; refPaths: string[] }
    expect(req.refPaths).toEqual([refA])
    expect(req.prompt).not.toContain('图2')
    expect(req.prompt).toContain('夜晚')
    expect(res.usedRefCount).toBe(1)
    expect(res.requestedRefCount).toBe(2)
    expect(res.note).toContain('当前渠道只接收 1 张参考图')
  })

  it('风格迁移：双图复刻遇单图渠道且无预设/提示词时保持原提示词，仅备注说明未生效', async () => {
    chainMaxRefsCap = 1
    const res = await runDirectImage(msg({ mode: 'styleTransfer', refPaths: [refA, refB] }), signal)
    const req = chainCalls[0].req as { prompt: string }
    expect(req.prompt).toContain('图2')
    expect(res.note).toContain('风格参考图未生效')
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

  it('多角度：并发（上限 2）生成并推送进度，结果按所选机位原始顺序落位', async () => {
    chainDelayMs = 15
    const events: DirectImageProgress[] = []
    const res = await runDirectImage(
      msg({ mode: 'multiAngle', refPaths: [refA], angles: ['front', 'left45', 'right45'] }),
      signal,
      (p) => events.push(p)
    )
    expect(maxChainInFlight).toBe(2)
    expect(res.paths).toHaveLength(3)
    expect(res.paths[0]).toMatch(/多角度_正面_/)
    expect(res.paths[1]).toMatch(/多角度_左侧45°_/)
    expect(res.paths[2]).toMatch(/多角度_右侧45°_/)
    // 两个机位同时开始（completed 均为 0），完成顺序不定但 completed 递增到 3
    const starts = events.filter((e) => e.state === 'start').map((e) => e.label)
    expect(starts).toEqual(['正面', '左侧45°', '右侧45°'])
    expect(events.filter((e) => e.state === 'start')[1].completed).toBe(0)
    expect(events.filter((e) => e.state === 'done').map((e) => e.completed)).toEqual([1, 2, 3])
    expect(events.every((e) => e.total === 3)).toBe(true)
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
    // 1 张总览拼图（置顶 paths[0]）+ 3 格分镜
    expect(res.paths).toHaveLength(4)
    expect(res.paths[0]).toMatch(/分镜拼图_\d+_3格/)
    expect(saveCalls).toHaveLength(4)
    expect(String(saveCalls[3].safeName)).toMatch(/^分镜拼图_\d+_3格/)
    const grid = PNG.sync.read((saveCalls[3].bufs as Buffer[])[0])
    expect(grid.width).toBe(3 * 4 + 2 * 12)
    expect(grid.height).toBe(4)
    expect(res.note).toContain('已拼成')
  })

  it('分镜拼图：多格并发（上限 2）生成，拼图与分镜仍按原始顺序排列', async () => {
    chainDelayMs = 15
    const res = await runDirectImage(
      msg({ mode: 'storyboard', prompt: '清晨客厅\n午后阅读\n夜晚灯光', storyboardShots: 3 }),
      signal
    )
    expect(maxChainInFlight).toBe(2)
    expect(res.paths).toHaveLength(4)
    expect(res.paths[0]).toMatch(/分镜拼图_\d+_3格/)
    expect(res.paths[1]).toMatch(/分镜_01_/)
    expect(res.paths[2]).toMatch(/分镜_02_/)
    expect(res.paths[3]).toMatch(/分镜_03_/)
  })

  it('分镜拼图：单格失败时保留其余分镜并拼图，不丢弃已成图', async () => {
    chainFailMatcher = (params) =>
      String((params.req as { prompt?: string }).prompt ?? '').includes('第 2/3 格')
    const events: DirectImageProgress[] = []
    const res = await runDirectImage(
      msg({ mode: 'storyboard', prompt: 'A\nB\nC', storyboardShots: 3 }),
      signal,
      (p) => events.push(p)
    )
    // 1 张 2 格拼图（置顶）+ 2 张成功分镜
    expect(res.paths).toHaveLength(3)
    expect(res.paths[0]).toMatch(/分镜拼图_\d+_2格/)
    expect(res.note).toContain('失败 1 项')
    expect(res.note).toContain('分镜 2/3')
    expect(res.note).toContain('其余 2 张已保留')
    expect(events.some((e) => e.state === 'error' && e.label === '分镜 2/3')).toBe(true)
  })

  it('多角度：单项失败时保留已成功视角并在备注中说明', async () => {
    chainFailMatcher = (params) =>
      String((params.req as { prompt?: string }).prompt ?? '').includes('左侧45°')
    const res = await runDirectImage(
      msg({ mode: 'multiAngle', refPaths: [refA], angles: ['front', 'left45', 'right45'] }),
      signal
    )
    expect(res.paths).toHaveLength(2)
    expect(res.note).toContain('已生成 2 个视角：正面、右侧45°')
    expect(res.note).toContain('失败 1 项')
    expect(res.note).toContain('左侧45°')
  })

  it('图层分解：单层失败时保留已成功图层', async () => {
    chainFailMatcher = (params) =>
      String((params.req as { prompt?: string }).prompt ?? '').includes('背景层')
    const res = await runDirectImage(msg({ mode: 'layerSplit', refPaths: [refA] }), signal)
    expect(res.paths).toHaveLength(1)
    expect(res.paths[0]).toMatch(/图层_主体_/)
    expect(res.note).toContain('失败 1 项')
    expect(res.note).toContain('背景层')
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

describe('runDirectImage 可选项 6 生成模式', () => {
  beforeEach(() => {
    chainCalls.length = 0
    saveCalls.length = 0
    chainSignals.length = 0
    chainDelayMs = 0
    chainInFlight = 0
    maxChainInFlight = 0
    chainFailMatcher = null
    chainMaxRefsCap = null
    chainBuf = OUT_PNG
    candidateChannels = [{ id: 'c1', name: '渠道' } as ImageGenChannel]
  })

  it('多图融合：把 2 张以上参考图送入 edit 并带融合提示词', async () => {
    const res = await runDirectImage(
      msg({ mode: 'fusion', refPaths: [refA, refB], prompt: '客厅 + 卧室' }),
      signal
    )
    expect(chainCalls).toHaveLength(1)
    const req = chainCalls[0].req as { kind: string; refPaths: string[]; prompt: string }
    expect(req.kind).toBe('edit')
    expect(req.refPaths).toEqual([refA, refB])
    expect(req.prompt).toContain('多图融合')
    expect(req.prompt).toContain('图2')
    expect(req.prompt).toContain('客厅 + 卧室')
    expect(res.paths).toHaveLength(1)
    expect(res.requestedRefCount).toBe(2)
    expect(String(saveCalls[0].safeName)).toMatch(/^多图融合_2图_/)
    expect(String(saveCalls[0].sourceTool)).toBe('direct_image_fusion')
  })

  it('多图融合：不足 2 张参考图时报错', async () => {
    await expect(
      runDirectImage(msg({ mode: 'fusion', refPaths: [refA] }), signal)
    ).rejects.toThrow('至少 2 张')
  })

  it('多图融合：渠道裁剪参考图时按实际张数改写提示词（4 图裁成 2 图 → 图1至图2）', async () => {
    chainMaxRefsCap = 2
    const res = await runDirectImage(
      msg({ mode: 'fusion', refPaths: [refA, refB, refC, refD] }),
      signal
    )
    const req = chainCalls[0].req as { prompt: string; refPaths: string[] }
    expect(req.refPaths).toEqual([refA, refB])
    expect(req.prompt).toContain('图1至图2')
    expect(req.prompt).not.toContain('图4')
    expect(res.usedRefCount).toBe(2)
    expect(res.requestedRefCount).toBe(4)
    expect(res.note).toContain('当前渠道只接收 2 张参考图')
  })

  it('多图融合：渠道只收 1 张参考图时提示词不再引用图2', async () => {
    chainMaxRefsCap = 1
    const res = await runDirectImage(
      msg({ mode: 'fusion', refPaths: [refA, refB], prompt: '保留图1构图' }),
      signal
    )
    const req = chainCalls[0].req as { prompt: string; refPaths: string[] }
    expect(req.refPaths).toEqual([refA])
    expect(req.prompt).not.toContain('图2')
    expect(req.prompt).toContain('保留图1构图')
    expect(res.note).toContain('当前渠道只接收 1 张参考图')
  })

  it('叠加混合：本地像素混合，不调用渠道且无渠道配置也可用', async () => {
    candidateChannels = []
    const res = await runDirectImage(
      msg({ mode: 'blend', refPaths: [refC, refD], blendMode: 'normal', blendOpacity: 50 }),
      signal
    )
    expect(chainCalls).toHaveLength(0)
    expect(res.channelName).toBe('本地像素混合')
    expect(res.paths).toHaveLength(1)
    expect(String(saveCalls[0].safeName)).toMatch(/^叠加混合_正常_50%_/)
    expect(String(saveCalls[0].sourceTool)).toBe('direct_image_blend')
    const out = PNG.sync.read((saveCalls[0].bufs as Buffer[])[0])
    expect(out.width).toBe(4)
    expect([out.data[0], out.data[1], out.data[2], out.data[3]]).toEqual([150, 150, 150, 255])
    expect(res.note).toContain('不透明度 50%')
  })

  it('叠加混合：正片叠底 100% 输出相乘结果', async () => {
    const res = await runDirectImage(
      msg({ mode: 'blend', refPaths: [refC, refD], blendMode: 'multiply', blendOpacity: 100 }),
      signal
    )
    expect(chainCalls).toHaveLength(0)
    expect(String(saveCalls[0].safeName)).toMatch(/^叠加混合_正片叠底_100%_/)
    const out = PNG.sync.read((saveCalls[0].bufs as Buffer[])[0])
    // 100 * 200 / 255 = 78.43 -> 78
    expect([out.data[0], out.data[1], out.data[2]]).toEqual([78, 78, 78])
    expect(res.note).toContain('正片叠底')
  })

  it('叠加混合：不足 2 张参考图时报错', async () => {
    await expect(
      runDirectImage(msg({ mode: 'blend', refPaths: [refC] }), signal)
    ).rejects.toThrow('至少 2 张')
  })

  it('通道迁移：色彩通道本地迁移，保留底图明暗', async () => {
    candidateChannels = []
    const res = await runDirectImage(
      msg({ mode: 'channelTransfer', refPaths: [refC, refRed], channelMode: 'color', channelStrength: 100 }),
      signal
    )
    expect(chainCalls).toHaveLength(0)
    expect(res.channelName).toBe('本地通道迁移')
    expect(String(saveCalls[0].safeName)).toMatch(/^通道迁移_色彩通道_100%_/)
    expect(String(saveCalls[0].sourceTool)).toBe('direct_image_channel_transfer')
    const out = PNG.sync.read((saveCalls[0].bufs as Buffer[])[0])
    // 底图灰度 100 明度 + 源图纯红 (明度 76.245) 色差：r 饱和到 255，g/b 100-76.245=23.755 -> 24
    expect([out.data[0], out.data[1], out.data[2]]).toEqual([255, 24, 24])
    expect(res.note).toContain('色彩通道')
    expect(res.note).toContain('强度 100%')
  })

  it('通道迁移：RGB 通道按强度混合', async () => {
    const res = await runDirectImage(
      msg({ mode: 'channelTransfer', refPaths: [refC, refRed], channelMode: 'rgb', channelStrength: 50 }),
      signal
    )
    expect(chainCalls).toHaveLength(0)
    expect(String(saveCalls[0].safeName)).toMatch(/^通道迁移_RGB 通道_50%_/)
    const out = PNG.sync.read((saveCalls[0].bufs as Buffer[])[0])
    // r: 100 + (255-100)*0.5 = 177.5 -> 178；g/b: 100 + (0-100)*0.5 = 50
    expect([out.data[0], out.data[1], out.data[2]]).toEqual([178, 50, 50])
  })

  it('通道迁移：不足 2 张参考图时报错', async () => {
    await expect(
      runDirectImage(msg({ mode: 'channelTransfer', refPaths: [refC] }), signal)
    ).rejects.toThrow('至少 2 张')
  })

  it('模型净化：清理提示词与底图送入 edit', async () => {
    const res = await runDirectImage(
      msg({ mode: 'modelPurify', refPaths: [refA], prompt: '去掉尺寸标注' }),
      signal
    )
    expect(chainCalls).toHaveLength(1)
    const req = chainCalls[0].req as { kind: string; refPaths: string[]; prompt: string }
    expect(req.kind).toBe('edit')
    expect(req.refPaths).toEqual([refA])
    expect(req.prompt).toContain('模型净化')
    expect(req.prompt).toContain('去掉尺寸标注')
    expect(String(saveCalls[0].safeName)).toMatch(/^模型净化_/)
    expect(res.paths).toHaveLength(1)
  })

  it('一键渲染：灯光/风格预设与提示词进入渲染提示词', async () => {
    const res = await runDirectImage(
      msg({ mode: 'quickRender', refPaths: [refA], stylePreset: 'dusk', prompt: '木地板' }),
      signal
    )
    expect(chainCalls).toHaveLength(1)
    const req = chainCalls[0].req as { kind: string; refPaths: string[]; prompt: string }
    expect(req.kind).toBe('edit')
    expect(req.refPaths).toEqual([refA])
    expect(req.prompt).toContain('一键渲染')
    expect(req.prompt).toContain('黄昏')
    expect(req.prompt).toContain('木地板')
    expect(String(saveCalls[0].safeName)).toMatch(/^一键渲染_黄昏暖光_/)
    expect(res.note).toContain('黄昏暖光')
  })

  it('平面填色：配色预设与保持线稿约束', async () => {
    const res = await runDirectImage(
      msg({ mode: 'planColorize', refPaths: [refA], planPalette: 'morandi' }),
      signal
    )
    expect(chainCalls).toHaveLength(1)
    const req = chainCalls[0].req as { kind: string; refPaths: string[]; prompt: string }
    expect(req.kind).toBe('edit')
    expect(req.refPaths).toEqual([refA])
    expect(req.prompt).toContain('平面填色')
    expect(req.prompt).toContain('莫兰迪')
    expect(String(saveCalls[0].safeName)).toMatch(/^平面填色_莫兰迪_/)
    expect(res.note).toContain('莫兰迪')
  })

  it('家具三视图：受控并发（上限 2）生成正/侧/俯三视图，总览拼版置顶并推送分步进度', async () => {
    chainDelayMs = 15
    const events: DirectImageProgress[] = []
    const res = await runDirectImage(
      msg({ mode: 'furnitureThreeView', refPaths: [refA], prompt: '胡桃木' }),
      signal,
      (p) => events.push(p)
    )
    expect(chainCalls).toHaveLength(3)
    // 三视图经有限并发池执行：并发上限 2（并行提速且防止中转 429）
    expect(maxChainInFlight).toBe(2)
    const prompts = chainCalls.map((c) => (c.req as { prompt: string }).prompt)
    expect(prompts[0]).toContain('正视图')
    expect(prompts[0]).toContain('胡桃木')
    expect(prompts[1]).toContain('侧视图')
    expect(prompts[2]).toContain('俯视图')
    expect(res.paths).toHaveLength(4)
    // 总览三视图版面置顶在 paths[0]
    expect(res.paths[0]).toMatch(/家具三视图_\d+\.png$/)
    expect(res.paths[1]).toMatch(/三视图_正视图_/)
    expect(res.paths[2]).toMatch(/三视图_侧视图_/)
    expect(res.paths[3]).toMatch(/三视图_俯视图_/)
    expect(saveCalls).toHaveLength(4)
    const sheet = PNG.sync.read((saveCalls[3].bufs as Buffer[])[0])
    expect(sheet.width).toBe(3 * 4 + 2 * 12)
    expect(sheet.height).toBe(4)
    expect(res.note).toContain('已拼成')
    expect(res.note).toContain('正视图、侧视图、俯视图')
    expect(events.every((e) => e.total === 3)).toBe(true)
    expect(events.filter((e) => e.state === 'start').map((e) => e.label)).toEqual([
      '正视图',
      '侧视图',
      '俯视图',
      '拼版'
    ])
    const done = events.filter((e) => e.state === 'done')
    expect(done.map((e) => e.completed)).toEqual([1, 2, 3, 3])
  })

  it('家具三视图：两步高一致模式先出正视图，再把 [原图, 正视图] 并行传给侧视与俯视', async () => {
    chainDelayMs = 15
    const res = await runDirectImage(
      msg({
        mode: 'furnitureThreeView',
        refPaths: [refA],
        prompt: '胡桃木',
        threeViewConsistent: true
      }),
      signal
    )
    expect(chainCalls).toHaveLength(3)
    expect(maxChainInFlight).toBe(2)
    const req0 = chainCalls[0].req as { prompt: string; refPaths: string[] }
    const req1 = chainCalls[1].req as { prompt: string; refPaths: string[] }
    const req2 = chainCalls[2].req as { prompt: string; refPaths: string[] }
    expect(req0.prompt).toContain('正视图')
    expect(req0.refPaths).toEqual([refA])
    // 侧视与俯视均收到 [原图, 正视图落盘路径] 与图2对齐提示词
    const frontSavedPath = res.paths[1]
    expect(frontSavedPath).toMatch(/三视图_正视图_/)
    expect(req1.refPaths).toEqual([refA, frontSavedPath])
    expect(req2.refPaths).toEqual([refA, frontSavedPath])
    expect(req1.prompt).toContain('图2（已生成的正视图）')
    expect(req2.prompt).toContain('图2（已生成的正视图）')
    expect(res.requestedRefCount).toBe(2)
    expect(res.usedRefCount).toBe(2)
    expect(res.note).toContain('两步高一致模式')
    expect(res.paths[0]).toMatch(/家具三视图_/)
  })

  it('家具三视图：两步模式遇到单参考图渠道时如实提示回落单图参考，并同步改写提示词不再引用图2', async () => {
    chainMaxRefsCap = 1
    const res = await runDirectImage(
      msg({ mode: 'furnitureThreeView', refPaths: [refA], threeViewConsistent: true }),
      signal
    )
    expect(res.requestedRefCount).toBe(2)
    expect(res.usedRefCount).toBe(1)
    expect(res.note).toContain('当前渠道只接收 1 张参考图')
    const sideReq = chainCalls[1].req as { prompt: string; refPaths: string[] }
    const topReq = chainCalls[2].req as { prompt: string; refPaths: string[] }
    expect(sideReq.refPaths).toEqual([refA])
    expect(topReq.refPaths).toEqual([refA])
    expect(sideReq.prompt).not.toContain('图2')
    expect(topReq.prompt).not.toContain('图2')
    expect(sideReq.prompt).toContain('以参考图中的家具为唯一对象')
  })

  it('家具三视图：单视图失败时保留其余已成图与拼版，并在进度与备注中标注失败项', async () => {
    chainDelayMs = 15
    chainFailMatcher = (params) =>
      String((params.req as { prompt?: string }).prompt ?? '').includes('侧视图')
    const events: DirectImageProgress[] = []
    const res = await runDirectImage(
      msg({ mode: 'furnitureThreeView', refPaths: [refA] }),
      signal,
      (p) => events.push(p)
    )
    // 1 张两视图拼版（置顶）+ 正视图 + 俯视图
    expect(res.paths).toHaveLength(3)
    expect(res.paths[0]).toMatch(/家具三视图_/)
    expect(res.paths[1]).toMatch(/三视图_正视图_/)
    expect(res.paths[2]).toMatch(/三视图_俯视图_/)
    expect(res.note).toContain('失败 1 项')
    expect(res.note).toContain('侧视图')
    expect(res.note).toContain('其余 2 张已保留')
    expect(events.some((e) => e.state === 'error' && e.label === '侧视图')).toBe(true)
  })

  it('家具三视图：两步模式正视图失败时，侧/俯视图自动回落单图生成并保留', async () => {
    chainFailMatcher = (params) =>
      String((params.req as { prompt?: string }).prompt ?? '').includes('家具三视图之正视图')
    const res = await runDirectImage(
      msg({ mode: 'furnitureThreeView', refPaths: [refA], threeViewConsistent: true }),
      signal
    )
    expect(res.paths).toHaveLength(3)
    expect(res.paths[0]).toMatch(/家具三视图_/)
    expect(res.note).toContain('正视图')
    expect(res.note).toContain('其余 2 张已保留')
    // 回落到只传 [refA]
    expect((chainCalls[1].req as { refPaths: string[] }).refPaths).toEqual([refA])
    expect((chainCalls[2].req as { refPaths: string[] }).refPaths).toEqual([refA])
  })

  it('家具三视图：全部视图失败时抛出错误', async () => {
    chainFailMatcher = () => true
    await expect(
      runDirectImage(msg({ mode: 'furnitureThreeView', refPaths: [refA] }), signal)
    ).rejects.toThrow('渠道挂了')
  })

  it('家具三视图：用户主动取消时中止全部在飞请求并抛错', async () => {
    chainDelayMs = 40
    const ctrl = new AbortController()
    setTimeout(() => ctrl.abort(new Error('用户停止')), 10)
    await expect(
      runDirectImage(msg({ mode: 'furnitureThreeView', refPaths: [refA] }), ctrl.signal)
    ).rejects.toThrow()
    expect(chainSignals.length).toBeGreaterThanOrEqual(2)
    expect(chainSignals.every((s) => s.aborted)).toBe(true)
  })

  it('家具三视图缺少底图时报错', async () => {
    await expect(runDirectImage(msg({ mode: 'furnitureThreeView' }), signal)).rejects.toThrow(
      '需要先连入一张底图'
    )
  })

  it('家具三视图：拼版失败时提示文案指向家具三视图而非分镜拼图', async () => {
    chainBuf = Buffer.from('not-an-image')
    try {
      const res = await runDirectImage(
        msg({ mode: 'furnitureThreeView', refPaths: [refA] }),
        signal
      )
      expect(res.paths).toHaveLength(3)
      expect(res.note).toContain('拼版跳过')
      expect(res.note).toContain('家具三视图仅支持 PNG / JPG / JPEG')
      expect(res.note).not.toContain('分镜拼图')
    } finally {
      chainBuf = OUT_PNG
    }
  })
})
