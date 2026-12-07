import { describe, expect, it as test } from 'vitest'
import { applyUpdateStyleToBlock } from '../src/main/pptPatcher'
import { patchRPrChildren } from '../src/main/pptRpr'
import type { PptOperation } from '../src/shared/protocol'

describe('rPr 子元素排序（CT_TextCharacterProperties）', () => {
  test('填充与字体按规范顺序重排，嵌套 ln 内填充不受影响', () => {
    const body =
      '<a:latin typeface="Arial"/><a:ln w="12700"><a:solidFill><a:srgbClr val="000000"/></a:solidFill></a:ln>' +
      '<a:solidFill><a:srgbClr val="FF0000"/></a:solidFill><a:hlinkClick r:id="rId2"/>'
    const out = patchRPrChildren(body, { fillHex: '00FF00', fontFace: '微软雅黑' })
    const idxLn = out.indexOf('<a:ln')
    const idxFill = out.indexOf('<a:solidFill><a:srgbClr val="00FF00"/>')
    const idxLatin = out.indexOf('<a:latin typeface="微软雅黑"/>')
    const idxEa = out.indexOf('<a:ea typeface="微软雅黑"/>')
    const idxHlink = out.indexOf('<a:hlinkClick')
    expect(idxLn).toBeGreaterThanOrEqual(0)
    expect(idxLn).toBeLessThan(idxFill)
    expect(idxFill).toBeLessThan(idxLatin)
    expect(idxLatin).toBeLessThan(idxEa)
    expect(idxEa).toBeLessThan(idxHlink)
    // 嵌套在 ln 内的原填充保留
    expect(out).toContain('<a:ln w="12700"><a:solidFill><a:srgbClr val="000000"/></a:solidFill></a:ln>')
    // 顶层旧填充与旧字体被替换
    expect(out).not.toContain('FF0000')
    expect(out).not.toContain('Arial')
  })

  test('noFill / gradFill 等互斥填充被移除', () => {
    const body = '<a:noFill/><a:gradFill><a:gsLst/></a:gradFill>'
    const out = patchRPrChildren(body, { fillHex: '112233' })
    expect(out).not.toContain('<a:noFill/>')
    expect(out).not.toContain('gradFill')
    expect(out).toContain('<a:solidFill><a:srgbClr val="112233"/></a:solidFill>')
  })
})

describe('update_style 自闭合 rPr 回归', () => {
  test('自闭合 rPr 不再吞掉后续 run 文本', () => {
    const block =
      '<a:r><a:rPr lang="zh-CN"/><a:t>标题</a:t></a:r>' +
      '<a:r><a:rPr sz="2400"><a:solidFill><a:srgbClr val="FF0000"/></a:solidFill></a:rPr><a:t>副标题</a:t></a:r>'
    const op = {
      op: 'update_style',
      slideId: 'slide-1',
      elementId: 'slide-1-el-2',
      fontSizePt: 32
    } as PptOperation
    const out = applyUpdateStyleToBlock(block, op)
    // 两段文本都必须完整保留
    expect(out).toContain('<a:t>标题</a:t>')
    expect(out).toContain('<a:t>副标题</a:t>')
    // 自闭合 rPr 正确加上字号且保持自闭合
    expect(out).toContain('<a:rPr lang="zh-CN" sz="3200"/>')
    // 成对 rPr 的原有内容保留（样式应用到块内所有 run）
    expect(out).toContain('<a:rPr sz="3200"><a:solidFill><a:srgbClr val="FF0000"/></a:solidFill></a:rPr>')
    expect((out.match(/<a:rPr\b/g) ?? []).length).toBe(2)
    expect((out.match(/<\/a:rPr>/g) ?? []).length).toBe(1)
    // 不得出现把两个 rPr 拼在一起的损坏形态
    expect(out).not.toMatch(/\/ sz=/)
  })
})
