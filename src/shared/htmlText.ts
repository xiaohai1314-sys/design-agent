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

export function htmlToPlainText(raw: string): string {
  if (!raw) return ''
  let text = raw
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript|svg|head)[^>]*>[\s\S]*?<\/\1>/gi, ' ')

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
