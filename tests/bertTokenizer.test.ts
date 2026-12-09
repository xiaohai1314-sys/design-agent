import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { BertTokenizer } from '../src/runtime/tools/clipEngine'

/** 语义模型复用 CLIP 的中文 BERT 分词器：CJK 逐字切分、[CLS]/[SEP] 包裹、未知词 [UNK] */
describe('BertTokenizer（BGE 文本嵌入复用）', () => {
  const dirs: string[] = []
  const makeTokenizer = (): BertTokenizer => {
    const dir = mkdtempSync(join(tmpdir(), 'bert-tok-'))
    dirs.push(dir)
    const vocab = [
      '[PAD]',
      '[UNK]',
      '[CLS]',
      '[SEP]',
      '无',
      '障',
      '碍',
      '厕',
      '所',
      '空',
      '间',
      'hello',
      'world',
      '##ing'
    ]
    const path = join(dir, 'vocab.txt')
    writeFileSync(path, vocab.join('\n'))
    return new BertTokenizer(path)
  }
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
  })

  it('中文逐字切分并包裹特殊标记', () => {
    expect(makeTokenizer().encode('无障碍')).toEqual([2, 4, 5, 6, 3])
  })

  it('英文整词命中', () => {
    expect(makeTokenizer().encode('hello')).toEqual([2, 11, 3])
  })

  it('未知字符回退 [UNK]', () => {
    expect(makeTokenizer().encode('x')).toEqual([2, 1, 3])
  })

  it('超长文本按 maxLen 截断，仍保留 [SEP]', () => {
    const ids = makeTokenizer().encode('无无障碍碍'.repeat(300), 16)
    expect(ids).toHaveLength(16)
    expect(ids[0]).toBe(2)
    expect(ids[ids.length - 1]).toBe(3)
  })
})
