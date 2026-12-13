import { describe, expect, it } from 'vitest'
import { extractJsonObject, normalizeReviewResult } from '../src/runtime/tools/imageReviewTool'

describe('extractJsonObject（审图结果解析）', () => {
  it('纯 JSON', () => {
    expect(extractJsonObject('{"pass":true,"score":90}')).toEqual({ pass: true, score: 90 })
  })
  it('```json 代码块', () => {
    expect(extractJsonObject('结果如下：\n```json\n{"pass":false}\n```')).toEqual({ pass: false })
  })
  it('前后夹文字且有多段花括号时取第一个合法对象', () => {
    const text = '先看 {这不是 JSON} 然后 {"pass":true,"issues":["左墙 {细节}"]} 补充 {"x":1}'
    expect(extractJsonObject(text)).toEqual({ pass: true, issues: ['左墙 {细节}'] })
  })
  it('字符串内的花括号与转义引号不干扰配对', () => {
    expect(extractJsonObject('{"prompt_fix":"加 \\"}\\" 号"}')).toEqual({ prompt_fix: '加 "}" 号' })
  })
  it('无可解析对象返回 null', () => {
    expect(extractJsonObject('模型拒绝回答')).toBeNull()
    expect(extractJsonObject('{坏的 json')).toBeNull()
  })
})

describe('normalizeReviewResult（审图结果校验）', () => {
  it('空对象不算不通过：缺少 pass 时返回 null', () => {
    expect(normalizeReviewResult({})).toBeNull()
    expect(normalizeReviewResult({ score: 88 })).toBeNull()
  })
  it('pass 不是布尔值时不采信', () => {
    expect(normalizeReviewResult({ pass: 'true' })).toBeNull()
    expect(normalizeReviewResult({ pass: 1 })).toBeNull()
    expect(normalizeReviewResult({ pass: null })).toBeNull()
  })
  it('超出 0–100 的分数不采信，但保留通过判定', () => {
    expect(normalizeReviewResult({ pass: true, score: 999 })).toEqual({ pass: true, score: undefined, issues: [], promptFix: '' })
    expect(normalizeReviewResult({ pass: true, score: -1 })!.score).toBeUndefined()
    expect(normalizeReviewResult({ pass: true, score: Number.NaN })!.score).toBeUndefined()
  })
  it('合法分数保留', () => {
    expect(normalizeReviewResult({ pass: false, score: 87.5 })!.score).toBe(87.5)
    expect(normalizeReviewResult({ pass: true, score: 0 })!.score).toBe(0)
    expect(normalizeReviewResult({ pass: true, score: 100 })!.score).toBe(100)
  })
  it('issues 只保留非空字符串，prompt_fix 只保留字符串', () => {
    expect(
      normalizeReviewResult({ pass: false, issues: ['左墙缺窗', 3, '', null, '  '], prompt_fix: 42 })
    ).toEqual({ pass: false, score: undefined, issues: ['左墙缺窗'], promptFix: '' })
    expect(normalizeReviewResult({ pass: false, issues: '不是数组' })!.issues).toEqual([])
  })
})
