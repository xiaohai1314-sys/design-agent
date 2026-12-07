import { describe, expect, it as test } from 'vitest'
import { extFromImageMagic, imagePathWithMagicExt } from '../src/runtime/tools/imageMagic'

const pngSig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const jpgSig = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10])
const webpSig = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBPVP8 ')])
const gifSig = Buffer.from('GIF89a', 'ascii')
const html = Buffer.from('<html>error</html>', 'utf8')

describe('imageMagic（按魔数识别图片格式）', () => {
  test('识别 png / jpg / webp / gif', () => {
    expect(extFromImageMagic(pngSig)).toBe('png')
    expect(extFromImageMagic(jpgSig)).toBe('jpg')
    expect(extFromImageMagic(webpSig)).toBe('webp')
    expect(extFromImageMagic(gifSig)).toBe('gif')
  })

  test('HTML 错误页 / 空响应不被当成图片', () => {
    expect(extFromImageMagic(html)).toBeNull()
    expect(extFromImageMagic(Buffer.alloc(0))).toBeNull()
  })

  test('输出路径按实际格式改扩展名，非法内容直接抛错', () => {
    expect(imagePathWithMagicExt('/tmp/a.png', jpgSig)).toBe('/tmp/a.jpg')
    expect(imagePathWithMagicExt('/tmp/a.png', webpSig)).toBe('/tmp/a.webp')
    expect(imagePathWithMagicExt('/tmp/a.png', pngSig)).toBe('/tmp/a.png')
    expect(() => imagePathWithMagicExt('/tmp/a.png', html)).toThrow(/不是有效图片/)
  })
})
