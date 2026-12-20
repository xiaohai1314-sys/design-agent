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
    chainCalls.push(params)
    chainSignals.push(params.signal as AbortSignal)
    const req = params.req as { refPaths?: string[]; prompt?: string; kind?: string }
    chainInFlight += 1
    maxChainInFlight = Math.max(maxChainInFlight, chainInFlight)
    try {
      if (chainFailMatcher?.(params)) throw new Error('渠道挂了')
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
        usedRefCount: req.refPaths?.length ?? 0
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

  it('多角度：逐步推送进度（start / done 与已完成数递增）', async () => {
    const events: DirectImageProgress[] = []
    await runDirectImage(
      msg({ mode: 'multiAngle', refPaths: [refA], angles: ['front', 'left45'] }),
      signal,
      (p) => events.push(p)
    )
    expect(events.map((e) => `${e.state}:${e.label}:${e.completed}`)).toEqual([
      'start:正面:0',
      'done:正面:1',
      'start:左侧45°:1',
      'done:左侧45°:2'
    ])
    expect(events.every((e) => e.total === 2)).toBe(true)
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

describe('runDirectImage 可选项 6 生成模式', () => {
  beforeEach(() => {
    chainCalls.length = 0
    saveCalls.length = 0
    chainSignals.length = 0
    chainDelayMs = 0
    chainInFlight = 0
    maxChainInFlight = 0
    chainFailMatcher = null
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

  it('家具三视图：并行生成正/侧/俯三视图并自动拼成版面，推送分步进度', async () => {
    chainDelayMs = 15
    const events: DirectImageProgress[] = []
    const res = await runDirectImage(
      msg({ mode: 'furnitureThreeView', refPaths: [refA], prompt: '胡桃木' }),
      signal,
      (p) => events.push(p)
    )
    expect(chainCalls).toHaveLength(3)
    // 三视图并行发起：同一时刻有 3 个请求在飞（串行时最大并发只有 1）
    expect(maxChainInFlight).toBe(3)
    const prompts = chainCalls.map((c) => (c.req as { prompt: string }).prompt)
    expect(prompts[0]).toContain('正视图')
    expect(prompts[0]).toContain('胡桃木')
    expect(prompts[1]).toContain('侧视图')
    expect(prompts[2]).toContain('俯视图')
    expect(res.paths).toHaveLength(4)
    expect(saveCalls).toHaveLength(4)
    expect(String(saveCalls[0].safeName)).toMatch(/^三视图_正视图_/)
    expect(String(saveCalls[1].safeName)).toMatch(/^三视图_侧视图_/)
    expect(String(saveCalls[2].safeName)).toMatch(/^三视图_俯视图_/)
    expect(String(saveCalls[3].safeName)).toMatch(/^家具三视图_/)
    const sheet = PNG.sync.read((saveCalls[3].bufs as Buffer[])[0])
    expect(sheet.width).toBe(3 * 4 + 2 * 12)
    expect(sheet.height).toBe(4)
    expect(res.note).toContain('已拼成')
    expect(res.note).toContain('正视图、侧视图、俯视图')
    // 分步进度：三项 start → 三项 done（completed 递增到 3）→ 拼版 start/done
    expect(events.every((e) => e.total === 3)).toBe(true)
    expect(events.filter((e) => e.state === 'start').map((e) => e.label)).toEqual([
      '正视图',
      '侧视图',
      '俯视图',
      '拼版'
    ])
    const done = events.filter((e) => e.state === 'done')
    expect(done.map((e) => e.label)).toEqual(['正视图', '侧视图', '俯视图', '拼版'])
    expect(done.map((e) => e.completed)).toEqual([1, 2, 3, 3])
  })

  it('家具三视图：任一视图失败即取消其余在飞请求', async () => {
    chainDelayMs = 30
    chainFailMatcher = (params) =>
      String((params.req as { prompt?: string }).prompt ?? '').includes('侧视图')
    await expect(
      runDirectImage(msg({ mode: 'furnitureThreeView', refPaths: [refA] }), signal)
    ).rejects.toThrow('渠道挂了')
    expect(chainSignals).toHaveLength(3)
    expect(chainSignals.every((s) => s.aborted)).toBe(true)
  })

  it('家具三视图缺少底图时报错', async () => {
    await expect(runDirectImage(msg({ mode: 'furnitureThreeView' }), signal)).rejects.toThrow(
      '需要先连入一张底图'
    )
  })

  it('家具三视图：拼版失败时提示文案指向家具三视图而非分镜拼图', async () => {
    chainBuf = Buffer.from('RIFFxxxxWEBP')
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
