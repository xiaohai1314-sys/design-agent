import { describe, expect, it as test } from 'vitest'
import { memorySavePlan } from '../src/renderer/src/components/settings/MemoryTab'

describe('memorySavePlan（保存并应用守卫）', () => {
  test('未加载完成时不保存偏好（防止用初始空串清空文件）', () => {
    expect(
      memorySavePlan({ prefsLoaded: false, prefsDirty: true, hasLibrary: false, metaDirty: false })
    ).toEqual({ savePrefs: false, saveMeta: false })
  })

  test('加载完成但没改过时不覆写', () => {
    expect(
      memorySavePlan({ prefsLoaded: true, prefsDirty: false, hasLibrary: true, metaDirty: false })
    ).toEqual({ savePrefs: false, saveMeta: false })
  })

  test('只有改过的部分落盘', () => {
    expect(
      memorySavePlan({ prefsLoaded: true, prefsDirty: true, hasLibrary: true, metaDirty: false })
    ).toEqual({ savePrefs: true, saveMeta: false })
    expect(
      memorySavePlan({ prefsLoaded: true, prefsDirty: false, hasLibrary: true, metaDirty: true })
    ).toEqual({ savePrefs: false, saveMeta: true })
  })

  test('单价库不存在时不写元信息', () => {
    expect(
      memorySavePlan({ prefsLoaded: true, prefsDirty: false, hasLibrary: false, metaDirty: true })
    ).toEqual({ savePrefs: false, saveMeta: false })
  })
})
