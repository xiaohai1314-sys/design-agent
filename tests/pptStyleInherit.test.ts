import { describe, expect, it } from 'vitest'
import { parseXml } from '../src/shared/xmlMini'
import {
  parseParagraphs,
  readPlaceholderTextStyle,
  type PlaceholderTextStyle
} from '../src/shared/pptParser'

/**
 * 占位符文字样式继承：slide 里的占位符往往只写文字，字号/颜色声明在 layout 或 master。
 * 不继承的话预览字号会全变成默认值，和 PowerPoint 里看到的完全不是一回事。
 */

const theme = { accent1: '4472C4', tx1: '000000' }

// parseXml 会包一层 __root__，这里取真正的 txBody 节点
const wrap = (inner: string) =>
  parseXml(`<p:txBody xmlns:p="p" xmlns:a="a">${inner}</p:txBody>`).children[0]

describe('readPlaceholderTextStyle', () => {
  it('从 lstStyle 的 defRPr 读字号与加粗（母版标题的常见写法）', () => {
    const node = parseXml(
      `<p:sp xmlns:p="p" xmlns:a="a"><p:txBody><a:lstStyle><a:lvl1pPr>
         <a:defRPr sz="4400" b="1"><a:solidFill><a:srgbClr val="FF0000"/></a:solidFill></a:defRPr>
       </a:lvl1pPr></a:lstStyle></p:txBody></p:sp>`
    )
    expect(readPlaceholderTextStyle(node, theme)).toEqual({
      sizePt: 44,
      // srgbClr 带 # 前缀，schemeClr 用主题色原值
      colorHex: '#FF0000',
      bold: true
    })
  })

  it('defRPr 优先于 rPr', () => {
    const node = parseXml(
      `<p:sp xmlns:p="p" xmlns:a="a">
        <p:txBody><a:p><a:rPr sz="1200"/></a:p></p:txBody>
        <p:txBody><a:lstStyle><a:defRPr sz="2800"/></a:lstStyle></p:txBody>
      </p:sp>`
    )
    expect(readPlaceholderTextStyle(node, theme)?.sizePt).toBe(28)
  })

  it('主题色也能解析', () => {
    const node = parseXml(
      `<p:sp xmlns:p="p" xmlns:a="a"><p:txBody><a:defRPr sz="1800">
         <a:solidFill><a:schemeClr val="accent1"/></a:solidFill>
       </a:defRPr></p:txBody></p:sp>`
    )
    expect(readPlaceholderTextStyle(node, theme)?.colorHex).toBe('4472C4')
  })

  it('没有任何样式声明时返回 null（不瞎给默认值）', () => {
    const node = parseXml(`<p:sp xmlns:p="p" xmlns:a="a"><p:txBody><a:p/></p:txBody></p:sp>`)
    expect(readPlaceholderTextStyle(node, theme)).toBeNull()
  })
})

describe('parseParagraphs 样式回退', () => {
  const inherited: PlaceholderTextStyle = { sizePt: 44, colorHex: '#FF0000', bold: true }

  it('run 没写字号/颜色时用继承值', () => {
    const paras = parseParagraphs(wrap('<a:p><a:r><a:t>标题文字</a:t></a:r></a:p>'), theme, inherited)
    expect(paras[0].runs[0]).toMatchObject({ text: '标题文字', fontSizePt: 44, colorHex: '#FF0000', bold: true })
  })

  it('run 显式写了字号时以显式为准', () => {
    const paras = parseParagraphs(
      wrap('<a:p><a:r><a:rPr sz="2000"/><a:t>正文</a:t></a:r></a:p>'),
      theme,
      inherited
    )
    expect(paras[0].runs[0].fontSizePt).toBe(20)
    // 颜色没写，仍回退
    expect(paras[0].runs[0].colorHex).toBe('#FF0000')
  })

  it('显式 b="0" 不被继承的加粗覆盖', () => {
    const paras = parseParagraphs(
      wrap('<a:p><a:r><a:rPr b="0"/><a:t>不加粗</a:t></a:r></a:p>'),
      theme,
      inherited
    )
    expect(paras[0].runs[0].bold).toBe(false)
  })

  it('没有继承样式时保持原行为（不填字号、不加粗）', () => {
    const paras = parseParagraphs(wrap('<a:p><a:r><a:t>裸文本</a:t></a:r></a:p>'), theme)
    expect(paras[0].runs[0].fontSizePt).toBeUndefined()
    expect(paras[0].runs[0].bold).toBe(false)
  })

  it('多段多 run 各自回退，不串味', () => {
    const paras = parseParagraphs(
      wrap(
        '<a:p><a:r><a:t>甲</a:t></a:r></a:p>' +
          '<a:p><a:r><a:rPr sz="1000"/><a:t>乙</a:t></a:r></a:p>'
      ),
      theme,
      inherited
    )
    expect(paras[0].runs[0].fontSizePt).toBe(44)
    expect(paras[1].runs[0].fontSizePt).toBe(10)
  })
})

describe('真实 pptx：占位符继承端到端', () => {
  // 用仓库自带样本，锁住「<p:ph> 在 nvSpPr→nvPr→ph 两层下」这个坑：
  // findFirst 只看直接子节点，曾经导致位置与样式继承在真实文件上全部失效
  it('标题/正文继承母版字号，位置来自版式', async () => {
    const { readFileSync } = await import('node:fs')
    const { parsePptxDeck } = await import('../src/shared/pptParser')
    const deck = await parsePptxDeck(new Uint8Array(readFileSync('scripts/fixtures/ppt/sample.pptx')))
    const slide = deck.slides[0]
    const title = slide.elements.find((e) => e.name.startsWith('Title'))!
    const body = slide.elements.find((e) => e.kind === 'text' && !e.name.startsWith('Title'))!

    // 字号来自母版 txStyles（titleStyle 4400 / bodyStyle 3200）
    expect(title.paragraphs?.[0]?.runs?.[0]?.fontSizePt).toBe(44)
    expect(body.paragraphs?.[0]?.runs?.[0]?.fontSizePt).toBe(32)
    // 颜色来自母版 defRPr 的 schemeClr tx1
    expect(title.paragraphs?.[0]?.runs?.[0]?.colorHex).toBeTruthy()

    // 位置/尺寸来自版式占位符（不是默认整页）
    expect(title.xPct).toBeGreaterThan(0)
    expect(title.wPct).toBeLessThan(100)
    expect(body.hPct).toBeGreaterThan(10)
  })
})
