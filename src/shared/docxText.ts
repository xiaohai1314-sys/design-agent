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
  const parts: string[] = []
  for (const child of cell.children) {
    const tag = localTag(child.tag)
    if (tag === 'p') {
      const text = docxParagraphText(child)
      if (text) parts.push(text)
    } else if (tag === 'tbl') {
      // 嵌套表格同样按「表头：值」展开，避免单元格里的限值表整段丢失
      const text = docxTableToText(child).trim()
      if (text) parts.push(text)
    }
  }
  if (parts.length > 0) return parts.join(' ')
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

/** 横向合并跨列数（w:gridSpan），畸形值按 1 处理，上限防异常文档把列号撑爆 */
function gridSpanOf(cell: XmlNode): number {
  const span = findFirst(findFirst(cell, 'tcPr'), 'gridSpan')
  const value = Number.parseInt(span?.attrs['w:val'] ?? span?.attrs.val ?? '', 10)
  return Number.isFinite(value) ? Math.min(50, Math.max(1, value)) : 1
}

/** 行首跳过的网格列数（w:trPr/w:gridBefore） */
function gridBeforeOf(row: XmlNode): number {
  const before = findFirst(findFirst(row, 'trPr'), 'gridBefore')
  const value = Number.parseInt(before?.attrs['w:val'] ?? before?.attrs.val ?? '', 10)
  return Number.isFinite(value) ? Math.min(50, Math.max(0, value)) : 0
}

interface DocxCell {
  index: number
  span: number
  text: string
}

function docxTableToText(table: XmlNode): string {
  const rows: DocxCell[][] = []
  for (const row of findChildren(table, 'tr')) {
    const cells: DocxCell[] = []
    let cellIndex = gridBeforeOf(row)
    for (const cell of findChildren(row, 'tc')) {
      const span = gridSpanOf(cell)
      const index = cellIndex
      cellIndex += span
      if (isVMergeContinuation(cell)) continue
      cells.push({ index, span, text: docxCellText(cell) })
    }
    if (cells.length > 0) rows.push(cells)
  }
  if (rows.length === 0) return ''
  // 表头跨列时，被覆盖的每一列都以该表头命名，后续行才能对齐
  const headerByIndex = new Map<number, string>()
  for (const cell of rows[0]) {
    for (let offset = 0; offset < cell.span; offset++) headerByIndex.set(cell.index + offset, cell.text)
  }
  const lines = rows
    .slice(1)
    .map((cells) =>
      cells
        .flatMap((cell) => {
          if (!cell.text) return []
          // 数据格跨列：值对每个被覆盖列的表头各展开一次（同名表头去重）
          const headers = [
            ...new Set(
              Array.from({ length: cell.span }, (_unused, offset) => headerByIndex.get(cell.index + offset) ?? '').filter(
                Boolean
              )
            )
          ]
          return headers.length > 0 ? headers.map((header) => `${header}：${cell.text}`) : [cell.text]
        })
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
