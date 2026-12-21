import { describe, expect, it } from 'vitest'
import {
  ANGLE_PRESETS,
  BLEND_MODES,
  CHANNEL_TRANSFER_MODES,
  DEFAULT_ANGLE_IDS,
  FURNITURE_VIEWS,
  GENERATE_MODE_LIST,
  PLAN_PALETTES,
  STYLE_PRESETS,
  buildFusionPrompt,
  buildFurnitureViewPrompt,
  buildLayerSplitPrompts,
  buildModelPurifyPrompt,
  buildMultiAnglePrompt,
  buildPlanColorizePrompt,
  buildQuickRenderPrompt,
  buildStoryboardShotPrompt,
  buildStyleTransferPrompt,
  clampBlendOpacity,
  clampChannelStrength,
  clampStoryboardShots,
  generateModeMeta,
  hasStyleTransferInput,
  modeMinRefs,
  normalizeAngles,
  normalizeBlendMode,
  normalizeChannelMode,
  normalizeGenerateMode,
  normalizePlanPalette,
  planPaletteById,
  splitStoryboardLines,
  stylePresetById
} from '../src/shared/imageTaskPresets'

describe('imageTaskPresets 生成模式与预设', () => {
  it('模式列表 id 唯一，未知模式归一为 image', () => {
    const ids = GENERATE_MODE_LIST.map((m) => m.id)
    expect(new Set(ids).size).toBe(ids.length)
    expect(normalizeGenerateMode('upscale')).toBe('upscale')
    expect(normalizeGenerateMode('unknown')).toBe('image')
    expect(normalizeGenerateMode(undefined)).toBe('image')
    expect(generateModeMeta('storyboard').title).toBe('分镜拼图')
  })

  it('预设 id 唯一', () => {
    expect(new Set(STYLE_PRESETS.map((p) => p.id)).size).toBe(STYLE_PRESETS.length)
    expect(new Set(ANGLE_PRESETS.map((a) => a.id)).size).toBe(ANGLE_PRESETS.length)
    expect(stylePresetById('night')?.label).toBe('夜景灯光')
  })

  it('normalizeAngles 去重、过滤未知、空值回落默认、最多 6 个', () => {
    expect(normalizeAngles(['front', 'front', 'bogus'])).toEqual(['front'])
    expect(normalizeAngles([])).toEqual(DEFAULT_ANGLE_IDS)
    expect(normalizeAngles('bad')).toEqual(DEFAULT_ANGLE_IDS)
    expect(normalizeAngles(ANGLE_PRESETS.map((a) => a.id)).length).toBeLessThanOrEqual(6)
  })

  it('分镜格数限制在 1-6', () => {
    expect(clampStoryboardShots(0)).toBe(1)
    expect(clampStoryboardShots(99)).toBe(6)
    expect(clampStoryboardShots(undefined)).toBe(4)
    expect(clampStoryboardShots(3.9)).toBe(3)
  })

  it('逐行分镜描述按行拆分，单行时每格共用同一描述', () => {
    expect(splitStoryboardLines('第一格\n第二格\n第三格', 3)).toEqual(['第一格', '第二格', '第三格'])
    expect(splitStoryboardLines('一个客厅镜头', 2)).toEqual(['一个客厅镜头', '一个客厅镜头'])
    expect(splitStoryboardLines('第一格\n第二格', 3)).toEqual(['第一格', '第二格', '第二格'])
  })

  it('风格迁移提示词：单图预设与双图风格复刻措辞不同', () => {
    const single = buildStyleTransferPrompt({ presetId: 'dusk', hasStyleRef: false })
    expect(single).toContain('黄昏')
    expect(single).toContain('保持参考图的相机视角')
    const dual = buildStyleTransferPrompt({ hasStyleRef: true, userPrompt: '更克制' })
    expect(dual).toContain('图2')
    expect(dual).toContain('风格')
    expect(dual).toContain('更克制')
  })

  it('图层分解提示词分别描述主体与背景', () => {
    const p = buildLayerSplitPrompts('沙发')
    expect(p.subject).toContain('主体')
    expect(p.subject).toContain('纯白色')
    expect(p.subject).toContain('沙发')
    expect(p.background).toContain('硬装空间')
    expect(p.background).toContain('沙发')
  })

  it('风格迁移输入校验：预设 / 提示词 / 双图风格复刻任一即可', () => {
    expect(hasStyleTransferInput({ refCount: 1 })).toBe(false)
    expect(hasStyleTransferInput({ refCount: 1, prompt: '  ' })).toBe(false)
    expect(hasStyleTransferInput({ refCount: 1, stylePreset: 'unknown' })).toBe(false)
    expect(hasStyleTransferInput({ refCount: 1, stylePreset: 'night' })).toBe(true)
    expect(hasStyleTransferInput({ refCount: 1, prompt: '暖光' })).toBe(true)
    expect(hasStyleTransferInput({ refCount: 2 })).toBe(true)
    expect(hasStyleTransferInput({ refCount: 0, prompt: '暖光' })).toBe(true)
  })

  it('多角度与分镜提示词包含机位/格序号与一致性约束', () => {
    const angle = buildMultiAnglePrompt('left45', '暖光')
    expect(angle).toContain('左侧45°')
    expect(angle).toContain('暖光')
    const shot = buildStoryboardShotPrompt({ overall: 'A\nB\nC', shotIndex: 1, shots: 3, hasRef: true })
    expect(shot).toContain('第 2/3 格')
    expect(shot).toContain('B')
    expect(shot).toContain('以参考图')
    expect(shot).toContain('不要出现文字')
  })

  it('可选项 6 模式注册与最少参考图张数', () => {
    const ids = GENERATE_MODE_LIST.map((m) => m.id)
    for (const id of [
      'fusion',
      'blend',
      'channelTransfer',
      'modelPurify',
      'quickRender',
      'planColorize',
      'furnitureThreeView'
    ]) {
      expect(ids).toContain(id)
      expect(normalizeGenerateMode(id)).toBe(id)
    }
    expect(generateModeMeta('furnitureThreeView').label).toBe('家具三视图')
    expect(modeMinRefs('image')).toBe(0)
    expect(modeMinRefs('storyboard')).toBe(0)
    expect(modeMinRefs('upscale')).toBe(1)
    expect(modeMinRefs('modelPurify')).toBe(1)
    expect(modeMinRefs('quickRender')).toBe(1)
    expect(modeMinRefs('planColorize')).toBe(1)
    expect(modeMinRefs('furnitureThreeView')).toBe(1)
    expect(modeMinRefs('fusion')).toBe(2)
    expect(modeMinRefs('blend')).toBe(2)
    expect(modeMinRefs('channelTransfer')).toBe(2)
  })

  it('叠加混合 / 通道迁移参数规范化与边界', () => {
    expect(new Set(BLEND_MODES.map((m) => m.id)).size).toBe(BLEND_MODES.length)
    expect(normalizeBlendMode('multiply')).toBe('multiply')
    expect(normalizeBlendMode('softLight')).toBe('softLight')
    expect(normalizeBlendMode('darken')).toBe('darken')
    expect(normalizeBlendMode('lighten')).toBe('lighten')
    expect(normalizeBlendMode('bogus')).toBe('normal')
    expect(clampBlendOpacity(undefined)).toBe(50)
    expect(clampBlendOpacity(-10)).toBe(0)
    expect(clampBlendOpacity(999)).toBe(100)
    expect(clampBlendOpacity(72.6)).toBe(73)

    expect(new Set(CHANNEL_TRANSFER_MODES.map((m) => m.id)).size).toBe(CHANNEL_TRANSFER_MODES.length)
    expect(normalizeChannelMode('luma')).toBe('luma')
    expect(normalizeChannelMode('reinhard')).toBe('reinhard')
    expect(normalizeChannelMode('bogus')).toBe('color')
    expect(clampChannelStrength(undefined)).toBe(100)
    expect(clampChannelStrength(-5)).toBe(0)
    expect(clampChannelStrength(150)).toBe(100)
  })

  it('平面填色配色与家具三视图预设', () => {
    expect(new Set(PLAN_PALETTES.map((p) => p.id)).size).toBe(PLAN_PALETTES.length)
    expect(planPaletteById('morandi')?.label).toBe('莫兰迪')
    expect(normalizePlanPalette('warm')).toBe('warm')
    expect(normalizePlanPalette('bogus')).toBeUndefined()
    expect(normalizePlanPalette(undefined)).toBeUndefined()

    expect(FURNITURE_VIEWS.map((v) => v.label)).toEqual(['正视图', '侧视图', '俯视图'])
  })

  it('可选项 6 提示词组装包含关键约束与用户补充', () => {
    const fusion = buildFusionPrompt({ refCount: 3, userPrompt: '图1空间 + 图2家具' })
    expect(fusion).toContain('图1至图3')
    expect(fusion).toContain('图1空间 + 图2家具')
    expect(fusion).toContain('不要简单并排')
    const fusionSingle = buildFusionPrompt({ refCount: 1, userPrompt: '保留木色' })
    expect(fusionSingle).not.toContain('图2')
    expect(fusionSingle).toContain('仅能送入图1')
    expect(fusionSingle).toContain('保留木色')

    const purify = buildModelPurifyPrompt('去掉尺寸标注')
    expect(purify).toContain('模型净化')
    expect(purify).toContain('尺寸标注')
    expect(purify).toContain('去掉尺寸标注')

    const render = buildQuickRenderPrompt({ presetId: 'night', userPrompt: '木地板' })
    expect(render).toContain('一键渲染')
    expect(render).toContain('夜晚')
    expect(render).toContain('木地板')
    expect(buildQuickRenderPrompt({})).toContain('照片级写实')

    const colorize = buildPlanColorizePrompt({ paletteId: 'cool', userPrompt: '客厅用浅蓝' })
    expect(colorize).toContain('平面填色')
    expect(colorize).toContain('冷色系')
    expect(colorize).toContain('客厅用浅蓝')
    expect(colorize).toContain('完全不变')

    const front = buildFurnitureViewPrompt('front', '胡桃木')
    expect(front).toContain('正视图')
    expect(front).toContain('正交投影')
    expect(front).toContain('胡桃木')
    expect(buildFurnitureViewPrompt('bogus')).toContain('正视图')

    const sideAligned = buildFurnitureViewPrompt('side', '胡桃木', true)
    expect(sideAligned).toContain('图2（已生成的正视图）')
    expect(sideAligned).toContain('总高')
    const topAligned = buildFurnitureViewPrompt('top', '胡桃木', true)
    expect(topAligned).toContain('图2（已生成的正视图）')
    expect(topAligned).toContain('总宽')
  })
})
