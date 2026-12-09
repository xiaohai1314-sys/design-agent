/**
 * OfficePreviewPanels sanitizeHtml 回归测试。
 * sanitizeHtml 是组件私有函数，且组件顶层依赖 pdfjs worker 等，无法直接导入；
 * 这里用 parse5 提供一个最小 DOMParser/document 替身，把组件里的真实函数体
 * （isSafeUrlAttr + sanitizeHtml）原样摘出来执行，保证测的是真实实现。
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseFragment, serialize } from 'parse5'
import { describe, expect, it } from 'vitest'

const componentSource = readFileSync(
  join(process.cwd(), 'src/renderer/src/components/OfficePreviewPanels.tsx'),
  'utf8'
)
const safeUrlSource = readFileSync(join(process.cwd(), 'src/shared/safeUrl.ts'), 'utf8')
const sanitizeStart = componentSource.indexOf('function sanitizeHtml')
const end = componentSource.indexOf('pdfjsLib.GlobalWorkerOptions')
if (sanitizeStart < 0 || end < 0 || end <= sanitizeStart) throw new Error('sanitizeHtml 源码截取失败')
const fnSource = componentSource.slice(sanitizeStart, end)

function extractBody(src: string, header: string): string {
  const i = src.indexOf(header)
  if (i < 0) throw new Error(`未找到 ${header}`)
  const open = src.indexOf('{', i)
  let depth = 0
  for (let j = open; j < src.length; j++) {
    if (src[j] === '{') depth++
    else if (src[j] === '}') {
      depth--
      if (depth === 0) return src.slice(open + 1, j)
    }
  }
  throw new Error(`${header} 花括号不匹配`)
}
const isSafeUrlAttrBody = stripTsTypes(
  extractBody(safeUrlSource, 'function isSafeUrlAttr')
).replace(/\r/g, '')
const sanitizeHtmlBody = stripTsTypes(extractBody(fnSource, 'function sanitizeHtml')).replace(/\r/g, '')

/** 剥掉参数与局部变量的 TS 类型注解（const x: Foo = / (a: string) => 等） */
function stripTsTypes(body: string): string {
  return body
    .replace(/(\b(?:const|let)\s+\w+)\s*:\s*[^=\n]+(?==)/g, '$1')
    .replace(/(\(\s*\w+(?:\s*\|\s*\w+)*)\s*\|\s*string[^)]*\)/g, (m) => m.replace(/\|[^)]*/, ''))
    .replace(/\(\s*(\w+)\s*:\s*\w+(?:\s*\|\s*\w+)*\s*\)/g, '($1)')
    .replace(/\b(\w+)\s*:\s*(?:string|number|boolean|FakeAttr|FakeElement)(?:\[\])?(?=\s*[,)=])/g, '$1')
    .replace(/:\s*(?:string|number|boolean)\s*\)/g, ')')
}

class FakeAttr {
  constructor(
    public name: string,
    public value: string
  ) {}
}
class FakeElement {
  attrs: FakeAttr[] = []
  childNodes: FakeElement[] = []
  parentNode: FakeElement | null = null
  content: FakeElement | null = null
  constructor(public nodeName: string) {}
  get attributes(): FakeAttr[] {
    return this.attrs
  }
  removeAttribute(name: string): void {
    this.attrs = this.attrs.filter((a) => a.name !== name)
  }
  remove(): void {
    if (this.parentNode) {
      const sib = this.parentNode.childNodes
      const i = sib.indexOf(this)
      if (i >= 0) sib.splice(i, 1)
    }
  }
}

/** parse5 树 → 最小 DOM 文档：querySelectorAll 按标签名匹配（含 template.content 遍历）
 *  scriptingEnabled: true 复现浏览器 DOMParser 对 noscript 的 RAWTEXT 解析（mXSS 的关键）。 */
function buildDoc(html: string): { body: FakeElement; querySelectorAll(sel: string): FakeElement[] } {
  const frag = parseFragment(html, { scriptingEnabled: true })
  const root = new FakeElement('#root')
  const convert = (node: any, parent: FakeElement): FakeElement | null => {
    if (node.nodeName === '#text' || node.nodeName === '#comment') return null
    const el = new FakeElement(node.nodeName)
    el.parentNode = parent
    for (const a of node.attrs ?? []) el.attrs.push(new FakeAttr(a.name, a.value))
    for (const c of node.childNodes ?? []) {
      if (c.nodeName === '#text' || c.nodeName === '#comment') {
        const textNode = new FakeElement(c.nodeName)
        textNode.parentNode = el
        ;(textNode as any).value = c.value
        el.childNodes.push(textNode)
      } else {
        const child = convert(c, el)
        if (child) el.childNodes.push(child)
      }
    }
    if (node.content) {
      const contentEl = new FakeElement('#template-content')
      contentEl.parentNode = el
      for (const c of node.content.childNodes ?? []) {
        const child = convert(c, contentEl)
        if (child) contentEl.childNodes.push(child)
      }
      el.content = contentEl
    }
    return el
  }
  for (const c of frag.childNodes ?? []) {
    const child = convert(c, root)
    if (child) root.childNodes.push(child)
  }
  const findBody = (el: FakeElement): FakeElement | null => {
    if (el.nodeName === 'body') return el
    for (const c of el.childNodes) {
      const r = findBody(c)
      if (r) return r
    }
    return null
  }
  // parseFragment 会把 <html><body>… 展平成片段：找不到 body 时整个片段就是 body 内容
  const body = findBody(root) ?? root
  const querySelectorAll = (sel: string): FakeElement[] => {
    const all = sel.split(',').map((s) => s.trim())
    const matchAll = all.includes('*')
    const names = all.filter((n) => n !== '*')
    const found: FakeElement[] = []
    const visit = (el: FakeElement): void => {
      for (const c of el.childNodes) {
        if (matchAll || names.includes(c.nodeName)) found.push(c)
        // scriptingEnabled 下 parse5 把 <noscript> 的内容存成 RAWTEXT 文本节点；
        // 浏览器 querySelectorAll 仍按源结构匹配其中的标签（如 <noscript><style>…），
        // 替身需为这些文本内标签生成可 remove 的假元素，才能测出 noscript 绕过。
        if (c.nodeName === '#text') {
          const text = String((c as any).value ?? '')
          for (const m of text.matchAll(/<\s*\/?\s*([\w:-]+)/gi)) {
            const name = m[1].toLowerCase()
            if (matchAll || names.includes(name)) {
              const el = new FakeElement(name)
              el.parentNode = c.parentNode
              found.push(el)
            }
          }
        }
        visit(c)
        if (c.content) visit(c.content)
      }
    }
    visit(root)
    return found
  }
  return { body, querySelectorAll }
}

class DOMParserShim {
  parseFromString(html: string, _type: string) {
    const doc = buildDoc(html)
    // innerHTML 必须是实时 getter：sanitizeHtml 先 remove 再读 body.innerHTML
    Object.defineProperty(doc.body, 'innerHTML', {
      get: () => serializeBody(doc.body)
    })
    return doc
  }
}

function serializeBody(el: FakeElement): string {
  return el.childNodes
    .map((c) => {
      if (c.nodeName === '#text') return (c as any).value ?? ''
      if (c.nodeName === '#comment') return ''
      const attrs = c.attrs.map((a) => ` ${a.name}="${a.value}"`).join('')
      return `<${c.nodeName}${attrs}>${serializeBody(c)}</${c.nodeName}>`
    })
    .join('')
}

// eslint-disable-next-line no-new-func
const sanitizeHtml = new Function(
  'DOMParser',
  'function isSafeUrlAttr(raw) { ' + isSafeUrlAttrBody + '\n}\nfunction sanitizeHtml(html) {\n' + sanitizeHtmlBody + '\n}\nreturn sanitizeHtml;'
)(DOMParserShim)

/** DOMParser(text/html) 的最小替身：parse5 语义，返回 body innerHTML
 *  scriptingEnabled: true 复现浏览器对 noscript 的 RAWTEXT 解析；序列化时关掉该选项，
 *  与 DOMParser 禁用脚本下的 innerHTML 一致（noscript 文本会转义输出）。 */
function htmlBody(html: string): string {
  const frag = parseFragment(html, { scriptingEnabled: true })
  return serialize(frag, { scriptingEnabled: false })
}

describe('sanitizeHtml（parse5 复现 DOMParser 语义）', () => {
  it('HTML 实体编码的 javascript: 被剥掉（DOMParser 解码后属性值含控制符）', () => {
    const out = sanitizeHtml(htmlBody('<a href="java&#x09;script:alert(1)">x</a>'))
    expect(out).not.toContain('javascript')
    expect(out).toContain('<a>x</a>')
  })

  it('vbscript: 与裸 data: 被剥掉，http/https/mailto/锚点/相对路径/data 图片放行', () => {
    const cases: Array<[string, RegExp | null]> = [
      ['<a href="vbscript:msgbox(1)">x</a>', null],
      ['<a href="data:text/html,hi">x</a>', null],
      ['<a href="data:image/svg+xml;base64,AAA">x</a>', null],
      ['<a href="https://example.com">x</a>', /href="https:\/\/example\.com"/],
      ['<a href="HTTP://EXAMPLE.COM">x</a>', /href="http:\/\/example\.com"/i],
      ['<a href="mailto:a@b.c">x</a>', /href="mailto:a@b\.c"/],
      ['<a href="#anchor">x</a>', /href="#anchor"/],
      ['<a href="page.html">x</a>', /href="page\.html"/],
      ['<a href="/root/path">x</a>', /href="\/root\/path"/],
      ['<img src="data:image/png;base64,iVBORw0KGgo=">', /src="data:image\/png;base64,iVBORw0KGgo="/]
    ]
    for (const [input, keep] of cases) {
      const out = sanitizeHtml(htmlBody(input))
      if (keep) {
        expect(out, input).toMatch(keep!)
      } else {
        expect(out, input).not.toMatch(/vbscript|text\/html|svg\+xml/)
        expect(out, input).not.toMatch(/(?:href|src)="[^"]*"/)
      }
    }
  })

  it('on* 事件属性一律剥掉', () => {
    const out = sanitizeHtml(htmlBody('<img src="x.png" onerror="alert(1)">'))
    expect(out).not.toContain('onerror')
  })

  it('template 里的 script 被剥掉', () => {
    const out = sanitizeHtml(htmlBody('<template><script>alert(1)</script></template>'))
    expect(out).not.toContain('script')
    expect(out).not.toContain('alert')
  })

  it('math（MathML foreign content）里的 script 被剥掉', () => {
    const out = sanitizeHtml(htmlBody('<math><script>alert(1)</script></math>'))
    expect(out).not.toContain('alert')
  })

  it('srcdoc 属性一律删除（用 div 验证，避免被 iframe 移除掩盖）', () => {
    const out = sanitizeHtml(htmlBody('<div srcdoc="&lt;script&gt;alert(1)&lt;/script&gt;">x</div>'))
    expect(out).not.toContain('srcdoc')
    expect(out).not.toContain('alert')
    expect(out).toContain('<div>x</div>')
  })

  it('noscript mXSS：危险 img 不透出（DOMParser 禁用脚本时的 RAWTEXT 解析）', () => {
    // DOMParser 把 <noscript> 当成普通元素，内部 title 的 "</noscript><img …>"
    // 在序列化后可被重新解析成真实 <img onerror>；noscript 必须在移除名单里。
    const out = sanitizeHtml(
      htmlBody('<noscript><p title="</noscript><img src=x onerror=alert(1)>">hi</p></noscript>')
    )
    expect(out).not.toContain('noscript')
    expect(out).not.toContain('onerror')
    expect(out).not.toContain('alert')
  })

  it('srcset 白名单：任一项不合规整属性删除', () => {
    const bad = sanitizeHtml(htmlBody('<img srcset="https://a.com/1.png 1x, javascript:alert(1) 2x">'))
    expect(bad).not.toContain('srcset')
    const ok = sanitizeHtml(htmlBody('<img srcset="https://a.com/1.png 1x, https://a.com/2.png 2x">'))
    expect(ok).toContain('srcset')
  })
})
