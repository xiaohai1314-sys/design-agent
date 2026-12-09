import JSZip from 'jszip'
import { describe, expect, it } from 'vitest'
import { parsePptxDeck } from '../src/shared/pptParser'

/**
 * SmartArt：PowerPoint 会把渲染结果缓存在 drawing1.xml。
 * 直接按缓存形状还原位置/填充/文字，比跑版式引擎可靠；缺 drawing 时退回节点文字。
 */

const drawingXml = (): string => `<dsp:drawing xmlns:dsp="dsp" xmlns:a="a">
  <dsp:spTree>
    <dsp:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="4000000" cy="2000000"/>
      <a:chOff x="0" y="0"/><a:chExt cx="4000000" cy="2000000"/></a:xfrm></dsp:grpSpPr>
    <dsp:sp>
      <dsp:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="2000000" cy="1000000"/></a:xfrm>
        <a:solidFill><a:srgbClr val="4472C4"/></a:solidFill></dsp:spPr>
      <dsp:txBody><a:p><a:r><a:rPr sz="1400"/><a:t>识别需求</a:t></a:r></a:p></dsp:txBody>
    </dsp:sp>
    <dsp:cxnSp>
      <dsp:spPr><a:xfrm><a:off x="2000000" y="500000"/><a:ext cx="1000000" cy="0"/></a:xfrm>
        <a:ln><a:solidFill><a:srgbClr val="999999"/></a:solidFill></a:ln></dsp:spPr>
    </dsp:cxnSp>
    <dsp:grpSp>
      <dsp:grpSpPr><a:xfrm><a:off x="2000000" y="0"/><a:ext cx="2000000" cy="2000000"/>
        <a:chOff x="0" y="0"/><a:chExt cx="1000000" cy="1000000"/></a:xfrm></dsp:grpSpPr>
      <dsp:sp>
        <dsp:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="1000000" cy="1000000"/></a:xfrm>
          <a:solidFill><a:srgbClr val="ED7D31"/></a:solidFill></dsp:spPr>
        <dsp:txBody><a:p><a:r><a:t>组内节点</a:t></a:r></a:p></dsp:txBody>
      </dsp:sp>
    </dsp:grpSp>
  </dsp:spTree>
</dsp:drawing>`

const buildDeck = async (withDrawing: boolean): Promise<Uint8Array> => {
  const zip = new JSZip()
  zip.file(
    'ppt/slides/slide1.xml',
    `<p:sld xmlns:p="p" xmlns:a="a" xmlns:r="r" xmlns:dgm="d"><p:cSld><p:spTree>
      <p:graphicFrame>
        <p:nvGraphicFramePr><p:cNvPr id="3" name="流程图"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>
        <p:xfrm><a:off x="0" y="0"/><a:ext cx="3000000" cy="2000000"/></p:xfrm>
        <a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/diagram">
          <dgm:relIds r:dm="rId6" r:lo="rId7" r:qs="rId8" r:cs="rId9"/>
        </a:graphicData></a:graphic>
      </p:graphicFrame>
    </p:spTree></p:cSld></p:sld>`
  )
  zip.file(
    'ppt/slides/_rels/slide1.xml.rels',
    `<Relationships xmlns="r">
      <Relationship Id="rId6" Type="http://x/diagramData" Target="../diagrams/data1.xml"/>
      ${withDrawing ? '<Relationship Id="rIdDraw" Type="http://x/diagramDrawing" Target="../diagrams/drawing1.xml"/>' : ''}
    </Relationships>`
  )
  zip.file(
    'ppt/diagrams/data1.xml',
    `<dgm:dataModel xmlns:dgm="d" xmlns:dsp="dsp" xmlns:a="a">
      <dsp:dataModelExt relId="rIdDraw"/>
      <dgm:ptLst><dgm:pt><dgm:t><a:p><a:r><a:t>识别需求</a:t></a:r></a:p></dgm:t></dgm:pt></dgm:ptLst>
    </dgm:dataModel>`
  )
  if (withDrawing) zip.file('ppt/diagrams/drawing1.xml', drawingXml())
  return zip.generateAsync({ type: 'uint8array' })
}

describe('parsePptxDeck SmartArt drawing 还原', () => {
  it('按 drawing1.xml 还原形状位置、填充、字号与连接线', async () => {
    const deck = await parsePptxDeck(await buildDeck(true), true)
    const el = deck.slides[0].elements.find((e) => e.kind === 'diagram')!
    expect(el.diagramShapes).toHaveLength(3)
    const [first, line, grouped] = el.diagramShapes!
    expect(first).toMatchObject({
      xPct: 0,
      yPct: 0,
      wPct: 50,
      hPct: 50,
      text: '识别需求',
      fillHex: '#4472C4',
      fontSizePt: 14,
      kind: 'shape'
    })
    expect(line.kind).toBe('line')
    expect(line.strokeHex).toBe('#999999')
    // 组变换：off 2M + 子尺寸 1M 在 2 倍缩放下铺满右半幅
    expect(grouped).toMatchObject({ xPct: 50, yPct: 0, wPct: 50, hPct: 100, text: '组内节点' })
  })

  it('缺 drawing 时退回节点文字列表', async () => {
    const deck = await parsePptxDeck(await buildDeck(false), true)
    const el = deck.slides[0].elements.find((e) => e.kind === 'diagram')!
    expect(el.diagramShapes).toBeUndefined()
    expect(el.diagramItems).toEqual(['识别需求'])
  })
})
