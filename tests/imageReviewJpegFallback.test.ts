import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PNG } from 'pngjs'
import jpeg from 'jpeg-js'

const mocks = vi.hoisted(() => ({ invoke: vi.fn() }))

vi.mock('../src/runtime/modelFactory', () => ({
  createChatModel: () => ({ invoke: mocks.invoke })
}))

import {
  createImageReviewTool,
  isImageNotRecognizedError
} from '../src/runtime/tools/imageReviewTool'
import { forceJpegUnderLimit } from '../src/runtime/tools/imageResize'
import type { ImageReviewToolData } from '../src/shared/imageReviewTypes'

type CallableTool = {
  func: (args: Record<string, unknown>, runManager?: unknown, config?: unknown) => Promise<string>
}

function makePng(width = 16, height = 12): Buffer {
  const png = new PNG({ width, height })
  for (let i = 0; i < png.data.length; i += 4) {
    png.data[i] = 200
    png.data[i + 1] = 80
    png.data[i + 2] = 40
    png.data[i + 3] = 255
  }
  return PNG.sync.write(png)
}

function makeTool(root: string) {
  const recorded: ImageReviewToolData[] = []
  const verdicts: { path: string; pass: boolean; issues: string[] }[] = []
  const tool = createImageReviewTool({
    rootDir: root,
    modelProfile: { model: 'mock-vision' } as never,
    signal: new AbortController().signal,
    recordToolData: (_id, data) => {
      recorded.push(data)
    },
    onReviewed: (path, verdict) => {
      verdicts.push({ path, ...verdict })
    }
  }) as unknown as CallableTool
  return { tool, recorded, verdicts }
}

async function call(tool: CallableTool, args: Record<string, unknown>) {
  const raw = await tool.func(args, undefined, { configurable: { toolCallId: 'call-1' } })
  return JSON.parse(raw) as Record<string, unknown>
}

function imageUrls(call: unknown[]): string[] {
  const messages = call as { content: unknown }[]
  const content = messages[1].content as { type: string; image_url?: { url: string } }[]
  return content.filter((part) => part.type === 'image_url').map((part) => part.image_url?.url ?? '')
}

describe('isImageNotRecognizedError', () => {
  it('识别 GLM 11135 与常见「不认图」报错', () => {
    expect(
      isImageNotRecognizedError('400 {"error":{"code":"11135","message":"Image not recognized"}}')
    ).toBe(true)
    expect(isImageNotRecognizedError('图片无法识别')).toBe(true)
    expect(isImageNotRecognizedError('圖片無法辨識')).toBe(true)
    expect(isImageNotRecognizedError('unsupported image format')).toBe(true)
    expect(isImageNotRecognizedError('invalid image data')).toBe(true)
  })

  it('超时、鉴权、限流不触发重试', () => {
    expect(isImageNotRecognizedError('审查超时（60 秒）')).toBe(false)
    expect(isImageNotRecognizedError('401 Unauthorized')).toBe(false)
    expect(isImageNotRecognizedError('429 rate limit')).toBe(false)
    expect(isImageNotRecognizedError('fetch failed')).toBe(false)
  })
})

describe('forceJpegUnderLimit', () => {
  it('把 PNG 转成可解码的 JPEG', () => {
    const png = makePng()
    const out = forceJpegUnderLimit(png, 'image/png', 8 * 1024 * 1024, 2048)
    expect(out).not.toBeNull()
    expect(out!.mime).toBe('image/jpeg')
    expect(out!.buf[0]).toBe(0xff)
    expect(out!.buf[1]).toBe(0xd8)
    const decoded = jpeg.decode(out!.buf, { useTArray: true })
    expect(decoded.width).toBe(16)
    expect(decoded.height).toBe(12)
  })

  it('超过最大边时缩放', () => {
    const png = makePng(400, 200)
    const out = forceJpegUnderLimit(png, 'image/png', 8 * 1024 * 1024, 100)
    expect(out).not.toBeNull()
    const decoded = jpeg.decode(out!.buf, { useTArray: true })
    expect(Math.max(decoded.width, decoded.height)).toBeLessThanOrEqual(100)
  })

  it('无法解码的格式返回 null', () => {
    expect(forceJpegUnderLimit(Buffer.from('not-an-image'), 'image/webp', 1024, 2048)).toBeNull()
  })
})

describe('review_image 不认图时转 JPEG 重试', () => {
  let root: string

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'image-review-jpeg-'))
    mocks.invoke.mockReset()
  })

  afterEach(() => {
    rmSync(root, { recursive: true, force: true })
  })

  it('PNG 首次报「Image not recognized」后转 JPEG 重试，结论仍挂回原 PNG', async () => {
    const image = join(root, 'render.png')
    writeFileSync(image, makePng())
    const mtimeMs = statSync(image).mtimeMs
    mocks.invoke
      .mockRejectedValueOnce(
        new Error('400 {"error":{"code":"11135","message":"Image not recognized"}}')
      )
      .mockResolvedValueOnce({ content: '{"pass":true,"score":90,"issues":[]}' })

    const { tool, recorded, verdicts } = makeTool(root)
    const result = await call(tool, {
      image_path: image,
      requirements: '客厅，南向落地窗'
    })

    expect(result).toMatchObject({ reviewed: true, pass: true, score: 90 })
    expect(mocks.invoke).toHaveBeenCalledTimes(2)

    const first = imageUrls(mocks.invoke.mock.calls[0][0])
    const second = imageUrls(mocks.invoke.mock.calls[1][0])
    expect(first).toHaveLength(1)
    expect(first[0].startsWith('data:image/png;base64,')).toBe(true)
    expect(second).toHaveLength(1)
    expect(second[0].startsWith('data:image/jpeg;base64,')).toBe(true)

    const expectedPath = image.replace(/\\/g, '/')
    expect(recorded[0]).toMatchObject({
      reviewed: true,
      pass: true,
      imagePath: expectedPath,
      imageMtimeMs: mtimeMs
    })
    expect(recorded[0].imagePath.endsWith('.png')).toBe(true)
    expect(verdicts).toEqual([{ path: expectedPath, pass: true, issues: [] }])
  })

  it('双图对照时参考图也转成 JPEG 重试', async () => {
    const image = join(root, 'render.png')
    const reference = join(root, 'ref.png')
    writeFileSync(image, makePng())
    writeFileSync(reference, makePng(8, 8))
    mocks.invoke
      .mockRejectedValueOnce(new Error('Image not recognized'))
      .mockResolvedValueOnce({ content: '{"pass":false,"score":40,"issues":["门洞位置漂移"]}' })

    const { tool, recorded } = makeTool(root)
    const result = await call(tool, {
      image_path: image,
      requirements: '客厅，南向落地窗',
      reference_image_path: reference
    })

    expect(result).toMatchObject({ reviewed: true, pass: false })
    expect(mocks.invoke).toHaveBeenCalledTimes(2)
    const second = imageUrls(mocks.invoke.mock.calls[1][0])
    expect(second).toHaveLength(2)
    expect(second.every((url) => url.startsWith('data:image/jpeg;base64,'))).toBe(true)
    expect(recorded[0].referenceImagePath).toBe(reference.replace(/\\/g, '/'))
  })

  it('原图已是 JPEG 时不重复重试，如实返回未审查', async () => {
    const image = join(root, 'render.jpg')
    writeFileSync(image, jpeg.encode({ data: new Uint8Array(16 * 16 * 4), width: 16, height: 16 }, 80).data)
    mocks.invoke.mockRejectedValueOnce(new Error('Image not recognized'))

    const { tool, recorded } = makeTool(root)
    const result = await call(tool, {
      image_path: image,
      requirements: '客厅，南向落地窗'
    })

    expect(result.reviewed).toBe(false)
    expect(mocks.invoke).toHaveBeenCalledTimes(1)
    expect(recorded[0]).toMatchObject({ reviewed: false, pass: null })
  })

  it('重试仍失败时说明已转 JPEG 重试过', async () => {
    const image = join(root, 'render.png')
    writeFileSync(image, makePng())
    mocks.invoke.mockRejectedValue(new Error('Image not recognized'))

    const { tool } = makeTool(root)
    const result = await call(tool, {
      image_path: image,
      requirements: '客厅，南向落地窗'
    })

    expect(result.reviewed).toBe(false)
    expect(mocks.invoke).toHaveBeenCalledTimes(2)
    expect(String(result.reason)).toContain('JPEG')
  })
})
