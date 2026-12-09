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
    expect(text).toContain('部位：限值')
    expect(text).toContain('层高：3.00m')
    expect(text).not.toContain('alert')
    expect(text).not.toContain('color:red')
    expect(text).not.toContain('<')
  })

  it('解码数字与命名实体', () => {
    expect(htmlToPlainText('<p>A&amp;B&#160;C&#x4E2D;</p>')).toBe('A&B C中')
  })

  it('空输入返回空串', () => {
    expect(htmlToPlainText('')).toBe('')
  })
})
