import { describe, expect, it } from 'vitest'
import { alphaHintFromBuffer } from '../src/main/imageAlphaHint'

const pngHeader = (colorType: number, withTrns = false): Buffer => {
  const buf = Buffer.alloc(64)
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf, 0)
  buf.writeUInt32BE(13, 8)
  buf.write('IHDR', 12, 'ascii')
  buf[24] = 8
  buf[25] = colorType
  if (withTrns) buf.write('tRNS', 40, 'ascii')
  return buf
}

const webpHeader = (fourcc: string, flags = 0): Buffer => {
  const buf = Buffer.alloc(64)
  buf.write('RIFF', 0, 'ascii')
  buf.writeUInt32LE(56, 4)
  buf.write('WEBP', 8, 'ascii')
  buf.write(fourcc, 12, 'ascii')
  buf.writeUInt32LE(10, 16)
  buf[20] = flags
  return buf
}

const gifHeader = (transparent: boolean): Buffer => {
  const buf = Buffer.alloc(64)
  buf.write('GIF89a', 0, 'ascii')
  buf[20] = 0x21
  buf[21] = 0xf9
  buf[22] = 0x04
  buf[23] = transparent ? 0x01 : 0x00
  return buf
}

describe('alphaHintFromBuffer', () => {
  it('PNG：带 alpha 的颜色类型与 tRNS 判为可能透明', () => {
    expect(alphaHintFromBuffer(pngHeader(6), '.png')).toBe(true)
    expect(alphaHintFromBuffer(pngHeader(4), '.png')).toBe(true)
    expect(alphaHintFromBuffer(pngHeader(2, true), '.png')).toBe(true)
    expect(alphaHintFromBuffer(pngHeader(2), '.png')).toBe(false)
    expect(alphaHintFromBuffer(pngHeader(3), '.png')).toBe(false)
  })

  it('WebP：VP8X alpha 标志 / VP8L 判透明，有损 VP8 不透明', () => {
    expect(alphaHintFromBuffer(webpHeader('VP8X', 0x10), '.webp')).toBe(true)
    expect(alphaHintFromBuffer(webpHeader('VP8X', 0x00), '.webp')).toBe(false)
    expect(alphaHintFromBuffer(webpHeader('VP8 '), '.webp')).toBe(false)
    const lossless = webpHeader('VP8L')
    lossless[24] = 0x10
    expect(alphaHintFromBuffer(lossless, '.webp')).toBe(true)
  })

  it('GIF：Graphic Control Extension 的透明色标志', () => {
    expect(alphaHintFromBuffer(gifHeader(true), '.gif')).toBe(true)
    expect(alphaHintFromBuffer(gifHeader(false), '.gif')).toBe(false)
  })

  it('JPEG / BMP 一律不透明；头信息不足时保守判透明', () => {
    expect(alphaHintFromBuffer(Buffer.from([0xff, 0xd8, 0xff, 0xe0]), '.jpg')).toBe(false)
    expect(alphaHintFromBuffer(Buffer.alloc(2), '.png')).toBe(true)
    expect(alphaHintFromBuffer(Buffer.alloc(2), '.webp')).toBe(true)
  })
})
