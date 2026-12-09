import JSZip from 'jszip'
import { findAllDesc, findChildren, findFirst, localTag, parseXml, type XmlNode } from './xmlMini'

/**
 * .docx → 纯文本：段落保留原文，表格按「表头：值」展开。
 * 用于文档知识库（search_documents）的 docx 文本抽取；不依赖 Word / LibreOffice。
 */

function docxParagraphText(node: XmlNode): string {
  let text = ''
  const walk = (current: XmlNode): void => {
    for (const child of current.children) {
      const tag = localTag(child.tag)
      if (tag === 't') text += child.text
      else if (tag === 'tab') text += '\t'
      else if (tag === 'br' || tag === 'cr') text += '\n'
      else walk(child)
    }
  }
  walk(node)
  return text.trim()
}

function docxCellText(cell: XmlNode): string {
  const paragraphs = findChildren(cell, 'p').map(docxParagraphText).filter(Boolean)
  if (paragraphs.length > 0) return paragraphs.join(' ')
  return findAllDesc(cell, 'p')
    .map(docxParagraphText)
    .filter(Boolean)
    .join(' ')
}

function isVMergeContinuation(cell: XmlNode): boolean {
  const merge = findFirst(findFirst(cell, 'tcPr'), 'vMerge')
  if (!merge) return false
  const value = merge.attrs['w:val'] ?? merge.attrs.val ?? ''
  return value !== 'restart'
}

function docxTableToText(table: XmlNode): string {
  const rows: Array<Array<{ index: number; text: string }>> = []
  for (const row of findChildren(table, 'tr')) {
    const cells: Array<{ index: number; text: string }> = []
    let cellIndex = 0
    for (const cell of findChildren(row, 'tc')) {
      const index = cellIndex++
      if (isVMergeContinuation(cell)) continue
      cells.push({ index, text: docxCellText(cell) })
    }
    if (cells.length > 0) rows.push(cells)
  }
  if (rows.length === 0) return ''
  const headers = rows[0]
  const headerOf = (index: number): string => headers.find((cell) => cell.index === index)?.text ?? ''
  const lines = rows
    .slice(1)
    .map((cells) =>
      cells
        .map((cell) => {
          const header = headerOf(cell.index)
          return header ? `${header}：${cell.text}` : cell.text
        })
        .filter(Boolean)
        .join('；')
    )
    .filter(Boolean)
  return `\n\n${lines.join('\n\n')}\n\n`
}

/** 解析 word/document.xml，按文档顺序输出段落与表格文本 */
export function docxDocumentXmlToText(xml: string): string {
  const root = parseXml(xml)
  const body = findAllDesc(root, 'body')[0]
  if (!body) return ''
  const parts: string[] = []
  const walk = (node: XmlNode): void => {
    for (const child of node.children) {
      const tag = localTag(child.tag)
      if (tag === 'p') {
        const text = docxParagraphText(child)
        if (text) parts.push(text)
      } else if (tag === 'tbl') {
        const text = docxTableToText(child)
        if (text.trim()) parts.push(text)
      } else if (tag === 'sdt' || tag === 'sdtContent') {
        walk(child)
      }
    }
  }
  walk(body)
  return parts
    .join('\n\n')
    .replace(/[ \t\f\v]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

export async function docxToPlainText(bytes: Uint8Array): Promise<string> {
  const zip = await JSZip.loadAsync(bytes)
  const file = zip.file('word/document.xml')
  if (!file) return ''
  return docxDocumentXmlToText(await file.async('string'))
}
