import { describe, expect, it } from 'vitest'
import {
  ANGLE_PRESETS,
  DEFAULT_ANGLE_IDS,
  GENERATE_MODE_LIST,
  STYLE_PRESETS,
  buildLayerSplitPrompts,
  buildMultiAnglePrompt,
  buildStoryboardShotPrompt,
  buildStyleTransferPrompt,
  clampStoryboardShots,
  generateModeMeta,
  hasStyleTransferInput,
  normalizeAngles,
  normalizeGenerateMode,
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
})
