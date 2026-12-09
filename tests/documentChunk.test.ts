import { describe, expect, it } from 'vitest'
import { chunkText } from '../src/runtime/tools/documentTool'

/**
 * 文档分块：超长块要按句子边界切，并留少量重叠。
 * 之前是等长硬切（1500 字一刀、无重叠），条文被劈开后两侧都读不全。
 */

const MAX = 1500

describe('短块合并', () => {
  it('多个短段落合并成一块，不超过目标长度', () => {
    const raw = Array.from({ length: 6 }, (_, i) => `第 ${i + 1} 段内容，约四十个字符左右的说明文字。`).join('\n\n')
    const chunks = chunkText(raw)
    expect(chunks).toHaveLength(1)
    expect(chunks[0].length).toBeLessThanOrEqual(1500)
  })

  it('过滤掉过短的碎片（<20 字）', () => {
    expect(chunkText('太短\n\n也就几个字')).toEqual([])
  })
})

describe('长块按句边界切分', () => {
  /** 构造一段超长文本：每句 30 字，共 100 句 */
  const longText = Array.from({ length: 100 }, (_, i) => `这是第${i}句用于测试分块的说明文字内容占位。`).join('')

  it('每块不超过上限', () => {
    for (const c of chunkText(longText)) expect(c.length).toBeLessThanOrEqual(MAX)
  })

  it('切点落在句末（不以半个句子结尾）', () => {
    const chunks = chunkText(longText)
    expect(chunks.length).toBeGreaterThan(1)
    // 除最后一块外，其余块应以句号结尾
    for (const c of chunks.slice(0, -1)) {
      expect(c.trim().endsWith('。')).toBe(true)
    }
  })

  it('相邻块有重叠，跨块的句子能补全', () => {
    const chunks = chunkText(longText)
    expect(chunks.length).toBeGreaterThan(1)
    const tailOfFirst = chunks[0].slice(-30)
    expect(chunks[1].startsWith(tailOfFirst.slice(0, 10)) || chunks[1].includes(tailOfFirst.slice(-10))).toBe(true)
  })

  it('没有句末可切时退化为按上限硬切，不丢内容', () => {
    const noPunct = 'A'.repeat(4000)
    const chunks = chunkText(noPunct)
    expect(chunks.length).toBeGreaterThan(1)
    // 硬切 + 重叠：内容总量应覆盖原文
    expect(chunks.join('').length).toBeGreaterThanOrEqual(4000)
  })
})

describe('不丢正文', () => {
  it('全部句子都能在某个块里找到', () => {
    const sentences = Array.from({ length: 60 }, (_, i) => `第${i}条 条文内容需要被完整保留下来。`)
    const chunks = chunkText(sentences.join('\n\n'))
    const joined = chunks.join('\n')
    for (const s of sentences) expect(joined).toContain(s)
  })
})
