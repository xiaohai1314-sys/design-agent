import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it, vi } from 'vitest'
import type { ImageGenChannel } from '../src/shared/protocol'
import { runImageOnChannel } from '../src/runtime/tools/imageChannelExec'

/**
 * 各渠道参考图入参差异的兜底：部分兼容层只认单图 `image` 字段、不认 `image[]`，
 * 多图请求被 400 拒绝时应退化为首图重试，而不是让整条渠道作废。
 */

/** 1×1 透明 PNG（魔数合法，能通过 decodeImagePayload 校验） */
const PNG_B64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
const PNG = Buffer.from(PNG_B64, 'base64')

const dir = mkdtempSync(join(tmpdir(), 'design-agent-ref-'))
const refFiles = ['a.png', 'b.png', 'c.png'].map((name) => {
  const p = join(dir, name)
  writeFileSync(p, PNG)
  return p
})

afterAll(() => rmSync(dir, { recursive: true, force: true }))

const channel = (patch: Partial<ImageGenChannel> = {}): ImageGenChannel => ({
  id: 'c1',
  name: '兼容层',
  enabled: true,
  baseUrl: 'https://api.example.com/v1',
  apiKey: 'sk',
  model: 'seedream-3.0',
  protocol: 'images-first',
  ...patch
})

describe('图生图多参考图降级', () => {
  it('image[] 被 400 拒绝后，同渠道退化为首图重试并成功出图', async () => {
    const forms: FormData[] = []
    const fetchMock = vi.fn(async (_url: string, init: { body: FormData }) => {
      forms.push(init.body)
      if (forms.length === 1) {
        return new Response(JSON.stringify({ error: { message: 'unknown field image[]' } }), {
          status: 400
        })
      }
      return new Response(JSON.stringify({ data: [{ b64_json: PNG_B64 }] }), { status: 200 })
    })
    vi.stubGlobal('fetch', fetchMock)

    const hit = await runImageOnChannel({
      channel: channel(),
      req: { kind: 'edit', prompt: '换成现代简约风格', refPaths: refFiles },
      signal: new AbortController().signal
    })

    expect(hit.buf.length).toBeGreaterThan(0)
    // 降级后如实回传实际使用张数，供上层提示「参考图仅用 1/3 张」
    expect(hit.usedRefCount).toBe(1)
    expect(forms).toHaveLength(2)
    // 首次：三张参考图走 image[]
    expect(forms[0].getAll('image[]')).toHaveLength(3)
    // 重试：只带首图，字段名回到单图 image
    expect(forms[1].getAll('image[]')).toHaveLength(0)
    expect(forms[1].getAll('image')).toHaveLength(1)

    vi.unstubAllGlobals()
  })

  it('单图请求被 400 时不触发多图重试（只走一次 /images/edits，其余为协议兜底）', async () => {
    const urls: string[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        urls.push(url)
        return new Response(JSON.stringify({ error: { message: 'bad request' } }), { status: 400 })
      })
    )

    await expect(
      runImageOnChannel({
        channel: channel(),
        req: { kind: 'edit', prompt: 'p', refPaths: [refFiles[0]] },
        signal: new AbortController().signal
      })
    ).rejects.toThrow()

    // images-first 失败后仍会兜底 chat 协议，因此总调用数可能 >1；
    // 但 /images/edits 只应命中一次——多图重试不得对单图请求生效
    expect(urls.filter((u) => u.endsWith('/images/edits'))).toHaveLength(1)
    vi.unstubAllGlobals()
  })

  it('gpt-image 类模型 images 失败后不再请求注定 400 的 /chat/completions', async () => {
    const urls: string[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        urls.push(url)
        return new Response(
          JSON.stringify({ error: { message: 'This model is not supported on the Chat Completions endpoint' } }),
          { status: 400 }
        )
      })
    )

    await expect(
      runImageOnChannel({
        channel: channel({ model: 'gpt-image-2.6', protocol: 'auto' }),
        req: { kind: 'edit', prompt: 'p', refPaths: [refFiles[0]] },
        signal: new AbortController().signal
      })
    ).rejects.toThrow(/gpt-image-2\.6/)

    expect(urls.some((u) => u.endsWith('/chat/completions'))).toBe(false)
    vi.unstubAllGlobals()
  })
})
