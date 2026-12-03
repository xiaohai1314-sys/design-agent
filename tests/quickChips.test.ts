import { describe, expect, it } from 'vitest'
import { QUICK_CHIPS, quickChipsForMode } from '../src/renderer/src/quickChips'

/** 对齐 ComposerMode（src/renderer/src/store/useWorkspaceStore.ts），避免因改名而失配 */
const VALID_MODES = ['general', 'image', 'modeling', 'report', 'regulation'] as const

describe('QUICK_CHIPS 静态配置校验', () => {
  it('chip id 全局唯一', () => {
    const ids = QUICK_CHIPS.map((c) => c.id)
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('preset id 全局唯一（且与 chip id 不混用导致误判）', () => {
    const presetIds = QUICK_CHIPS.map((c) => c.preset.id)
    expect(new Set(presetIds).size).toBe(presetIds.length)
  })

  it('每个 chip 至少有标题与非空 modes，且 modes 均为合法 ComposerMode', () => {
    for (const chip of QUICK_CHIPS) {
      expect(chip.title.trim()).not.toBe('')
      expect(chip.modes.length).toBeGreaterThan(0)
      for (const m of chip.modes) {
        expect(VALID_MODES).toContain(m)
      }
    }
  })

  it('每个参数的 defaultValue 必须落在该参数自己的 options 列表里', () => {
    for (const chip of QUICK_CHIPS) {
      for (const param of chip.preset.params) {
        expect(param.options.length).toBeGreaterThan(0)
        expect(param.options).toContain(param.defaultValue)
      }
    }
  })

  it('同一 preset 内参数名不重复（否则 FunctionToolChips 下拉会互相覆盖取值）', () => {
    for (const chip of QUICK_CHIPS) {
      const names = chip.preset.params.map((p: { name: string }) => p.name)
      expect(new Set(names).size).toBe(names.length)
    }
  })

  it('quickChipsForMode 按 modes 过滤，且不会漏出不相关模式', () => {
    for (const mode of VALID_MODES) {
      const picked = quickChipsForMode(mode)
      for (const chip of picked) {
        expect(chip.modes.includes(mode)).toBe(true)
      }
    }
  })
})
