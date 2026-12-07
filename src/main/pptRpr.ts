/**
 * PPT rPr（CT_TextCharacterProperties）子元素排序：ECMA-376 规定了子元素顺序
 * （ln → 填充 → 效果 → 高亮 → 下划线 → 字体 → 超链接 → rtl → extLst），
 * PowerPoint 遇到顺序违例会报文件损坏要求修复。纯函数，供 pptPatcher 与单测使用。
 */

const RPR_CHILD_ORDER = [
  'ln',
  'noFill', 'solidFill', 'gradFill', 'blipFill', 'pattFill', 'grpFill',
  'effectLst', 'effectDag',
  'highlight',
  'uLnTx', 'uLn', 'uFillTx', 'uFill',
  'latin', 'ea', 'cs', 'sym',
  'hlinkClick', 'hlinkMouseOver',
  'rtl',
  'extLst'
]

function escapeXmlAttr(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

/** 把 rPr 的 body 切成顶层子元素片段（按任意标签的配对深度，正确跳过嵌套） */
function splitTopLevelRPrChildren(body: string): string[] {
  const frags: string[] = []
  const re = /<\/?[^>]+>/g
  let depth = 0
  let start = -1
  let m: RegExpExecArray | null
  while ((m = re.exec(body))) {
    const tag = m[0]
    if (tag.startsWith('</')) {
      depth -= 1
      if (depth === 0 && start >= 0) {
        frags.push(body.slice(start, re.lastIndex))
        start = -1
      }
    } else if (tag.endsWith('/>')) {
      if (depth === 0) frags.push(tag)
    } else {
      if (depth === 0) start = m.index
      depth += 1
    }
  }
  return frags
}

function rprChildName(frag: string): string {
  const m = /^<a:([A-Za-z]+)/.exec(frag)
  return m?.[1] ?? ''
}

/**
 * 改 rPr 的填充/字体：先删互斥的旧元素（填充六选一、latin/ea/cs/sym 一组），
 * 再按 CT_TextCharacterProperties 顺序重排，嵌套结构（a:ln 内的 solidFill）不受影响。
 */
export function patchRPrChildren(
  body: string,
  opts: { fillHex?: string; fontFace?: string }
): string {
  let frags = splitTopLevelRPrChildren(body)
  if (opts.fillHex) {
    frags = frags.filter((f) => !/^<a:(noFill|solidFill|gradFill|blipFill|pattFill|grpFill)\b/.test(f))
    frags.push(`<a:solidFill><a:srgbClr val="${opts.fillHex}"/></a:solidFill>`)
  }
  if (opts.fontFace) {
    const face = escapeXmlAttr(opts.fontFace)
    frags = frags.filter((f) => !/^<a:(latin|ea|cs|sym)\b/.test(f))
    frags.push(`<a:latin typeface="${face}"/>`, `<a:ea typeface="${face}"/>`)
  }
  const rank = (frag: string): number => {
    const idx = RPR_CHILD_ORDER.indexOf(rprChildName(frag))
    return idx === -1 ? RPR_CHILD_ORDER.length : idx
  }
  // 稳定排序（V8 的 sort 是稳定排序）：未知元素保持相对顺序排在最后
  frags = frags
    .map((frag, i) => ({ frag, i }))
    .sort((a, b) => rank(a.frag) - rank(b.frag) || a.i - b.i)
    .map((x) => x.frag)
  return frags.join('')
}
