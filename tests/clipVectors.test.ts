import { describe, expect, it } from 'vitest'
import { cosine, decodeVector, encodeVector } from '../src/runtime/tools/clipVectors'

describe('clipVectors', () => {
  it('encode/decode 往返保持数值', () => {
    const vec = new Float32Array([0.25, -1.5, 3, 0])
    const back = decodeVector(encodeVector(vec))
    expect(back).not.toBeNull()
    expect(Array.from(back!)).toEqual(Array.from(vec))
  })

  it('非法输入返回 null 而不是抛异常', () => {
    expect(decodeVector(undefined)).toBeNull()
    expect(decodeVector('')).toBeNull()
    expect(decodeVector('abc')).toBeNull() // 不是 4 字节对齐
  })

  it('余弦相似度：归一化向量下同向为 1、正交为 0、反向为 -1', () => {
    expect(cosine(new Float32Array([1, 0]), new Float32Array([1, 0]))).toBeCloseTo(1)
    expect(cosine(new Float32Array([1, 0]), new Float32Array([0, 1]))).toBeCloseTo(0)
    expect(cosine(new Float32Array([1, 0]), new Float32Array([-1, 0]))).toBeCloseTo(-1)
  })
})
