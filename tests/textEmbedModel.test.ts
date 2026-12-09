import { describe, expect, it } from 'vitest'
import { fuseRrf, regSemanticKey, semanticIndexDirName } from '../src/shared/regSemantic'
import {
  TEXT_EMBED_DEFAULT_BASE,
  TEXT_EMBED_HF_MIRROR_BASE,
  TEXT_EMBED_MODEL_FILES,
  TEXT_EMBED_MODEL_ID,
  textEmbedDownloadUrl,
  textEmbedModelPaths
} from '../src/shared/textEmbedModel'

describe('语义索引共享逻辑', () => {
  it('key 归一化：反斜杠、大小写与首尾空白', () => {
    const a = regSemanticKey({
      sourceFile: 'C:\\Reg\\A.pdf',
      pageNo: 12,
      clauseId: ' 3.1.2 ',
      cite: ' GB 50763 3.1.2 '
    })
    const b = regSemanticKey({
      sourceFile: 'c:/reg/a.pdf',
      pageNo: 12,
      clauseId: '3.1.2',
      cite: 'gb 50763 3.1.2'
    })
    expect(a).toBe(b)
  })

  it('侧车目录名稳定且不同目录不串库', () => {
    expect(semanticIndexDirName('C:\\Regs\\A')).toBe(semanticIndexDirName('c:/regs/a/'))
    expect(semanticIndexDirName('C:/Regs/A')).not.toBe(semanticIndexDirName('C:/Regs/B'))
    expect(semanticIndexDirName('C:/Regs/A')).toMatch(/^[0-9a-f]{16}$/)
  })

  it('RRF：双路都命中的排最前，同 key 保留前一路的对象', () => {
    const keyword = [
      { id: 'a', from: 'keyword' },
      { id: 'b', from: 'keyword' }
    ]
    const vector = [
      { id: 'b', from: 'vector' },
      { id: 'c', from: 'vector' }
    ]
    const fused = fuseRrf([keyword, vector], (item) => item.id)
    // b 两路都命中（1/62 + 1/61）> a 仅关键词第一名（1/61）> c 仅向量第二名（1/62）
    expect(fused.map((item) => item.id)).toEqual(['b', 'a', 'c'])
    expect(fused.find((item) => item.id === 'b')?.from).toBe('keyword')
  })

  it('RRF：空列表不报错', () => {
    expect(fuseRrf([[], []], (item: { id: string }) => item.id)).toEqual([])
  })
})

describe('语义模型常量', () => {
  it('路径用正斜杠且带模型与词表', () => {
    const paths = textEmbedModelPaths('C:\\Users\\x\\models\\bge\\')
    expect(paths.model).toBe('C:/Users/x/models/bge/model_quantized.onnx')
    expect(paths.vocab).toBe('C:/Users/x/models/bge/vocab.txt')
  })

  it('镜像地址替换默认仓库前缀', () => {
    const spec = TEXT_EMBED_MODEL_FILES[0].url
    expect(spec.startsWith(TEXT_EMBED_DEFAULT_BASE)).toBe(true)
    expect(textEmbedDownloadUrl(spec, TEXT_EMBED_HF_MIRROR_BASE)).toBe(
      spec.replace(TEXT_EMBED_DEFAULT_BASE, TEXT_EMBED_HF_MIRROR_BASE)
    )
    expect(textEmbedDownloadUrl(spec)).toBe(spec)
  })

  it('模型与词表是必需文件，且都带 64 位 SHA-256', () => {
    const required = TEXT_EMBED_MODEL_FILES.filter((file) => file.required).map((file) => file.name)
    expect(required).toEqual(['model_quantized.onnx', 'vocab.txt'])
    for (const file of TEXT_EMBED_MODEL_FILES) {
      expect(file.sha256).toMatch(/^[0-9a-f]{64}$/)
      expect(file.expectedBytes).toBeGreaterThan(0)
    }
    expect(TEXT_EMBED_MODEL_ID).toBe('bge-small-zh-v1.5')
  })
})
