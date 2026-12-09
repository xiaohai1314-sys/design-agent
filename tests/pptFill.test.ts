import JSZip from 'jszip'
import { describe, expect, it } from 'vitest'
import { parseGradientFill, parsePptxDeck } from '../src/shared/pptParser'
import { parseXml } from '../src/shared/xmlMini'
import { pptGradientCss } from '../src/renderer/src/components/pptFillStyle'

const theme = { accent1: '#4472C4' }

const container = (inner: string) =>
  parseXml(`<p:spPr xmlns:p="p" xmlns:a="a">${inner}</p:spPr>`).children[0]

describe('parseGradientFill', () => {
  it('线性渐变：位置换算成百分比、角度换算成度并排序', () => {
    const g = parseGradientFill(
      container(
        `<a:gradFill><a:gsLst>
           <a:gs pos="100000"><a:srgbClr val="0000FF"/></a:gs>
           <a:gs pos="0"><a:srgbClr val="FF0000"/></a:gs>
         </a:gsLst><a:lin ang="5400000" scaled="1"/></a:gradFill>`
      ),
      theme
    )
    expect(g).toEqual({
      angleDeg: 90,
      radial: false,
      stops: [
        { posPct: 0, colorHex: '#FF0000' },
        { posPct: 100, colorHex: '#0000FF' }
      ]
    })
  })

  it('径向渐变（path）与主题色', () => {
    const g = parseGradientFill(
      container(
        `<a:gradFill><a:gsLst>
           <a:gs pos="0"><a:schemeClr val="accent1"/></a:gs>
           <a:gs pos="100000"><a:srgbClr val="FFFFFF"/></a:gs>
         </a:gsLst><a:path path="circle"/></a:gradFill>`
      ),
      theme
    )
    expect(g?.radial).toBe(true)
    expect(g?.stops[0].colorHex).toBe('#4472C4')
  })

  it('只有线条渐变时不当作形状填充（gradFill 嵌在 a:ln 里）', () => {
    const g = parseGradientFill(
      container(
        `<a:ln><a:gradFill><a:gsLst>
           <a:gs pos="0"><a:srgbClr val="FF0000"/></a:gs>
           <a:gs pos="100000"><a:srgbClr val="00FF00"/></a:gs>
         </a:gsLst></a:gradFill></a:ln>`
      ),
      theme
    )
    expect(g).toBeUndefined()
  })

  it('少于两个色标不构成渐变', () => {
    expect(
      parseGradientFill(
        container(
          `<a:gradFill><a:gsLst><a:gs pos="0"><a:srgbClr val="FF0000"/></a:gs></a:gsLst></a:gradFill>`
        ),
        theme
      )
    ).toBeUndefined()
  })
})

describe('pptGradientCss', () => {
  it('OOXML 角度 +90 得到 CSS 角度；径向用 radial-gradient', () => {
    expect(
      pptGradientCss({
        angleDeg: 90,
        radial: false,
        stops: [
          { posPct: 0, colorHex: '#FF0000' },
          { posPct: 100, colorHex: '#0000FF' }
        ]
      })
    ).toBe('linear-gradient(180deg, #FF0000 0%, #0000FF 100%)')
    expect(
      pptGradientCss({ angleDeg: 0, radial: true, stops: [{ posPct: 0, colorHex: '#000' }, { posPct: 100, colorHex: '#fff' }] })
    ).toContain('radial-gradient')
  })
})

describe('parsePptxDeck 填充端到端', () => {
  const buildDeck = async (): Promise<Uint8Array> => {
    const zip = new JSZip()
    zip.file(
      'ppt/slides/slide1.xml',
      `<p:sld xmlns:p="p" xmlns:a="a" xmlns:r="r"><p:cSld>
         <p:bg><p:bgPr><a:blipFill><a:blip r:embed="rId9"/></a:blipFill></p:bgPr></p:bg>
         <p:spTree>
           <p:sp><p:nvSpPr><p:cNvPr id="2" name="渐变条"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
             <p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="1000000" cy="500000"/></a:xfrm>
               <a:gradFill><a:gsLst>
                 <a:gs pos="0"><a:srgbClr val="FF0000"/></a:gs>
                 <a:gs pos="100000"><a:srgbClr val="0000FF"/></a:gs>
               </a:gsLst><a:lin ang="0"/></a:gradFill>
             </p:spPr></p:sp>
         </p:spTree>
       </p:cSld></p:sld>`
    )
    zip.file(
      'ppt/slides/_rels/slide1.xml.rels',
      `<Relationships xmlns="r"><Relationship Id="rId9" Type="http://x/image" Target="../media/bg.png"/></Relationships>`
    )
    zip.file('ppt/media/bg.png', Buffer.from([0x89, 0x50, 0x4e, 0x47]))
    return zip.generateAsync({ type: 'uint8array' })
  }

  it('背景图片填充与形状渐变都进入模型', async () => {
    const deck = await parsePptxDeck(await buildDeck(), true)
    const slide = deck.slides[0]
    expect(slide.backgroundImageDataUrl?.startsWith('data:image/png;base64,')).toBe(true)
    const shape = slide.elements.find((e) => e.name === '渐变条')!
    expect(shape.fillGradient?.stops).toHaveLength(2)
    expect(shape.fillGradient?.angleDeg).toBe(0)
  })

  it('includeImages=false 时不读背景图字节（纯文本预览省内存）', async () => {
    const deck = await parsePptxDeck(await buildDeck(), false)
    expect(deck.slides[0].backgroundImageDataUrl).toBeUndefined()
    expect(deck.slides[0].elements.find((e) => e.name === '渐变条')?.fillGradient).toBeDefined()
  })
})
