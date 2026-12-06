import { existsSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import JSZip from 'jszip'
import type { PptOperation, PptProposal } from '@shared/protocol'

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
  const latin = style?.fontFace ? `<a:latin typeface="${escapeXml(style.fontFace)}"/>` : ''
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
  // 自闭合的 <p:spPr/>（占位符常见）要先展开再插 xfrm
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
  return block.replace(/(<a:p\b[^>]*>)([\s\S]*?)(<\/a:p>)/g, (_m, open, inner, close) => {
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
  })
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
    if (/<p:txBody>[\s\S]*?<\/p:txBody>/.test(block)) {
      const lines = op.text.split(/\r?\n/)
      const paragraphs = block.match(/<a:p\b[\s\S]*?<\/a:p>/g) ?? []
      if (paragraphs.length === lines.length && paragraphs.length > 0) {
        // 行数一致时只替换 <a:t> 内容，保留原有字号、颜色、字体与段落属性
        let lineIndex = 0
        block = block.replace(/<a:p\b[\s\S]*?<\/a:p>/g, (p) => {
          const line = lines[lineIndex++]
          let first = true
          return p.replace(/<a:t>[\s\S]*?<\/a:t>/g, () => {
            if (first) {
              first = false
              return `<a:t>${escapeXml(line)}</a:t>`
            }
            return '<a:t></a:t>'
          })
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
    }
  } else if (op.op === 'update_style') {
    block = block.replace(
      /<a:rPr\b([^>]*)>([\s\S]*?)<\/a:rPr>|<a:rPr\b([^>]*)\/>/g,
      (_m, a1, inner, a2) => {
        let attrs = (a1 ?? a2 ?? '') as string
        let body = (inner ?? '') as string
        if (op.fontSizePt) {
          const szVal = Math.round(op.fontSizePt * 100)
          attrs = /\bsz="\d+"/.test(attrs)
            ? attrs.replace(/\bsz="\d+"/, `sz="${szVal}"`)
            : `${attrs} sz="${szVal}"`
        }
        if (op.bold !== undefined) {
          const bVal = op.bold ? '1' : '0'
          attrs = /\bb="[01]"/.test(attrs)
            ? attrs.replace(/\bb="[01]"/, `b="${bVal}"`)
            : `${attrs} b="${bVal}"`
        }
        const hex = safeHex(op.colorHex)
        if (hex) {
          const fillTag = `<a:solidFill><a:srgbClr val="${hex}"/></a:solidFill>`
          body = /<a:solidFill>[\s\S]*?<\/a:solidFill>/.test(body)
            ? body.replace(/<a:solidFill>[\s\S]*?<\/a:solidFill>/, fillTag)
            : `${fillTag}${body}`
        }
        if (op.fontFace) {
          const latinTag = `<a:latin typeface="${escapeXml(op.fontFace)}"/>`
          body = /<a:latin\b[^>]*\/>/.test(body)
            ? body.replace(/<a:latin\b[^>]*\/>/, latinTag)
            : `${latinTag}${body}`
        }
        return body ? `<a:rPr${attrs}>${body}</a:rPr>` : `<a:rPr${attrs}/>`
      }
    )
    if (!/<a:rPr\b/.test(block)) {
      // 占位符的 run 常常没有 rPr，补一个再写样式
      const rPr = buildRunPr(op)
      block = block.replace(/<a:r\b[^>]*>([\s\S]*?)<\/a:r>/g, (_m, inner) => `<a:r>${rPr}${inner}</a:r>`)
    }
    if (op.align) block = patchAlignInBlock(block, op.align)
  } else if (op.op === 'update_geometry') {
    block = patchXfrm(block, op, slideW, slideH)
  }

  const xml = slideXml.slice(0, found.start) + block + slideXml.slice(found.end)
  return { xml, patched: true }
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
  slideNum: number,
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

  const relPath = `ppt/slides/_rels/slide${slideNum}.xml.rels`
  let relXml = (await zip.file(relPath)?.async('string')) ?? ''
  if (!relXml) {
    relXml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"></Relationships>'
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

async function deleteSlide(zip: JSZip, slideNum: number): Promise<boolean> {
  const presFile = zip.file('ppt/presentation.xml')
  const relsFile = zip.file('ppt/_rels/presentation.xml.rels')
  if (!presFile || !relsFile) return false
  let rels = await relsFile.async('string')
  let pres = await presFile.async('string')

  const relRe = new RegExp(
    `<Relationship\\b[^>]*Target="slides/slide${slideNum}\\.xml"[^>]*/>`,
    'i'
  )
  const relMatch = relRe.exec(rels)
  if (!relMatch) return false
  const idMatch = /Id="([^"]+)"/.exec(relMatch[0])
  if (!idMatch) return false
  rels = rels.replace(relMatch[0], '')
  pres = pres.replace(new RegExp(`<p:sldId\\b[^>]*r:id="${idMatch[1]}"[^>]*/>`), '')

  zip.file('ppt/presentation.xml', pres)
  zip.file('ppt/_rels/presentation.xml.rels', rels)
  zip.remove(`ppt/slides/slide${slideNum}.xml`)
  zip.remove(`ppt/slides/_rels/slide${slideNum}.xml.rels`)
  // 同步移除 [Content_Types].xml 里该幻灯片的 Override，否则 PowerPoint 会报文件损坏
  const ctFile = zip.file('[Content_Types].xml')
  if (ctFile) {
    const ct = await ctFile.async('string')
    const nextCt = ct.replace(
      new RegExp(`<Override\\b[^>]*PartName="/ppt/slides/slide${slideNum}\\.xml"[^>]*/>`, 'i'),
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

    for (const op of operations) {
      const slideNum = slideNumberFromId(op.slideId)
      if (op.op === 'delete_slide') {
        if (await deleteSlide(zip, slideNum)) appliedCount++
        continue
      }
      const slideXmlPath = `ppt/slides/slide${slideNum}.xml`
      const file = zip.file(slideXmlPath)
      if (!file) continue
      const xml = await file.async('string')
      let nextXml = xml
      let patched = false

      if (op.op === 'insert_text') {
        const sp = buildTextBoxSp(op, nextShapeId(xml), slideW, slideH)
        ;({ xml: nextXml, patched } = insertBeforeSpTreeEnd(xml, sp))
      } else if (op.op === 'insert_image') {
        const res = await insertImage(zip, slideNum, xml, op, slideW, slideH)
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

/** 将用户确认接受的 PPT 修改提案原子写回原始 .pptx 文件 */
export async function applyPptProposalToFile(
  proposal: PptProposal
): Promise<{ ok: boolean; appliedCount: number; error?: string }> {
  return applyPptOperationsToFile(proposal.pptPath, proposal.operations)
}
