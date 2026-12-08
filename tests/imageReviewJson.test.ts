import { describe, expect, it } from 'vitest'
import { extractJsonObject } from '../src/runtime/tools/imageReviewTool'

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
