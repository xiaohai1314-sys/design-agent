import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const mocks = vi.hoisted(() => ({ invoke: vi.fn() }))

vi.mock('../src/runtime/modelFactory', () => ({
  createChatModel: () => ({ invoke: mocks.invoke })
}))

import { createImageReviewTool } from '../src/runtime/tools/imageReviewTool'
import type { ImageReviewToolData } from '../src/shared/imageReviewTypes'

type CallableTool = {
  func: (args: Record<string, unknown>, runManager?: unknown, config?: unknown) => Promise<string>
}

const MAX_REF_BYTES = 8 * 1024 * 1024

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

describe('review_image 双图对照', () => {
  let root: string

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'image-review-'))
    mocks.invoke.mockReset()
  })

  afterEach(() => {
    rmSync(root, { recursive: true, force: true })
  })

  it('参考图压缩失败时不退回单图审查，直接如实返回未审查', async () => {
    const image = join(root, 'render.png')
    writeFileSync(image, Buffer.from('fake-png'))
    // WebP 无法用 pngjs/jpeg-js 解码，超过 8MB 时压缩会失败
    const reference = join(root, 'ref.webp')
    writeFileSync(reference, Buffer.alloc(MAX_REF_BYTES + 1024 * 1024))

    const { tool, recorded, verdicts } = makeTool(root)
    const result = await call(tool, {
      image_path: image,
      requirements: '客厅，南向落地窗',
      reference_image_path: reference
    })

    expect(result.reviewed).toBe(false)
    expect(result.pass).toBeNull()
    expect(String(result.reason)).toContain('参考图')
    expect(mocks.invoke).not.toHaveBeenCalled()
    expect(recorded).toHaveLength(1)
    expect(recorded[0]).toMatchObject({
      reviewed: false,
      pass: null,
      referenceImagePath: reference.replace(/\\/g, '/')
    })
    expect(verdicts).toHaveLength(0)
  })

  it('参考图可用时把两张图都交给模型，并正常返回判定', async () => {
    const image = join(root, 'render.png')
    writeFileSync(image, Buffer.from('fake-png'))
    const reference = join(root, 'ref.png')
    writeFileSync(reference, Buffer.from('fake-ref'))
    mocks.invoke.mockResolvedValue({ content: '{"pass":true,"score":88,"issues":[]}' })

    const { tool, recorded, verdicts } = makeTool(root)
    const result = await call(tool, {
      image_path: image,
      requirements: '客厅，南向落地窗',
      reference_image_path: reference
    })

    expect(result).toMatchObject({ reviewed: true, pass: true, score: 88 })
    expect(result.reference).toBe(reference.replace(/\\/g, '/'))
    expect(mocks.invoke).toHaveBeenCalledTimes(1)

    const messages = mocks.invoke.mock.calls[0][0] as { content: unknown }[]
    const content = messages[1].content as { type: string }[]
    expect(content.filter((part) => part.type === 'image_url')).toHaveLength(2)

    expect(recorded[0]).toMatchObject({
      reviewed: true,
      pass: true,
      referenceImagePath: reference.replace(/\\/g, '/')
    })
    expect(verdicts).toHaveLength(1)
    expect(verdicts[0].pass).toBe(true)
  })
})
