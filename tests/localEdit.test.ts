import { describe, expect, it } from 'vitest'
import {
  buildLocalEditTaskText,
  channelPrefersChatImages,
  emptyLocalEditSelection,
  hasSelection,
  normalizeRect,
  pasteBackDrawParams,
  resolveLocalEditStrategy,
  selectionBBox,
  type LocalEditSelection
} from '../src/renderer/src/localEdit'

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

  it('pasteBackDrawParams 一律拉伸填满 bbox（编辑图尺寸变了也不错位）', () => {
    const bbox = { x: 100, y: 50, w: 400, h: 300 }
    expect(pasteBackDrawParams(bbox, 400, 300)).toEqual({ dx: 100, dy: 50, dw: 400, dh: 300 })
    expect(pasteBackDrawParams(bbox, 1024, 1024)).toEqual({ dx: 100, dy: 50, dw: 400, dh: 300 })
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
