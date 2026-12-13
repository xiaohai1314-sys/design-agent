import { describe, expect, it } from 'vitest'
import { htmlToPlainText } from '../src/shared/htmlText'

describe('htmlToPlainText', () => {
  it('去掉脚本样式，保留段落与表格行', () => {
    const html = `<html><head><style>.x{color:red}</style></head><body>
      <h2>5.2.1</h2><p>住宅层高不应小于&nbsp;3.00m。</p>
      <table><tr><th>部位</th><th>限值</th></tr><tr><td>层高</td><td>3.00m</td></tr></table>
      <script>alert(1)</script></body></html>`
    const text = htmlToPlainText(html)
    expect(text).toContain('5.2.1')
    expect(text).toContain('住宅层高不应小于 3.00m')
    expect(text).toContain('部位：层高；限值：3.00m')
    expect(text).not.toContain('alert')
    expect(text).not.toContain('color:red')
    expect(text).not.toContain('<')
  })

  it('colspan / rowspan 展开后再对齐表头，不挤错位', () => {
    const html = `<table>
      <tr><th>房间</th><th colspan="2">限值</th><th>备注</th></tr>
      <tr><td rowspan="2">卧室</td><td>面积≥5㎡</td><td>净高≥2.60m</td><td>强条</td></tr>
      <tr><td colspan="2">兼起居室≥9㎡</td><td>—</td></tr>
    </table>`
    const text = htmlToPlainText(html)
    expect(text).toContain('房间：卧室；限值：面积≥5㎡；限值：净高≥2.60m；备注：强条')
    // rowspan 续格补回房间列，colspan 值在同名表头下只保留一份，备注列不错位
    expect(text).toContain('房间：卧室；限值：兼起居室≥9㎡；备注：—')
  })

  it('解码数字与命名实体', () => {
    expect(htmlToPlainText('<p>A&amp;B&#160;C&#x4E2D;</p>')).toBe('A&B C中')
  })

  it('空输入返回空串', () => {
    expect(htmlToPlainText('')).toBe('')
  })
})
