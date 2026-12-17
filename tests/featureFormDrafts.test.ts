import { describe, expect, it } from 'vitest'
import type { FeatureFormDraft } from '../src/renderer/src/features/taskForm/compose'
import {
  FEATURE_DRAFTS_STORAGE_KEY,
  loadFeatureDrafts,
  saveFeatureDrafts
} from '../src/renderer/src/features/taskForm/draftStorage'

function fakeStorage(initial: Record<string, string> = {}) {
  const map = new Map(Object.entries(initial))
  return {
    map,
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value)
    }
  }
}

describe('feature form draft storage', () => {
  const drafts: Record<string, FeatureFormDraft> = {
    'B2.7': {
      fields: {
        'B2.7.r1': { text: '客厅', attachments: [] },
        'B2.7.r0': {
          text: '',
          attachments: [{ path: 'C:/tmp/room.png', name: 'room.png', kind: 'image' }]
        }
      }
    }
  }

  it('按 featureCode 保存并原样读回草稿', () => {
    const storage = fakeStorage()
    saveFeatureDrafts(drafts, storage)
    expect(storage.map.has(FEATURE_DRAFTS_STORAGE_KEY)).toBe(true)
    expect(loadFeatureDrafts(storage)).toEqual(drafts)
  })

  it('无数据、损坏 JSON 或非对象结构时退回空草稿', () => {
    expect(loadFeatureDrafts(fakeStorage())).toEqual({})
    expect(loadFeatureDrafts(fakeStorage({ [FEATURE_DRAFTS_STORAGE_KEY]: '{bad' }))).toEqual({})
    expect(loadFeatureDrafts(fakeStorage({ [FEATURE_DRAFTS_STORAGE_KEY]: '[]' }))).toEqual({})
    expect(loadFeatureDrafts(fakeStorage({ [FEATURE_DRAFTS_STORAGE_KEY]: 'null' }))).toEqual({})
  })

  it('跳过缺少 fields 或 fields 非对象的草稿条目，保留有效条目', () => {
    const raw = JSON.stringify({
      'B2.7': { fields: { 'B2.7.r1': { text: '客厅', attachments: [] } } },
      'B2.2': {},
      'B2.5': { fields: null },
      'B2.6': { fields: [] },
      'B2.4': null
    })
    expect(loadFeatureDrafts(fakeStorage({ [FEATURE_DRAFTS_STORAGE_KEY]: raw }))).toEqual({
      'B2.7': { fields: { 'B2.7.r1': { text: '客厅', attachments: [] } } }
    })
  })

  it('无效字段条目被跳过，缺失/错误类型的 text 与 attachments 重置为安全值', () => {
    const raw = JSON.stringify({
      'B2.7': {
        fields: {
          'B2.7.r0': null,
          'B2.7.r1': { text: 123, attachments: null },
          'B2.7.o0': { text: '保留文字', attachments: 'not-array' },
          'B2.7.o1': { attachments: [{ path: 'C:/tmp/a.png', name: 'a.png', kind: 'image' }] }
        }
      }
    })
    expect(loadFeatureDrafts(fakeStorage({ [FEATURE_DRAFTS_STORAGE_KEY]: raw }))).toEqual({
      'B2.7': {
        fields: {
          'B2.7.r1': { text: '', attachments: [] },
          'B2.7.o0': { text: '保留文字', attachments: [] },
          'B2.7.o1': {
            text: '',
            attachments: [{ path: 'C:/tmp/a.png', name: 'a.png', kind: 'image' }]
          }
        }
      }
    })
  })

  it('过滤附件数组中的无效项，保留合法附件字段', () => {
    const raw = JSON.stringify({
      'B2.7': {
        fields: {
          'B2.7.r0': {
            text: '',
            attachments: [
              null,
              { path: 'C:/tmp/a.png', name: 'a.png', kind: 'image', size: 12, role: 'ppt_template' },
              { path: '', name: 'empty.png', kind: 'image' },
              { path: 'C:/tmp/b.png', name: 'b.png', kind: 'video' },
              { path: 'C:/tmp/c.pdf', kind: 'file' },
              { path: 'C:/tmp/d.pdf', name: 'd.pdf', kind: 'file', size: 'bad' }
            ]
          }
        }
      }
    })
    expect(loadFeatureDrafts(fakeStorage({ [FEATURE_DRAFTS_STORAGE_KEY]: raw }))).toEqual({
      'B2.7': {
        fields: {
          'B2.7.r0': {
            text: '',
            attachments: [
              { path: 'C:/tmp/a.png', name: 'a.png', kind: 'image', size: 12, role: 'ppt_template' },
              { path: 'C:/tmp/d.pdf', name: 'd.pdf', kind: 'file' }
            ]
          }
        }
      }
    })
  })

  it('存储不可用或写入失败时不抛错', () => {
    const throwing = {
      getItem: () => {
        throw new Error('blocked')
      },
      setItem: () => {
        throw new Error('quota')
      }
    }
    expect(loadFeatureDrafts(throwing)).toEqual({})
    expect(() => saveFeatureDrafts(drafts, throwing)).not.toThrow()
    expect(loadFeatureDrafts(null)).toEqual({})
    expect(() => saveFeatureDrafts(drafts, null)).not.toThrow()
  })
})
