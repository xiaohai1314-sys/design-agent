import { describe, expect, it } from 'vitest'
import type { InspirationIndexRecord } from '../src/shared/protocol'
import { encodeVector } from '../src/runtime/tools/clipVectors'
import { inspirationVectors } from '../src/runtime/tools/inspirationSearchCore'

const record = (overrides: Partial<InspirationIndexRecord> = {}): InspirationIndexRecord => ({
  id: 'r1',
  kind: 'recipe',
  title: '木屋',
  tags: [],
  source: 'test',
  ...overrides
})

describe('inspirationVectors（向量解码缓存）', () => {
  it('同一条记录只解码一次，返回同一份缓存对象', () => {
    const rec = record({
      textVector: encodeVector(new Float32Array([1, 2, 3])),
      imageVector: encodeVector(new Float32Array([4, 5, 6]))
    })
    const first = inspirationVectors(rec)
    const second = inspirationVectors(rec)
    expect(first).toBe(second)
    expect(Array.from(first.text ?? [])).toEqual([1, 2, 3])
    expect(Array.from(first.image ?? [])).toEqual([4, 5, 6])
  })

  it('没有向量的记录返回 null，坏 Base64 也退化为 null', () => {
    expect(inspirationVectors(record())).toEqual({ text: null, image: null })
    const broken = inspirationVectors(record({ textVector: 'not-base64!!' }))
    expect(broken.text).toBeNull()
  })
})
