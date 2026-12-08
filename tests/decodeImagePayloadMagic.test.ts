import { describe, expect, it } from 'vitest'
import { decodeImagePayload } from '../src/runtime/tools/imageChannelExec'

const sig = new AbortController().signal

describe('decodeImagePayload 魔数校验', () => {
  it('PNG 通过', async () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0])
    const buf = await decodeImagePayload({ b64: png.toString('base64'), signal: sig })
    expect(buf.length).toBe(10)
  })
  it('HTML 错误页抛错以触发降级', async () => {
    const html = Buffer.from('<html>502 Bad Gateway</html>').toString('base64')
    await expect(decodeImagePayload({ b64: html, signal: sig })).rejects.toThrow('不是有效图片')
    await expect(
      decodeImagePayload({ dataUrlOrUrl: `data:image/png;base64,${html}`, signal: sig })
    ).rejects.toThrow('不是有效图片')
  })
})
