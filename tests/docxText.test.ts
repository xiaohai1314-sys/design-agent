import { describe, expect, it } from 'vitest'
import JSZip from 'jszip'
import { docxDocumentXmlToText, docxToPlainText } from '../src/shared/docxText'

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'

const documentXml = `<w:document xmlns:w="${W}"><w:body>
<w:p><w:r><w:t>4.1.2 新建住宅建筑的层高和室内净高应符合下列规定：</w:t></w:r></w:p>
<w:tbl>
<w:tr><w:tc><w:p><w:r><w:t>房间</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>净高</w:t></w:r></w:p></w:tc></w:tr>
<w:tr><w:tc><w:p><w:r><w:t>卧室</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>2.60m</w:t></w:r></w:p></w:tc></w:tr>
<w:tr><w:tc><w:p><w:r><w:t>厨房</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>2.20m</w:t></w:r></w:p></w:tc></w:tr>
</w:tbl>
<w:p><w:r><w:t>4.1.4 厨房的使用面积不应小于3.5m²。</w:t></w:r></w:p>
</w:body></w:document>`

describe('docxText', () => {
  it('段落保留原文，表格按「表头：值」展开', () => {
    const text = docxDocumentXmlToText(documentXml)
    expect(text).toContain('4.1.2 新建住宅建筑的层高和室内净高应符合下列规定')
    expect(text).toContain('房间：卧室；净高：2.60m')
    expect(text).toContain('房间：厨房；净高：2.20m')
    expect(text).toContain('4.1.4 厨房的使用面积不应小于3.5m²')
  })

  it('纵向合并的续格不重复输出表头值', () => {
    const xml = `<w:document xmlns:w="${W}"><w:body><w:tbl>
<w:tr><w:tc><w:p><w:r><w:t>房间</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>净高</w:t></w:r></w:p></w:tc></w:tr>
<w:tr><w:tc><w:tcPr><w:vMerge w:val="restart"/></w:tcPr><w:p><w:r><w:t>卧室</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>2.60m</w:t></w:r></w:p></w:tc></w:tr>
<w:tr><w:tc><w:tcPr><w:vMerge/></w:tcPr><w:p><w:r><w:t>卧室</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>2.20m</w:t></w:r></w:p></w:tc></w:tr>
</w:tbl></w:body></w:document>`
    const text = docxDocumentXmlToText(xml)
    expect(text).toContain('房间：卧室；净高：2.60m')
    // 续格被跳过，第二行只剩净高列
    expect(text).toContain('净高：2.20m')
    expect(text.match(/房间：卧室/g)).toHaveLength(1)
  })

  it('横向合并（gridSpan）：表头跨列时后续列仍对齐，数据跨列按表头展开', () => {
    const xml = `<w:document xmlns:w="${W}"><w:body><w:tbl>
<w:tr><w:tc><w:p><w:r><w:t>房间</w:t></w:r></w:p></w:tc><w:tc><w:tcPr><w:gridSpan w:val="2"/></w:tcPr><w:p><w:r><w:t>限值</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>备注</w:t></w:r></w:p></w:tc></w:tr>
<w:tr><w:tc><w:p><w:r><w:t>卧室</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>面积≥5㎡</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>净高≥2.60m</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>强条</w:t></w:r></w:p></w:tc></w:tr>
<w:tr><w:tc><w:p><w:r><w:t>厨房</w:t></w:r></w:p></w:tc><w:tc><w:tcPr><w:gridSpan w:val="2"/></w:tcPr><w:p><w:r><w:t>面积与净高见条文</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>—</w:t></w:r></w:p></w:tc></w:tr>
</w:tbl></w:body></w:document>`
    const text = docxDocumentXmlToText(xml)
    // 表头「限值」覆盖两列，备注列不被挤错位；同名表头只出现一次
    expect(text).toContain('房间：卧室；限值：面积≥5㎡；限值：净高≥2.60m；备注：强条')
    expect(text).toContain('房间：厨房；限值：面积与净高见条文；备注：—')
    expect(text.match(/限值：面积与净高见条文/g)).toHaveLength(1)
  })

  it('gridBefore 跳列与嵌套表格文字不丢', () => {
    const xml = `<w:document xmlns:w="${W}"><w:body><w:tbl>
<w:tr><w:tc><w:p><w:r><w:t>项目</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>说明</w:t></w:r></w:p></w:tc></w:tr>
<w:tr><w:trPr><w:gridBefore w:val="1"/></w:trPr><w:tc><w:tbl><w:tr><w:tc><w:p><w:r><w:t>指标</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>值</w:t></w:r></w:p></w:tc></w:tr><w:tr><w:tc><w:p><w:r><w:t>层高</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>3.00m</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:tc></w:tr>
</w:tbl></w:body></w:document>`
    const text = docxDocumentXmlToText(xml)
    expect(text).toContain('说明：指标：层高；值：3.00m')
  })

  it('从 docx 字节读取 document.xml', async () => {
    const zip = new JSZip()
    zip.file('word/document.xml', documentXml)
    const bytes = await zip.generateAsync({ type: 'nodebuffer' })
    expect(await docxToPlainText(bytes)).toContain('房间：卧室；净高：2.60m')
  })
})
