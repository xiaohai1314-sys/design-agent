import { describe, expect, it } from 'vitest'
import { excelCellText } from '../src/runtime/tools/documentTool'

describe('excelCellText（xlsx 单元格解包）', () => {
  it('基础类型原样返回，不产生 [object Object]', () => {
    expect(excelCellText(null)).toBe('')
    expect(excelCellText(undefined)).toBe('')
    expect(excelCellText('墙')).toBe('墙')
    expect(excelCellText(12.5)).toBe('12.5')
    expect(excelCellText(true)).toBe('true')
  })

  it('公式单元格优先取缓存结果 result', () => {
    expect(excelCellText({ formula: 'SUM(A1:A9)', result: 42 })).toBe('42')
    expect(excelCellText({ formula: 'A1*B1', result: '1200' })).toBe('1200')
    expect(excelCellText({ sharedFormula: 'A1', result: 0 })).toBe('0')
    // 没算过时回显公式而不是 [object Object]
    expect(excelCellText({ formula: 'SUM(A1:A9)' })).toBe('=SUM(A1:A9)')
  })

  it('富文本与超链接解包', () => {
    expect(excelCellText({ richText: [{ text: '造价' }, { text: '指标' }] })).toBe('造价指标')
    expect(excelCellText({ hyperlink: 'https://example.com', text: '说明' })).toBe('说明 (https://example.com)')
    expect(excelCellText({ hyperlink: 'https://example.com', text: { richText: [{ text: '链' }] } })).toBe('链 (https://example.com)')
  })

  it('错误单元格与未知对象兜底不再吐 [object Object]', () => {
    expect(excelCellText({ error: '#N/A' })).toBe('#ERR(#N/A)')
    expect(excelCellText({ somethingElse: 1 })).not.toContain('[object Object]')
  })
})
