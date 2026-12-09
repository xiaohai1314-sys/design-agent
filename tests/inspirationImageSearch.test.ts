import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

const { embedImageMock, embedTextMock } = vi.hoisted(() => ({
  embedImageMock: vi.fn(async () => new Float32Array([1, 0])),
  embedTextMock: vi.fn(async () => new Float32Array([1, 0]))
}))
vi.mock('../src/main/clipCompute', () => ({
  clipEmbedImage: embedImageMock,
  clipEmbedText: embedTextMock
}))

import { encodeVector } from '../src/runtime/tools/clipVectors'
import { searchLocalInspiration } from '../src/main/inspirationSearchService'

describe('searchLocalInspiration 以图搜图', () => {
  const dirs: string[] = []

  const setup = (): { folder: string; modelDir: string } => {
    const root = mkdtempSync(join(tmpdir(), 'insp-image-'))
    dirs.push(root)
    const folder = join(root, 'library')
    const modelDir = join(root, 'model')
    mkdirSync(folder, { recursive: true })
    mkdirSync(modelDir, { recursive: true })
    writeFileSync(join(modelDir, 'model_fp16.onnx'), '')
    writeFileSync(join(modelDir, 'vocab.txt'), '')
    writeFileSync(
      join(folder, 'inspiration-index.json'),
      JSON.stringify({
        records: [
          { id: 'close', kind: 'recipe', title: '相近参考', tags: [], source: 'test', imageVector: encodeVector(new Float32Array([1, 0])) },
          { id: 'far', kind: 'recipe', title: '不相关', tags: [], source: 'test', imageVector: encodeVector(new Float32Array([0, 1])) }
        ]
      })
    )
    return { folder, modelDir }
  }

  afterEach(() => {
    embedImageMock.mockClear()
    embedTextMock.mockClear()
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
  })

  it('按参考图图像向量排序，并标记 imageUsed', async () => {
    const { folder, modelDir } = setup()
    const res = await searchLocalInspiration({
      folder,
      clipModelDir: modelDir,
      query: '',
      imagePath: '/tmp/ref.png'
    })
    expect(res.ok).toBe(true)
    expect(res.imageUsed).toBe(true)
    expect(res.vectorUsed).toBe(true)
    expect(res.hits[0]?.id).toBe('close')
    expect(embedImageMock).toHaveBeenCalledWith(modelDir, '/tmp/ref.png')
  })

  it('参考图无法解码时明确报错，而不是静默退回全部列表', async () => {
    const { folder, modelDir } = setup()
    embedImageMock.mockRejectedValueOnce(new Error('decode failed'))
    const res = await searchLocalInspiration({
      folder,
      clipModelDir: modelDir,
      query: '',
      imagePath: '/tmp/bad.webp'
    })
    expect(res.ok).toBe(false)
    expect(res.error).toContain('以图搜图未生效')
  })
})
