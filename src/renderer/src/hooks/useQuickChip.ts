import { useCallback } from 'react'
import { QUICK_CHIPS } from '../quickChips'
import type { SceneToolboxPreset } from '../components/SceneToolboxBar'

/**
 * 快速工具芯片：把高频场景的参数预设直接激活到输入框（不开工具箱表单）。
 * 从 App.tsx 抽出，控制其 900 行预算（ADR #13）。
 */
export function useQuickChip(params: {
  setActiveScenePreset: (v: SceneToolboxPreset | null) => void
  setSceneParamValues: (v: Record<string, string>) => void
  setInputText: (updater: (prev: string) => string) => void
}): (chipId: string) => void {
  const { setActiveScenePreset, setSceneParamValues, setInputText } = params
  return useCallback(
    (chipId: string): void => {
      const chip = QUICK_CHIPS.find((c) => c.id === chipId)
      if (!chip) return
      setActiveScenePreset({ ...chip.preset })
      setSceneParamValues(
        Object.fromEntries(chip.preset.params.map((p) => [p.name, p.defaultValue]))
      )
      setInputText((prev) => (prev.trim() ? prev : chip.preset.prompt))
    },
    [setActiveScenePreset, setSceneParamValues, setInputText]
  )
}
