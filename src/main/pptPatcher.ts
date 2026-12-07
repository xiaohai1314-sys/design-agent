import { existsSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { posix } from 'node:path'
import JSZip from 'jszip'
import type { PptOperation } from '@shared/protocol'
import { patchRPrChildren } from './pptRpr'

const DEFAULT_W = 12192000
const DEFAULT_H = 6858000
const ALIGN_MAP: Record<string, string> = {
  left: 'l',
  center: 'ctr',
  right: 'r',
  justify: 'just'
}

function escapeXml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

/**
 * 往第一个「成对」<a:p> 里补一个文本 run：跳过自闭合 <a:p/>（插进去会拼出
 * 非法 XML），并插在 <a:pPr> 之后（pPr 必须是 a:p 的第一个子元素）。
 */
function injectNoteRunIntoFirstParagraph(xml: string, note: string): string {
  const escaped = escapeXml(note)
  return xml.replace(
    /(<a:p\b(?![^>]*\/>)[^>]*>)((?:<a:pPr\b[^>]*(?:\/>|>[\s\S]*?<\/a:pPr>))?)/,
    (_m, open: string, pPr: string) => `${open}${pPr}<a:r><a:t>${escaped}</a:t></a:r>`
  )
}

/** 颜色值只接受 6 位十六进制，避免非法值被直接拼进 XML 破坏文件 */
function safeHex(value?: string): string | undefined {
  const v = (value ?? '').trim().replace(/^#/, '')
  return /^[0-9a-fA-F]{6}$/.test(v) ? v.toUpperCase() : undefined
}

function slideNumberFromId(slideId: string): number {
  const m = /(\d+)/.exec(slideId)
  return m ? parseInt(m[1], 10) : 1
}

function shapeIdFromElementId(elementId?: string): string | null {
  if (!elementId) return null
  const m = /-el-(\d+)$/.exec(elementId)
  if (m) return m[1]
  const n = /^(\d+)$/.exec(elementId.trim())
  return n ? n[1] : null
}

function buildRunPr(style?: {
  colorHex?: string
  fontSizePt?: number
  bold?: boolean
  fontFace?: string
}): string {
  const attrs = ['lang="zh-CN"']
  if (style?.fontSizePt) attrs.push(`sz="${Math.round(style.fontSizePt * 100)}"`)
  if (style?.bold !== undefined) attrs.push(`b="${style.bold ? '1' : '0'}"`)
  const hex = safeHex(style?.colorHex)
  const fill = hex ? `<a:solidFill><a:srgbClr val="${hex}"/></a:solidFill>` : ''
  const face = style?.fontFace ? escapeXml(style.fontFace) : ''
  const latin = face ? `<a:latin typeface="${face}"/><a:ea typeface="${face}"/>` : ''
  return `<a:rPr ${attrs.join(' ')}>${fill}${latin}</a:rPr>`
}

function buildTxBodyParagraphsXml(
  text: string,
  style?: {
    colorHex?: string
    fontSizePt?: number
    bold?: boolean
    align?: string
    fontFace?: string
  }
): string {
  const algn = style?.align ? ALIGN_MAP[style.align] : undefined
  const pPr = algn ? `<a:pPr algn="${algn}"/>` : ''
  const rPr = buildRunPr(style)
  return text
    .split(/\r?\n/)
    .map((line) => `<a:p>${pPr}<a:r>${rPr}<a:t>${escapeXml(line)}</a:t></a:r></a:p>`)
    .join('')
}

/** 匹配任意包含指定 shape id 的形状块（sp / pic / graphicFrame） */
function findShapeBlock(
  xml: string,
  shapeId: string
): { block: string; start: number; end: number } | null {
  const re = /<p:(sp|pic|graphicFrame)\b[\s\S]*?<\/p:\1>/g
  let match: RegExpExecArray | null
  while ((match = re.exec(xml)) !== null) {
    if (new RegExp(`<p:cNvPr\\b[^>]*\\bid="${shapeId}"`).test(match[0])) {
      return { block: match[0], start: match.index, end: match.index + match[0].length }
    }
  }
  return null
}

function patchXfrm(block: string, op: PptOperation, slideW: number, slideH: number): string {
  const x = Math.round(((op.xPct ?? 0) / 100) * slideW)
  const y = Math.round(((op.yPct ?? 0) / 100) * slideH)
  const cx = Math.max(1, Math.round(((op.wPct ?? 10) / 100) * slideW))
  const cy = Math.max(1, Math.round(((op.hPct ?? 10) / 100) * slideH))
  const offExt = `<a:off x="${x}" y="${y}"/><a:ext cx="${cx}" cy="${cy}"/>`

  const xfrmRe = /<(a|p):xfrm\b[^>]*>[\s\S]*?<\/\1:xfrm>/
  if (xfrmRe.test(block)) {
    return block.replace(xfrmRe, (xfrm) => {
      const open = /^<(a|p):xfrm\b[^>]*>/.exec(xfrm)?.[0] ?? '<a:xfrm>'
      return `${open}${offExt}</${open.includes('<p:') ? 'p' : 'a'}:xfrm>`
    })
  }
  const selfClosing = /<p:spPr\b([^>]*)\/>/
  if (selfClosing.test(block)) {
    return block.replace(selfClosing, `<p:spPr$1><a:xfrm>${offExt}</a:xfrm></p:spPr>`)
  }
  // 没有 xfrm 时插到 spPr 开头
  return block.replace(/(<p:spPr\b[^>]*>)/, `$1<a:xfrm>${offExt}</a:xfrm>`)
}

function patchAlignInBlock(block: string, align: string): string {
  const algn = ALIGN_MAP[align]
  if (!algn) return block
  // 成对 <a:p> 用负向前瞻排除自闭合：`<a:p\b[^>]*>` 会把 <a:p/> 当开标签，
  // 导致 pPr 被插到段落外面拼出非法 XML
  let next = block.replace(
    /(<a:p\b(?![^>]*\/>)[^>]*>)([\s\S]*?)(<\/a:p>)/g,
    (_m, open, inner, close) => {
      if (/<a:pPr\b[^>]*\balgn="[^"]*"/.test(inner)) {
        return `${open}${inner.replace(/<a:pPr\b([^>]*?)\balgn="[^"]*"/, `<a:pPr$1algn="${algn}"`)}${close}`
      }
      if (/<a:pPr\b[^>]*\/>/.test(inner)) {
        return `${open}${inner.replace(/<a:pPr\b([^>]*)\/>/, `<a:pPr$1 algn="${algn}"/>`)}${close}`
      }
      if (/<a:pPr\b[^>]*>/.test(inner)) {
        return `${open}${inner.replace(/<a:pPr\b([^>]*)>/, `<a:pPr$1 algn="${algn}">`)}${close}`
      }
      return `${open}<a:pPr algn="${algn}"/>${inner}${close}`
    }
  )
  next = next.replace(/<a:p\b([^>]*)\/>/g, (_m, attrs: string) => `<a:p${attrs}><a:pPr algn="${algn}"/></a:p>`)
  return next
}

function patchShapeInSlideXml(
  slideXml: string,
  shapeId: string,
  op: PptOperation,
  slideW: number,
  slideH: number
): { xml: string; patched: boolean } {
  const found = findShapeBlock(slideXml, shapeId)
  if (!found) return { xml: slideXml, patched: false }

  let block = found.block
  if (op.op === 'update_text' && typeof op.text === 'string') {
    if (!/<p:txBody>[\s\S]*?<\/p:txBody>/.test(block)) {
      // 无文本体的形状（图片/纯形状）：什么都没改却返回 patched:true 会让
      // appliedCount 虚高、误导模型以为改成功，必须如实返回 false
      return { xml: slideXml, patched: false }
    }
    const lines = op.text.split(/\r?\n/)
    // 自闭合 <a:p/> 先展开成成对标签：否则段落计数漏掉它导致行数误判退回全量重建
    const expandedBlock = block.replace(/<a:p\b([^>]*)\/>/g, (_m, attrs: string) => `<a:p${attrs}></a:p>`)
    const paragraphs = expandedBlock.match(/<a:p\b(?![^>]*\/>)[^>]*>[\s\S]*?<\/a:p>/g) ?? []
    if (paragraphs.length === lines.length && paragraphs.length > 0) {
      // 行数一致时只替换 <a:t> 内容，保留原有字号、颜色、字体与段落属性
      let lineIndex = 0
      block = expandedBlock.replace(/<a:p\b(?![^>]*\/>)[^>]*>[\s\S]*?<\/a:p>/g, (p) => {
        const line = lines[lineIndex++]
        let first = true
        let out = p.replace(
          /<a:t\b([^>]*)\/>|<a:t\b([^>]*)>([\s\S]*?)<\/a:t>/g,
          (t, selfAttrs: string | undefined, openAttrs: string | undefined) => {
            const attrs = ((openAttrs ?? selfAttrs ?? '') as string).trimEnd()
            if (first) {
              first = false
                                return `<a:t${attrs}>${escapeXml(line)}</a:t>`
            }
            if (selfAttrs !== undefined) return `<a:t${attrs}/>`
            return `<a:t${attrs}></a:t>`
          }
        )
        // 空段落没有 <a:t>（如 <a:p><a:endParaRPr/></a:p>）且本行非空：补一个 run。
        // 插入位置：可选 <a:pPr> 之后（pPr 必须是段落第一个子元素），否则插在
        // 开标签后；run 必须在 endParaRPr 之前。
        if (!/<a:t\b/.test(p) && line !== '') {
          const run = `<a:r><a:t>${escapeXml(line)}</a:t></a:r>`
          out = out.replace(
            /^(<a:p\b(?![^>]*\/>)[^>]*>)((?:<a:pPr\b[^>]*(?:\/>|>[\s\S]*?<\/a:pPr>))?)/,
            (_m, open: string, pPr: string) => `${open}${pPr}${run}`
          )
        }
        return out
      })
    } else {
      block = block.replace(/<p:txBody>[\s\S]*?<\/p:txBody>/, (txBody) => {
        const bodyPrMatch = /<a:bodyPr\b[^>]*?(?:\/>|>[\s\S]*?<\/a:bodyPr>)/.exec(txBody)
        const lstStyleMatch = /<a:lstStyle\b[^>]*?(?:\/>|>[\s\S]*?<\/a:lstStyle>)/.exec(txBody)
        const bodyPr = bodyPrMatch?.[0] ?? '<a:bodyPr/>'
        const lstStyle = lstStyleMatch?.[0] ?? '<a:lstStyle/>'
        const paras = buildTxBodyParagraphsXml(op.text!, {
          colorHex: op.colorHex,
          fontSizePt: op.fontSizePt,
          bold: op.bold,
          align: op.align,
          fontFace: op.fontFace
        })
        return `<p:txBody>${bodyPr}${lstStyle}${paras}</p:txBody>`
      })
    }
  } else if (op.op === 'update_style') {
    block = applyUpdateStyleToBlock(block, op)
  } else if (op.op === 'update_geometry') {
    block = patchXfrm(block, op, slideW, slideH)
  }

  const xml = slideXml.slice(0, found.start) + block + slideXml.slice(found.end)
  return { xml, patched: true }
}

/** update_style 的整块改写（导出以便单测自闭合 rPr 回归） */
export function applyUpdateStyleToBlock(block: string, op: PptOperation): string {
  // 自闭合分支必须放在前面：`<a:rPr .../>` 的 `[^>]*` 会把结尾 `/` 吞进 `>`，
  // 成对分支再吃穿到后面某个非自闭合 rPr 的 `</a:rPr>`，拼出损坏 XML
  let next = block.replace(
    /<a:rPr\b([^>]*)\/>|<a:rPr\b([^>]*)>([\s\S]*?)<\/a:rPr>/g,
    (_m, selfAttrs, openAttrs, inner) => {
      let attrs = ((openAttrs ?? selfAttrs ?? '') as string).trimEnd()
      let body = (inner ?? '') as string
      if (op.fontSizePt) {
        const szVal = Math.round(op.fontSizePt * 100)
        attrs = /\bsz="\d+"/.test(attrs)
          ? attrs.replace(/\bsz="\d+"/, `sz="${szVal}"`)
          : `${attrs} sz="${szVal}"`
      }
      if (op.bold !== undefined) {
        const bVal = op.bold ? '1' : '0'
        attrs = /\bb="(?:[01]|true|false)"/.test(attrs)
          ? attrs.replace(/\bb="(?:[01]|true|false)"/, `b="${bVal}"`)
          : `${attrs} b="${bVal}"`
      }
      const hex = safeHex(op.colorHex)
      if (hex) body = patchRPrChildren(body, { fillHex: hex })
      if (op.fontFace) body = patchRPrChildren(body, { fontFace: op.fontFace })
      return body.trim() ? `<a:rPr${attrs}>${body}</a:rPr>` : `<a:rPr${attrs}/>`
    }
  )
  // 刚补写进空段落的 run 可能整段没有 rPr：必须逐 <a:r> 检查补写，不能整块判一次
  next = next.replace(/(<a:r\b(?![^>]*\/>)[^>]*>)([\s\S]*?)<\/a:r>/g, (_m, open: string, inner: string) => {
    if (/<a:rPr\b/.test(inner)) return open + inner + '</a:r>'
    const rPr = buildRunPr(op)
    return `${open}${rPr}${inner}</a:r>`
  })
  if (op.align) next = patchAlignInBlock(next, op.align)
  return next
}

function deleteElementFromSlideXml(slideXml: string, shapeId: string): { xml: string; patched: boolean } {
  const found = findShapeBlock(slideXml, shapeId)
  if (!found) return { xml: slideXml, patched: false }
  return { xml: slideXml.slice(0, found.start) + slideXml.slice(found.end), patched: true }
}

function reorderElementInSlideXml(
  slideXml: string,
  shapeId: string,
  direction: 'front' | 'back'
): { xml: string; patched: boolean } {
  const found = findShapeBlock(slideXml, shapeId)
  if (!found) return { xml: slideXml, patched: false }
  const without = slideXml.slice(0, found.start) + slideXml.slice(found.end)
  if (direction === 'front') {
    const idx = without.lastIndexOf('</p:spTree>')
    if (idx < 0) return { xml: slideXml, patched: false }
    return { xml: `${without.slice(0, idx)}${found.block}${without.slice(idx)}`, patched: true }
  }
  // 置底：插到 spTree 的 nvGrpSpPr / grpSpPr 之后
  const open = /<p:spTree\b[^>]*>/.exec(without)
  if (!open) return { xml: slideXml, patched: false }
  const afterOpen = open.index + open[0].length
  const head = without.slice(afterOpen)
  const skip = /^\s*<p:nvGrpSpPr\b[\s\S]*?<\/p:nvGrpSpPr>\s*<p:grpSpPr\b[\s\S]*?<\/p:grpSpPr>/.exec(head)
  const insertAt = afterOpen + (skip ? skip[0].length : 0)
  return {
    xml: `${without.slice(0, insertAt)}${found.block}${without.slice(insertAt)}`,
    patched: true
  }
}

function setBackgroundInSlideXml(slideXml: string, colorHex: string): { xml: string; patched: boolean } {
  const hex = safeHex(colorHex)
  if (!hex) return { xml: slideXml, patched: false }
  const bg = `<p:bg><p:bgPr><a:solidFill><a:srgbClr val="${hex}"/></a:solidFill><a:effectLst/></p:bgPr></p:bg>`
  if (/<p:bg>[\s\S]*?<\/p:bg>/.test(slideXml)) {
    return { xml: slideXml.replace(/<p:bg>[\s\S]*?<\/p:bg>/, bg), patched: true }
  }
  const cSld = /<p:cSld\b[^>]*>/.exec(slideXml)
  if (!cSld) return { xml: slideXml, patched: false }
  const at = cSld.index + cSld[0].length
  return { xml: `${slideXml.slice(0, at)}${bg}${slideXml.slice(at)}`, patched: true }
}

function nextShapeId(slideXml: string): number {
  let max = 1
  const re = /<p:cNvPr\b[^>]*\bid="(\d+)"/g
  let m: RegExpExecArray | null
  while ((m = re.exec(slideXml)) !== null) max = Math.max(max, Number(m[1]))
  return max + 1
}

function insertBeforeSpTreeEnd(slideXml: string, xml: string): { xml: string; patched: boolean } {
  const idx = slideXml.lastIndexOf('</p:spTree>')
  if (idx < 0) return { xml: slideXml, patched: false }
  return { xml: `${slideXml.slice(0, idx)}${xml}${slideXml.slice(idx)}`, patched: true }
}

function buildTextBoxSp(op: PptOperation, id: number, slideW: number, slideH: number): string {
  const x = Math.round(((op.xPct ?? 30) / 100) * slideW)
  const y = Math.round(((op.yPct ?? 30) / 100) * slideH)
  const cx = Math.max(1, Math.round(((op.wPct ?? 40) / 100) * slideW))
  const cy = Math.max(1, Math.round(((op.hPct ?? 15) / 100) * slideH))
  const paras = buildTxBodyParagraphsXml(op.text || '双击编辑文字', {
    colorHex: op.colorHex ?? '18181B',
    fontSizePt: op.fontSizePt ?? 18,
    bold: op.bold,
    align: op.align
  })
  return (
    `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="文本框 ${id}"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>` +
    `<p:spPr><a:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm>` +
    `<a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/></p:spPr>` +
    `<p:txBody><a:bodyPr wrap="square"><a:normAutofit/></a:bodyPr><a:lstStyle/>${paras}</p:txBody></p:sp>`
  )
}

interface ImagePayload {
  ext: string
  mime: string
  base64: string
}

function parseDataUrl(dataUrl?: string): ImagePayload | null {
  const m = /^data:image\/(png|jpeg|jpg|webp|gif);base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl ?? '')
  if (!m) return null
  const ext = m[1] === 'jpg' ? 'jpeg' : m[1]
  return { ext, mime: `image/${ext}`, base64: m[2] }
}

function maxNumericSuffix(names: string[], re: RegExp): number {
  let max = 0
  for (const name of names) {
    const m = re.exec(name)
    if (m) max = Math.max(max, Number(m[1]))
  }
  return max
}

function buildImagePic(op: PptOperation, id: number, rId: string, slideW: number, slideH: number): string {
  const x = Math.round(((op.xPct ?? 30) / 100) * slideW)
  const y = Math.round(((op.yPct ?? 30) / 100) * slideH)
  const cx = Math.max(1, Math.round(((op.wPct ?? 30) / 100) * slideW))
  const cy = Math.max(1, Math.round(((op.hPct ?? 30) / 100) * slideH))
  return (
    `<p:pic><p:nvPicPr><p:cNvPr id="${id}" name="图片 ${id}"/><p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr><p:nvPr/></p:nvPicPr>` +
    `<p:blipFill><a:blip r:embed="${rId}"/><a:stretch><a:fillRect/></a:stretch></p:blipFill>` +
    `<p:spPr><a:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm>` +
    `<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:pic>`
  )
}

async function insertImage(
  zip: JSZip,
  slideXmlPath: string,
  slideXml: string,
  op: PptOperation,
  slideW: number,
  slideH: number
): Promise<{ xml: string; patched: boolean; error?: string }> {
  const img = parseDataUrl(op.dataUrl)
  if (!img) return { xml: slideXml, patched: false, error: '图片数据格式不支持' }

  const mediaNames = Object.keys(zip.files)
    .filter((name) => /^ppt\/media\//.test(name))
    .map((name) => name.split('/').pop() ?? '')
  const mediaNo = maxNumericSuffix(mediaNames, /image(\d+)\./) + 1
  const mediaPath = `ppt/media/image${mediaNo}.${img.ext}`
  zip.file(mediaPath, img.base64, { base64: true })

  const baseName = slideXmlPath.split('/').pop() ?? ''
  const relPath = `ppt/slides/_rels/${baseName}.rels`
  let relXml = (await zip.file(relPath)?.async('string')) ?? ''
  if (!relXml) {
    relXml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"></Relationships>'
  }
  // 某些工具写出自闭合 <Relationships .../>：直接 replace('</Relationships>')
  // 不会命中，图片关系加不进去 → PowerPoint 打开丢图。先展开成成对标签
  const selfClosingRels = /(<Relationships\b[^>]*)\/>/
  if (selfClosingRels.test(relXml)) {
    relXml = relXml.replace(selfClosingRels, '$1></Relationships>')
  }
  const relIds = [...relXml.matchAll(/Id="rId(\d+)"/g)].map((m) => Number(m[1]))
  const rId = `rId${(relIds.length > 0 ? Math.max(...relIds) : 0) + 1}`
  relXml = relXml.replace(
    '</Relationships>',
    `<Relationship Id="${rId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/image${mediaNo}.${img.ext}"/></Relationships>`
  )
  zip.file(relPath, relXml)

  const ctPath = '[Content_Types].xml'
  const ctFile = zip.file(ctPath)
  if (ctFile) {
    let ct = await ctFile.async('string')
    const extRe = new RegExp(`<Default\\b[^>]*Extension="${img.ext}"`, 'i')
    if (!extRe.test(ct)) {
      ct = ct.replace('</Types>', `<Default Extension="${img.ext}" ContentType="${img.mime}"/></Types>`)
      zip.file(ctPath, ct)
    }
  }

  const pic = buildImagePic(op, nextShapeId(slideXml), rId, slideW, slideH)
  return { ...insertBeforeSpTreeEnd(slideXml, pic), error: undefined }
}

/**
 * add_note：写演讲者备注。备注存放在独立 notesSlideN.xml；
 * 已有备注时改其正文文本，没有则从 notesMaster 建最小 notesSlide 并挂 rels + Content_Types。
 */
async function addNoteToSlide(
  zip: JSZip,
  slideXmlPath: string,
  _slideXml: string,
  note: string
): Promise<{ xml: string; patched: boolean }> {
  if (!note.trim()) return { xml: _slideXml, patched: false }
  const baseName = slideXmlPath.split('/').pop() ?? ''
  const relsPath = `ppt/slides/_rels/${baseName}.rels`

  let relXml = (await zip.file(relsPath)?.async('string')) ?? ''
  if (!relXml) {
    relXml =
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"></Relationships>'
  }
  // 与 insertImage 同口径：自闭合 <Relationships/> 要先展开，否则后面
  // relXml.replace('</Relationships>', ...) 不命中，关系加不进去
  const selfClosingRels = /(<Relationships\b[^>]*)\/>/
  if (selfClosingRels.test(relXml)) {
    relXml = relXml.replace(selfClosingRels, '$1></Relationships>')
  }

  // 找已有 notesSlide：按关系元素匹配，不依赖 Type/Target 的属性顺序
  const notesRel = (relXml.match(/<Relationship\b[^>]*(?:\/>|>[\s\S]*?<\/Relationship>)/g) ?? []).find(
    (el) => /Type="[^"]*\/notesSlide"/.test(el)
  )
  const existingTarget = notesRel ? /Target="([^"]+)"/.exec(notesRel)?.[1] : undefined
  if (existingTarget) {
    const notesPath = existingTarget.replace(/^(\.\.\/)+/, 'ppt/').replace(/^\/+/, '')
    const notesFile = zip.file(notesPath)
    if (!notesFile) {
      // rels 已指向 notesSlide 但文件不在 zip：立即放弃，不能穿透下去再挂一个
      // 新 notesSlide 关系——那样 slide 的 rels 里会有两条 notesSlide 关系
      return { xml: _slideXml, patched: false }
    }
    const notesXml = await notesFile.async('string')
    // 只替换「幻灯片图像占位符」之后的正文占位符里的第一个 <a:t>，其余清空
    const bodyPhRe = /(<p:sp>(?:[\s\S](?!<p:sp>))*?type="body"[\s\S]*?<\/p:sp>)/
    if (bodyPhRe.test(notesXml)) {
      let wrote = false
      const nextNotes = notesXml.replace(bodyPhRe, (sp) => {

        let first = true
        // 带属性的 <a:t xml:space="preserve"> 与自闭合 <a:t/> 都要匹配
        const out = sp.replace(
          /<a:t\b([^>]*)\/>|<a:t\b([^>]*)>([\s\S]*?)<\/a:t>/g,
          (_t, selfAttrs: string | undefined, openAttrs: string | undefined) => {
            if (first) {
              first = false
              wrote = true
              // 自闭合 <a:t/> 也要展开成成对标签再写内容
              return `<a:t>${escapeXml(note)}</a:t>`
            }
            return selfAttrs !== undefined ? `<a:t${selfAttrs}/>` : `<a:t${openAttrs ?? ''}></a:t>`
          }
        )
        if (wrote) return out
        // 占位符里没有任何 <a:t>：往第一个 <a:p> 里补一个 run，不能静默空操作
        const injected = injectNoteRunIntoFirstParagraph(out, note)
        wrote = injected !== out
        return injected
      })
      if (!wrote) return { xml: _slideXml, patched: false }
      zip.file(notesPath, nextNotes)
      return { xml: _slideXml, patched: true }
    }
    // notesFile 存在但 body 占位符未命中：如实返回未写入，不能穿透下去
    // 重复新建一个 notesSlide（会让 slide rels 出现两条 notesSlide 关系）
    return { xml: _slideXml, patched: false }
  }

  // 没有备注页：需要 notesMaster；没有 master 时放弃（补建 master 超出 patch 职责）
  const notesMaster = Object.keys(zip.files).find(
    (n) => /^ppt\/notesMasters\/notesMaster\d+\.xml$/.test(n)
  )
  if (!notesMaster) return { xml: _slideXml, patched: false }

  // 新建 notesSlide：从 master 复制占位结构并写入备注文本
  const masterXml = await zip.file(notesMaster)!.async('string')
  const bodyPh = /<p:sp>(?:(?!<p:sp>)[\s\S])*?type="body"[\s\S]*?<\/p:sp>/.exec(masterXml)?.[0]
  // master 里找不到正文占位符时放弃：写一个没有备注文本的空备注页只会误导
  if (!bodyPh) return { xml: _slideXml, patched: false }
  const notePh = (() => {
    const cleared = bodyPh.replace(/<a:t\b[^>]*\/>|<a:t\b[^>]*>[\s\S]*?<\/a:t>/g, '<a:t></a:t>')
    if (cleared.includes('<a:t></a:t>')) {
      // 全部清空后只在第一个位置写入备注文本（回调避免 note 里的 $& 被当成替换模式）
      return cleared.replace('<a:t></a:t>', () => `<a:t>${escapeXml(note)}</a:t>`)
    }
    // master 占位符没有文本 run：往第一个 <a:p> 里补一个
    return injectNoteRunIntoFirstParagraph(cleared, note)
  })()
  const nextShapeNum = maxNumericSuffix(
    Object.keys(zip.files).filter((n) => /^ppt\/notesSlides\//.test(n)),
    /notesSlide(\d+)\.xml/
  ) + 1
  const notesPath = `ppt/notesSlides/notesSlide${nextShapeNum}.xml`
  const notesXml =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<p:notes xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" ' +
    'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" ' +
    'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">' +
    '<p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>' +
    '<p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>' +
    notePh +
    '</p:spTree></p:cSld></p:notes>'
  zip.file(notesPath, notesXml)

  // ECMA-376 要求 notesSlide 有 rels（指向 notesMaster 与 slide），
  // 缺 rels 的 notesSlide 打开时 PowerPoint 会弹修复框
  const notesRelsPath = `ppt/notesSlides/_rels/notesSlide${nextShapeNum}.xml.rels`
  const masterBase = notesMaster.split('/').pop() ?? 'notesMaster1.xml'
  zip.file(
    notesRelsPath,
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesMaster" ' +
      `Target="../notesMasters/${masterBase}"/>` +
      '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" ' +
      `Target="../slides/${baseName}"/>` +
      '</Relationships>'
  )

  // 挂 slide rels
  const relIds = [...relXml.matchAll(/Id="rId(\d+)"/g)].map((m) => Number(m[1]))
  const rId = `rId${(relIds.length > 0 ? Math.max(...relIds) : 0) + 1}`
  relXml = relXml.replace(
    '</Relationships>',
    `<Relationship Id="${rId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide" Target="../notesSlides/notesSlide${nextShapeNum}.xml"/></Relationships>`
  )
  zip.file(relsPath, relXml)

  // Content_Types Override
  const ctFile = zip.file('[Content_Types].xml')
  if (ctFile) {
    let ct = await ctFile.async('string')
    if (!ct.includes(`/ppt/notesSlides/notesSlide${nextShapeNum}.xml`)) {
      ct = ct.replace(
        '</Types>',
        `<Override PartName="/ppt/notesSlides/notesSlide${nextShapeNum}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.notesSlide+xml"/></Types>`
      )
      zip.file('[Content_Types].xml', ct)
    }
  }
  return { xml: _slideXml, patched: true }
}

/** 按真实 XML 路径删页：从 rels 反查 rId，再从 presentation.xml 移除 sldId */
async function deleteSlide(zip: JSZip, slideXmlPath: string): Promise<boolean> {
  const presFile = zip.file('ppt/presentation.xml')
  const relsFile = zip.file('ppt/_rels/presentation.xml.rels')
  if (!presFile || !relsFile) return false
  let rels = await relsFile.async('string')
  let pres = await presFile.async('string')

  const baseName = slideXmlPath.split('/').pop() ?? ''
  if (!baseName) return false
  const relElements = rels.match(/<Relationship\b[^>]*(?:\/>|>[\s\S]*?<\/Relationship>)/g) ?? []
  const relElement = relElements.find((el) => {
    const type = /Type="([^"]+)"/.exec(el)?.[1] ?? ''
    const target = /Target="([^"]+)"/.exec(el)?.[1] ?? ''
    return type.endsWith('/slide') && target.split('/').pop() === baseName
  })
  if (!relElement) return false
  const idMatch = /Id="([^"]+)"/.exec(relElement)
  if (!idMatch) return false
  rels = rels.replace(relElement, '')
  pres = pres.replace(
    new RegExp(`<p:sldId\\b[^>]*r:id="${idMatch[1]}"[^>]*(?:/>|>[\\s\\S]*?</p:sldId>)`),
    ''
  )

  const slideRelsPath = `ppt/slides/_rels/${baseName}.rels`
  const slideRelsFile = zip.file(slideRelsPath)
  if (slideRelsFile) {
    const slideRels = await slideRelsFile.async('string')
    const notesTarget = (slideRels.match(/<Relationship\b[^>]*(?:\/>|>[\s\S]*?<\/Relationship>)/g) ?? [])
      .map((el) => ({
        type: /Type="([^"]+)"/.exec(el)?.[1] ?? '',
        target: /Target="([^"]+)"/.exec(el)?.[1] ?? ''
      }))
      .find((r) => r.type.endsWith('/notesSlide'))?.target
    if (notesTarget) {
      const notesPath = notesTarget.replace(/^(\.\.\/)+/, 'ppt/').replace(/^\/+/, '')
      zip.remove(notesPath)
      const notesBase = notesPath.split('/').pop() ?? ''
      if (notesBase) zip.remove(`ppt/notesSlides/_rels/${notesBase}.rels`)
      const ctFile = zip.file('[Content_Types].xml')
      if (ctFile) {
        const ct = await ctFile.async('string')
        const nextCt = ct.replace(
          new RegExp(
            `<Override\\b[^>]*PartName="/${notesPath.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"[^>]*(?:/>|>[\\s\\S]*?</Override>)`,
            'i'
          ),
          ''
        )
        if (nextCt !== ct) zip.file('[Content_Types].xml', nextCt)
      }
    }
  }

  zip.file('ppt/presentation.xml', pres)
  zip.file('ppt/_rels/presentation.xml.rels', rels)
  zip.remove(slideXmlPath)
  zip.remove(slideRelsPath)
  // 同步移除 [Content_Types].xml 里该幻灯片的 Override，否则 PowerPoint 会报文件损坏
  const ctFile = zip.file('[Content_Types].xml')
  if (ctFile) {
    const ct = await ctFile.async('string')
    const nextCt = ct.replace(
      new RegExp(
        `<Override\\b[^>]*PartName="/${slideXmlPath.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"[^>]*(?:/>|>[\\s\\S]*?</Override>)`,
        'i'
      ),
      ''
    )
    if (nextCt !== ct) zip.file('[Content_Types].xml', nextCt)
  }
  return true
}

async function readSlideSize(zip: JSZip): Promise<{ w: number; h: number }> {
  const pres = zip.file('ppt/presentation.xml')
  if (!pres) return { w: DEFAULT_W, h: DEFAULT_H }
  const xml = await pres.async('string')
  const m = /<p:sldSz\b[^>]*cx="(\d+)"[^>]*cy="(\d+)"/.exec(xml)
  if (!m) return { w: DEFAULT_W, h: DEFAULT_H }
  return { w: Number(m[1]) || DEFAULT_W, h: Number(m[2]) || DEFAULT_H }
}

/**
 * slideId（slide-N，N 是播放顺序号）→ 真实 XML 路径映射。
 * 必须经 presentation.xml 的 sldId 顺序 + rels 映射解析——删页/调序后播放顺序
 * 与文件名编号错位，按 `ppt/slides/slideN.xml` 直拼会改错页或静默落空。
 * 与 pptParser.ts 的 slidePaths 解析同一口径。
 */
async function resolveSlideXmlPaths(zip: JSZip): Promise<string[]> {
  const pres = zip.file('ppt/presentation.xml')
  const relsFile = zip.file('ppt/_rels/presentation.xml.rels')
  if (pres && relsFile) {
    const presXml = await pres.async('string')
    const relsXml = await relsFile.async('string')
    const orderedRelIds: string[] = []
    const sldIdRe = /<p:sldId\b[^>]*r:id="([^"]+)"/g
    let m: RegExpExecArray | null
    while ((m = sldIdRe.exec(presXml)) !== null) orderedRelIds.push(m[1])
    const idToTarget = new Map<string, string>()
    const relRe = /<Relationship\b([^>]*)\/?>/g
    let r: RegExpExecArray | null
    while ((r = relRe.exec(relsXml)) !== null) {
      const id = /Id="([^"]+)"/.exec(r[1])?.[1]
      const target = /Target="([^"]+)"/.exec(r[1])?.[1]
      if (id && target) {
        // ./slides/x.xml 之类的相对写法要规范化，否则拼出 ppt/./slides/x.xml
        const cleaned = target.replace(/^\/+/, '').replace(/^ppt\//, '')
        idToTarget.set(id, posix.normalize(`ppt/${cleaned}`))
      }
    }
    const paths = orderedRelIds
      .map((rid) => idToTarget.get(rid))
      .filter((p): p is string => Boolean(p))
    if (paths.length > 0) return paths
  }
  // 回退：按文件编号排序（与旧口径一致）
  return Object.keys(zip.files)
    .filter((name) => /^ppt\/slides\/slide\d+\.xml$/i.test(name))
    .sort(
      (a, b) =>
        (parseInt(/slide(\d+)\.xml/i.exec(a)?.[1] ?? '0', 10) || 0) -
        (parseInt(/slide(\d+)\.xml/i.exec(b)?.[1] ?? '0', 10) || 0)
    )
}

/** 把一组编辑操作写回 .pptx（原子：先在内存生成完整 zip，再一次写盘） */
export async function applyPptOperationsToFile(
  pptPath: string,
  operations: PptOperation[]
): Promise<{ ok: boolean; appliedCount: number; error?: string }> {
  try {
    if (!existsSync(pptPath)) {
      return { ok: false, appliedCount: 0, error: `PPT 文件不存在：${pptPath}` }
    }
    const raw = readFileSync(pptPath)
    const zip = await JSZip.loadAsync(raw)
    const { w: slideW, h: slideH } = await readSlideSize(zip)
    let appliedCount = 0
    const slideXmlPaths = await resolveSlideXmlPaths(zip)

    for (const op of operations) {
      const slideIdx = slideNumberFromId(op.slideId) - 1
      if (op.op === 'delete_slide') {
        // 按播放顺序找到该页的真实 XML 路径再删（含 rels 与 Content_Types）
        const targetPath = slideXmlPaths[slideIdx]
        if (targetPath) {
          if (await deleteSlide(zip, targetPath)) appliedCount++
        }
        continue
      }
      const slideXmlPath = slideXmlPaths[slideIdx]
      const file = slideXmlPath ? zip.file(slideXmlPath) : null
      if (!file || !slideXmlPath) continue
      const xml = await file.async('string')
      let nextXml = xml
      let patched = false

      if (op.op === 'insert_text') {
        const sp = buildTextBoxSp(op, nextShapeId(xml), slideW, slideH)
        ;({ xml: nextXml, patched } = insertBeforeSpTreeEnd(xml, sp))
      } else if (op.op === 'insert_image') {
        const res = await insertImage(zip, slideXmlPath, xml, op, slideW, slideH)
        nextXml = res.xml
        patched = res.patched
        if (res.error) return { ok: false, appliedCount, error: res.error }
      } else if (op.op === 'reorder') {
        ;({ xml: nextXml, patched } = reorderElementInSlideXml(
          xml,
          shapeIdFromElementId(op.elementId) ?? '',
          op.direction === 'back' ? 'back' : 'front'
        ))
      } else if (op.op === 'delete_element') {
        ;({ xml: nextXml, patched } = deleteElementFromSlideXml(
          xml,
          shapeIdFromElementId(op.elementId) ?? ''
        ))
      } else if (op.op === 'set_background') {
        ;({ xml: nextXml, patched } = setBackgroundInSlideXml(xml, op.colorHex ?? ''))
      } else if (op.op === 'add_note') {
        // ppt_workbench 的 schema 里备注文本在 note 字段；兼容 text 兜底
        ;({ xml: nextXml, patched } = await addNoteToSlide(zip, slideXmlPath, xml, op.note ?? op.text ?? ''))
      } else {
        const shapeId = shapeIdFromElementId(op.elementId)
        if (!shapeId) continue
        ;({ xml: nextXml, patched } = patchShapeInSlideXml(xml, shapeId, op, slideW, slideH))
      }

      if (patched) {
        zip.file(slideXmlPath, nextXml)
        appliedCount++
      }
    }

    const outBuf = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' })
    // 原子写：先写同目录临时文件再 rename，避免中途崩溃把原 PPT 写坏
    const tmp = `${pptPath}.tmp-${process.pid}-${Date.now()}`
    try {
      writeFileSync(tmp, outBuf)
      renameSync(tmp, pptPath)
    } finally {
      if (existsSync(tmp)) {
        try {
          unlinkSync(tmp)
        } catch {
          // ignore cleanup failure
        }
      }
    }
    return { ok: true, appliedCount }
  } catch (err) {
    return {
      ok: false,
      appliedCount: 0,
      error: err instanceof Error ? err.message : String(err)
    }
  }
}
