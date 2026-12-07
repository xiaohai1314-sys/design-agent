import { describe, expect, it } from 'vitest'
import {
  buildLocalEditTaskText,
  channelEditVia,
  channelPrefersChatImages,
  emptyLocalEditSelection,
  hasSelection,
  normalizeRect,
  pasteBackDrawParams,
  predictLocalEditStrategy,
  resolveLocalEditStrategy,
  selectionBBox,
  type LocalEditSelection
} from '../src/renderer/src/localEdit'
import type { ImageGenChannel, ImageGenConfig } from '../src/shared/protocol'

describe('localEdit · 选区几何', () => {
  it('normalizeRect 任意方向拖拽都归一化并夹紧', () => {
    expect(normalizeRect(0.75, 0.875, 0.25, 0.375)).toEqual({ x: 0.25, y: 0.375, w: 0.5, h: 0.5 })
    expect(normalizeRect(-0.5, 0.1, 1.4, 0.5)).toEqual({ x: 0, y: 0.1, w: 1, h: 0.4 })
  })

  it('hasSelection 只认矩形与非橡皮笔刷', () => {
    expect(hasSelection(emptyLocalEditSelection())).toBe(false)
    const eraseOnly: LocalEditSelection = {
      rects: [],
      strokes: [{ points: [{ x: 0.1, y: 0.1 }], radius: 0.02, erase: true }]
    }
    expect(hasSelection(eraseOnly)).toBe(false)
    const withRect: LocalEditSelection = {
      rects: [{ x: 0, y: 0, w: 0.2, h: 0.2 }],
      strokes: []
    }
    expect(hasSelection(withRect)).toBe(true)
  })

  it('selectionBBox 矩形换算为像素盒并夹紧到图内', () => {
    const sel: LocalEditSelection = {
      rects: [{ x: 0.1, y: 0.2, w: 0.5, h: 0.25 }],
      strokes: []
    }
    expect(selectionBBox(sel, 2000, 1000)).toEqual({ x: 200, y: 200, w: 1000, h: 250 })
  })

  it('selectionBBox 笔刷按半径外扩，橡皮不计入', () => {
    const sel: LocalEditSelection = {
      rects: [],
      strokes: [
        { points: [{ x: 0.5, y: 0.5 }], radius: 0.05, erase: false },
        { points: [{ x: 0.01, y: 0.01 }], radius: 0.02, erase: true }
      ]
    }
    // 正方形图：x/y 半径一致，点 0.5±0.05 → 450..550
    expect(selectionBBox(sel, 1000, 1000)).toEqual({ x: 450, y: 450, w: 100, h: 100 })
  })

  it('selectionBBox 太小或无选区返回 null', () => {
    expect(selectionBBox(emptyLocalEditSelection(), 1000, 1000)).toBeNull()
    const tiny: LocalEditSelection = {
      rects: [{ x: 0.5, y: 0.5, w: 0.004, h: 0.004 }],
      strokes: []
    }
    expect(selectionBBox(tiny, 1000, 1000)).toBeNull()
  })

  it('pasteBackDrawParams 等比 contain 居中（不再非等比拉伸）', () => {
    const bbox = { x: 100, y: 50, w: 400, h: 300 }
    // 同比例：正好填满
    expect(pasteBackDrawParams(bbox, 400, 300)).toEqual({ dx: 100, dy: 50, dw: 400, dh: 300 })
    // 1:1 编辑图：按高适配，左右留白并水平居中
    expect(pasteBackDrawParams(bbox, 1024, 1024)).toEqual({ dx: 150, dy: 50, dw: 300, dh: 300 })
    // 4:1 宽图：按宽适配，上下留白并垂直居中
    expect(pasteBackDrawParams(bbox, 800, 200)).toEqual({ dx: 100, dy: 150, dw: 400, dh: 100 })
  })
})

describe('localEdit · 策略判定', () => {
  it('channelPrefersChatImages 与运行时口径一致', () => {
    expect(channelPrefersChatImages({ protocol: 'chat-first', model: 'x' })).toBe(true)
    expect(channelPrefersChatImages({ protocol: 'images-first', model: 'gemini-x' })).toBe(false)
    expect(channelPrefersChatImages({ protocol: 'auto', model: 'nano-banana-2' })).toBe(true)
    expect(channelPrefersChatImages({ protocol: 'auto', model: 'gpt-image-1' })).toBe(false)
    expect(
      channelPrefersChatImages({ protocol: 'auto', model: 'a', editModel: 'gemini-3-pro-image' })
    ).toBe(true)
  })

  it('images-first / auto+非 chat 模型 → mask', () => {
    expect(
      resolveLocalEditStrategy({ protocol: 'images-first', model: 'gpt-image-1' }, true).strategy
    ).toBe('mask')
    expect(
      resolveLocalEditStrategy({ protocol: 'auto', model: 'seedream-5.5' }, true).strategy
    ).toBe('mask')
  })

  it('chat-first / ark / 未配渠道 → crop，并写明原因', () => {
    const chat = resolveLocalEditStrategy({ protocol: 'chat-first', model: 'x' }, true)
    expect(chat.strategy).toBe('crop')
    expect(chat.reason).toContain('裁剪')
    expect(resolveLocalEditStrategy({ protocol: 'ark', model: 'x' }, true).strategy).toBe('crop')
    expect(resolveLocalEditStrategy(null, false).strategy).toBe('crop')
  })

  it('controlnet（ComfyUI 工作流）→ unsupported 且原因明示切换渠道', () => {
    const r = resolveLocalEditStrategy({ protocol: 'controlnet', model: 'x' }, true)
    expect(r.strategy).toBe('unsupported')
    expect(r.reason).toContain('ComfyUI')
  })
})

describe('localEdit · 任务文本', () => {
  const bbox = { x: 10, y: 20, w: 300, h: 200 }
  it('mask 文本带 mask_image_path 与 edit_image_with_ref 的真实参数名', () => {
    const text = buildLocalEditTaskText({
      instruction: '把窗帘换成白色',
      strategy: 'mask',
      sourcePath: '/ws/renders/a.png',
      maskPath: '/ws/uploads/localedit_mask_1.png',
      bbox,
      imgW: 1024,
      imgH: 768
    })
    expect(text).toContain('edit_image_with_ref')
    expect(text).toContain('reference_image_path')
    expect(text).toContain('mask_image_path')
    expect(text).toContain('/ws/uploads/localedit_mask_1.png')
    expect(text).toContain('把窗帘换成白色')
  })

  it('crop 文本说明贴回合成与边界约束', () => {
    const text = buildLocalEditTaskText({
      instruction: '换成大理石',
      strategy: 'crop',
      sourcePath: '/ws/renders/a.png',
      cropPath: '/ws/uploads/localedit_crop_1.png',
      bbox,
      imgW: 1024,
      imgH: 768
    })
    expect(text).toContain('贴回原图合成')
    expect(text).toContain('x=10 y=20 w=300 h=200')
  })
})

describe('localEdit · 降级链预判 predictLocalEditStrategy', () => {
  const ch = (patch: Partial<ImageGenChannel>): ImageGenChannel => ({
    id: patch.id ?? 'c1',
    name: patch.name ?? '渠道',
    enabled: true,
    baseUrl: 'https://api.example.com/v1',
    apiKey: 'sk-test',
    model: 'gpt-image-1',
    protocol: 'auto',
    ...patch
  })
  // 注意：normalizeImageGenConfig 会用顶层字段覆盖 channels[0] 的
  // baseUrl/apiKey/model/editModel/enabled（主渠道与平铺字段互为镜像），夹具须镜像。
  const cfg = (channels: ImageGenChannel[]): ImageGenConfig => ({
    enabled: true,
    baseUrl: channels[0]?.baseUrl ?? '',
    apiKey: channels[0]?.apiKey ?? '',
    model: channels[0]?.model ?? '',
    editModel: channels[0]?.editModel,
    channels
  })

  it('无配置/未启用 → fallback crop', () => {
    expect(predictLocalEditStrategy(undefined).via).toBe('fallback')
    expect(predictLocalEditStrategy(undefined).strategy).toBe('crop')
    expect(predictLocalEditStrategy({ ...cfg([]), enabled: false }).strategy).toBe('crop')
  })

  it('链首是 images-first → mask，原因带渠道名', () => {
    const p = predictLocalEditStrategy(
      cfg([ch({ name: '主渠道', protocol: 'images-first' }), ch({ id: 'c2', name: '备用', protocol: 'chat-first' })])
    )
    expect(p.strategy).toBe('mask')
    expect(p.channelName).toBe('主渠道')
    expect(p.reason).toContain('主渠道')
  })

  it('链首 chat-first、后面有 images 渠道 → 仍预判 crop（先命中先执行）', () => {
    const p = predictLocalEditStrategy(
      cfg([ch({ name: '聊天渠道', protocol: 'chat-first' }), ch({ id: 'c2', name: '图渠道', protocol: 'images-first' })])
    )
    expect(p.strategy).toBe('crop')
    expect(p.via).toBe('chat')
    expect(p.reason).toContain('裁剪方式')
  })

  it('声明 edit role 的渠道会被排序提到链首 → 按它预判', () => {
    const p = predictLocalEditStrategy(
      cfg([
        ch({ name: '聊天渠道', protocol: 'chat-first' }),
        ch({ id: 'c2', name: '编辑专长', protocol: 'images-first', roles: ['edit'] })
      ])
    )
    expect(p.strategy).toBe('mask')
    expect(p.channelName).toBe('编辑专长')
  })

  it('非主渠道被禁用/无 key 时不进池（主渠道 enabled 由总开关镜像，不在此列）', () => {
    const p = predictLocalEditStrategy(
      cfg([
        ch({ name: '可用聊天', protocol: 'chat-first' }),
        ch({ id: 'c2', name: '禁用图渠道', protocol: 'images-first', enabled: false, roles: ['edit'] }),
        ch({ id: 'c3', name: '无Key图渠道', protocol: 'images-first', apiKey: ' ', roles: ['edit'] })
      ])
    )
    expect(p.channelName).toBe('可用聊天')
    expect(p.strategy).toBe('crop')
  })

  it('非首渠道字段残缺（无 baseUrl/model）被运行时同款过滤跳过', () => {
    const p = predictLocalEditStrategy(
      cfg([
        ch({ name: '聊天渠道', protocol: 'chat-first' }),
        ch({ id: 'c2', name: '残缺图渠道', protocol: 'images-first', baseUrl: '', roles: ['edit'] })
      ])
    )
    // 残缺渠道虽声明 edit role，但运行时池过滤先把它剔除，不会命中
    expect(p.channelName).toBe('聊天渠道')
    expect(p.strategy).toBe('crop')
  })

  it('链首 ark → crop；链首 controlnet → unsupported', () => {
    expect(predictLocalEditStrategy(cfg([ch({ protocol: 'ark' })])).via).toBe('ark')
    const p = predictLocalEditStrategy(cfg([ch({ name: 'Comfy', protocol: 'controlnet' })]))
    expect(p.strategy).toBe('unsupported')
    expect(p.reason).toContain('调整渠道顺序')
  })

  it('auto + gemini 系 editModel → chat（与运行时 targetModel 口径一致）', () => {
    const p = predictLocalEditStrategy(cfg([ch({ model: 'gpt-image-1', editModel: 'gemini-2.5-flash-image' })]))
    expect(p.via).toBe('chat')
    expect(channelEditVia({ protocol: 'auto', model: 'dall-e-3' })).toBe('mask')
  })
})
