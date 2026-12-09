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

  it('从 docx 字节读取 document.xml', async () => {
    const zip = new JSZip()
    zip.file('word/document.xml', documentXml)
    const bytes = await zip.generateAsync({ type: 'nodebuffer' })
    expect(await docxToPlainText(bytes)).toContain('房间：卧室；净高：2.60m')
  })
})
