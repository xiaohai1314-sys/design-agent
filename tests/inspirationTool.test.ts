import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { encodeVector } from '../src/runtime/tools/clipVectors'

// 用假的 CLIP 引擎替换真实实现：测试不该拉入 377MB 的 onnxruntime。
// vi.hoisted 保证 mock 工厂引用的变量先于模块初始化就绪。
const { embedImage, embedText } = vi.hoisted(() => ({
  embedImage: vi.fn(),
  embedText: vi.fn()
}))
vi.mock('../src/runtime/tools/clipEngine', () => ({
  getClipEngine: async () => ({ embedText, embedImage })
}))

import { createSearchInspirationTool } from '../src/runtime/tools/inspirationTool'

/**
 * 以图搜图的诚实性：image_path 传了但参考图缺失/越界/解码失败时，
 * 工具必须明说「以图搜图未生效」，否则模型会凭 vectorUsed=true（文本语义）
 * 宣称「已按图搜到相似参考」，误导用户。
 */
describe('search_inspiration 以图搜图失败提示', () => {
  let folder: string

  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), 'insp-tool-'))
    writeFileSync(
      join(folder, 'inspiration-index.json'),
      JSON.stringify({
        version: 2,
        records: [
          {
            id: 'r1',
            kind: 'recipe',
            title: '木屋',
            tags: [],
            source: 'test',
            textVector: encodeVector(new Float32Array(512).fill(0.1))
          }
        ]
      })
    )
    // 占位参考图：真实解码由被 mock 的 embedImage 决定，这里只需文件存在且是 PNG 魔数
    // （查询侧会先做「是否可解码格式」判断，非 JPEG/PNG 会走 Python 转码）
    writeFileSync(join(folder, 'ref.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  })

  afterEach(() => {
    rmSync(folder, { recursive: true, force: true })
    vi.clearAllMocks()
  })

  const run = (args: Record<string, unknown>): Promise<unknown> => {
    const tool = createSearchInspirationTool({
      inspirationFolder: folder,
      clipModelDir: 'dummy-model-dir',
      signal: new AbortController().signal,
      recordToolData: () => {}
    })
    return tool.func(args, {} as never, {} as never) as Promise<unknown>
  }

  it('参考图解码失败 → 结果明确提示以图搜图未生效（文本语义仍生效）', async () => {
    embedText.mockResolvedValue(new Float32Array(512).fill(0.1))
    embedImage.mockRejectedValue(new Error('不支持的图片格式'))
    const out = await run({ query: '木屋', image_path: 'ref.png' })
    const parsed = JSON.parse(String(out))
    expect(parsed.vectorNote).toContain('以图搜图未生效')
    expect(parsed.vectorUsed).toBe(true)
  })

  it('参考图不在灵感库目录内 → 同样提示未生效', async () => {
    embedText.mockResolvedValue(new Float32Array(512).fill(0.1))
    embedImage.mockResolvedValue(new Float32Array(512).fill(0.2))
    const out = await run({ query: '木屋', image_path: '../../outside.png' })
    const parsed = JSON.parse(String(out))
    expect(parsed.vectorNote).toContain('以图搜图未生效')
  })

  it('以图搜图成功时不出现该提示', async () => {
    embedText.mockResolvedValue(new Float32Array(512).fill(0.1))
    embedImage.mockResolvedValue(new Float32Array(512).fill(0.2))
    const out = await run({ query: '木屋', image_path: 'ref.png' })
    const parsed = JSON.parse(String(out))
    expect(parsed.vectorNote).toBeUndefined()
  })
})
