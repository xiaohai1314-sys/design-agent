import { describe, expect, it } from 'vitest'
import { parseByteRange } from '../src/main/byteRange'

describe('parseByteRange（agent-preview 媒体流 Range 解析）', () => {
  it('闭区间范围', () => {
    expect(parseByteRange('bytes=0-99', 1000)).toEqual({ start: 0, end: 99 })
  })
  it('开放结尾到文件末尾，结尾越界钳制', () => {
    expect(parseByteRange('bytes=500-', 1000)).toEqual({ start: 500, end: 999 })
    expect(parseByteRange('bytes=0-99999', 1000)).toEqual({ start: 0, end: 999 })
  })
  it('后缀范围取末尾 N 字节', () => {
    expect(parseByteRange('bytes=-100', 1000)).toEqual({ start: 900, end: 999 })
    expect(parseByteRange('bytes=-5000', 1000)).toEqual({ start: 0, end: 999 })
  })
  it('不合法/多段/越界 → null（回退整流）', () => {
    expect(parseByteRange(null, 1000)).toBeNull()
    expect(parseByteRange('bytes=0-1,5-9', 1000)).toBeNull()
    expect(parseByteRange('bytes=1000-', 1000)).toBeNull()
    expect(parseByteRange('bytes=200-100', 1000)).toBeNull()
    expect(parseByteRange('items=0-1', 1000)).toBeNull()
    expect(parseByteRange('bytes=0-1', 0)).toBeNull()
  })
})
