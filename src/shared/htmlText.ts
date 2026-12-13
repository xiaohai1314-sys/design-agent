/**
 * HTML → 纯文本：保留段落与表格行，供规范检索 / 文档知识库共用。
 * 不追求完整 HTML 解析，只处理规范网页最常见的块级结构与表格，
 * 避免整页标签糊成一行导致条文切块失效。
 */

function decodeEntities(text: string): string {
  const named: Record<string, string> = {
    nbsp: ' ',
    amp: '&',
    lt: '<',
    gt: '>',
    quot: '"',
    apos: "'"
  }
  return text.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (match, entity: string) => {
    if (entity[0] === '#') {
      const hex = entity[1]?.toLowerCase() === 'x'
      const code = hex ? Number.parseInt(entity.slice(2), 16) : Number.parseInt(entity.slice(1), 10)
      return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : match
    }
    return named[entity.toLowerCase()] ?? match
  })
}

function stripInline(html: string): string {
  return decodeEntities(html.replace(/<[^>]+>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim()
}

function spanOf(attrs: string, name: 'colspan' | 'rowspan'): number {
  const match = new RegExp(`\\b${name}\\s*=\\s*["']?(\\d+)`, 'i').exec(attrs)
  const value = match ? Number.parseInt(match[1], 10) : 1
  return Number.isFinite(value) ? Math.min(50, Math.max(1, value)) : 1
}

/**
 * 表格按「表头：值」展开：首行 th 作表头，后续每行转成「表头：值；…」。
 * colspan / rowspan 先展开成规则网格再对齐表头，与 docx 的 gridSpan 同口径，
 * 避免合并单元格把后续列挤错位、限值挂到错误表头下。
 */
function htmlTableToText(inner: string): string {
  const grid: string[][] = []
  const headerRows: boolean[] = []
  // rowspan 续格：列号 → 还剩几行、文本
  const carried = new Map<number, { left: number; text: string }>()
  for (const rowMatch of inner.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)) {
    const cells: Array<{ th: boolean; text: string; colspan: number; rowspan: number }> = []
    for (const cellMatch of rowMatch[1].matchAll(/<(t[dh])\b([^>]*)>([\s\S]*?)<\/\1>/gi)) {
      cells.push({
        th: cellMatch[1].toLowerCase() === 'th',
        text: stripInline(cellMatch[3]),
        colspan: spanOf(cellMatch[2], 'colspan'),
        rowspan: spanOf(cellMatch[2], 'rowspan')
      })
    }
    if (cells.length === 0 && carried.size === 0) continue
    const carriedFromBefore = new Set(carried.keys())
    const row: string[] = []
    let col = 0
    const placeCarried = (): void => {
      while (carried.has(col)) {
        row[col] = carried.get(col)!.text
        col++
      }
    }
    for (const cell of cells) {
      placeCarried()
      for (let offset = 0; offset < cell.colspan; offset++) {
        row[col + offset] = cell.text
        if (cell.rowspan > 1) carried.set(col + offset, { left: cell.rowspan - 1, text: cell.text })
      }
      col += cell.colspan
    }
    placeCarried()
    // 只扣减上一行带过来的续格；本行新登记的 left 已是剩余行数
    for (const carriedCol of carriedFromBefore) {
      const entry = carried.get(carriedCol)
      if (!entry) continue
      entry.left--
      if (entry.left <= 0) carried.delete(carriedCol)
    }
    grid.push(row)
    headerRows.push(cells.length > 0 && cells.every((cell) => cell.th))
  }
  if (grid.length === 0) return inner
  const headers = headerRows[0] ? grid.shift()! : []
  if (headers.length > 0) headerRows.shift()
  const lines = grid.map((row) => {
    const pairs = row
      .map((cell, index) => (cell ? (headers[index] ? `${headers[index]}：${cell}` : cell) : ''))
      .filter(Boolean)
    // 合并格展开后同名表头+同值会重复，检索文本里保留一份即可
    return [...new Set(pairs)].join('；')
  })
  return `\n\n${lines.filter(Boolean).join('\n\n')}\n\n`
}

export function htmlToPlainText(raw: string): string {
  if (!raw) return ''
  let text = raw
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript|svg|head)[^>]*>[\s\S]*?<\/\1>/gi, ' ')

  // 表格优先按表头展开；畸形表格仍走下面的通用单元格分隔
  text = text.replace(/<table\b[^>]*>([\s\S]*?)<\/table>/gi, (_match, inner: string) => htmlTableToText(inner))

  // 表格：同一行的单元格用「：」连接，行末分段；与 docx 的「表头：值」口径一致
  text = text.replace(/<\/t[dh]\s*>/gi, '：')
  text = text.replace(/<\/tr\s*>/gi, '\n\n')

  // 块级元素结束 → 段落分隔
  text = text.replace(
    /<\/(p|div|section|article|li|ul|ol|table|thead|tbody|h[1-6]|blockquote|pre|dl|dt|dd)\s*>/gi,
    '\n\n'
  )
  text = text.replace(/<br\s*\/?>/gi, '\n')

  // 剩余标签一律去掉
  text = text.replace(/<[^>]+>/g, ' ')
  text = decodeEntities(text)

  text = text.replace(/[ 　]/g, ' ')
  text = text.replace(/[ \t]*：\s*/g, '：')
  text = text.replace(/[ \t\f\v]+/g, ' ')
  text = text.replace(/ *\n */g, '\n')
  text = text.replace(/：\n/g, '\n')
  text = text.replace(/\n{3,}/g, '\n\n')
  return text.trim()
}
