import type JSZip from 'jszip'
import type { PptOperation } from '@shared/protocol'

/**
 * PPT 图片媒体操作（从 pptPatcher.ts 拆出，守住其 800 行冻结线）。
 * 只处理「媒体字节 + rels + Content_Types」，不碰 slide XML 结构——
 * 换图必须保住原元素的尺寸/裁剪/层级，否则页面会多出一张图或位置跑偏。
 */

interface ImagePayload {
  ext: string
  mime: string
  base64: string
}

export function parseDataUrl(dataUrl?: string): ImagePayload | null {
  const m = /^data:image\/(png|jpeg|jpg|webp|gif);base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl ?? '')
  if (!m) return null
  const ext = m[1] === 'jpg' ? 'jpeg' : m[1]
  return { ext, mime: `image/${ext}`, base64: m[2] }
}

export function maxNumericSuffix(names: string[], re: RegExp): number {
  let max = 0
  for (const name of names) {
    const m = re.exec(name)
    if (m) max = Math.max(max, Number(m[1]))
  }
  return max
}


export async function replaceImage(
  zip: JSZip,
  slideXmlPath: string,
  slideXml: string,
  op: PptOperation,
  shapeId: string
): Promise<{ xml: string; patched: boolean; error?: string }> {
  const img = parseDataUrl(op.dataUrl)
  if (!img) return { xml: slideXml, patched: false, error: '图片数据格式不支持' }
  if (!shapeId) return { xml: slideXml, patched: false, error: '没有指定要替换的图片元素' }

  // 在 <p:pic> 块里按 cNvPr id 定位目标，再取它的 blip r:embed
  let targetBlock = ''
  for (const m of slideXml.matchAll(/<p:pic\b[\s\S]*?<\/p:pic>/g)) {
    const idMatch = /<p:cNvPr\b[^>]*\sid="(\d+)"/.exec(m[0])
    if (idMatch && idMatch[1] === shapeId) {
      targetBlock = m[0]
      break
    }
  }
  if (!targetBlock) return { xml: slideXml, patched: false, error: '该元素不是图片，无法换图' }
  const embed = /<a:blip\b[^>]*\br:embed="([^"]+)"/.exec(targetBlock)?.[1]
  if (!embed) return { xml: slideXml, patched: false, error: '这张图片没有关联的媒体文件' }

  const baseName = slideXmlPath.split('/').pop() ?? ''
  const relPath = `ppt/slides/_rels/${baseName}.rels`
  const relFile = zip.file(relPath)
  if (!relFile) return { xml: slideXml, patched: false, error: '找不到该页的关系表' }
  let relXml = await relFile.async('string')
  const relRe = new RegExp(`<Relationship\\b[^>]*\\bId="${embed}"[^>]*/>`)
  const relMatch = relRe.exec(relXml)
  if (!relMatch) return { xml: slideXml, patched: false, error: `关系表里没有 ${embed}` }
  const oldTarget = /Target="([^"]+)"/.exec(relMatch[0])?.[1] ?? ''
  if (!oldTarget) return { xml: slideXml, patched: false, error: '该图片关系缺少 Target' }

  const oldMediaPath = oldTarget.replace(/^\.\.\//, 'ppt/')
  const oldExt = (oldMediaPath.split('.').pop() ?? '').toLowerCase()

  if (oldExt === img.ext) {
    // 扩展名一致：直接覆盖原媒体字节，rels 与 Content_Types 都不用动
    zip.file(oldMediaPath, img.base64, { base64: true })
    return { xml: slideXml, patched: true }
  }

  // 扩展名变了（如 png → jpg）：写新媒体，把同一 rId 的 Target 指过去
  const mediaNames = Object.keys(zip.files)
    .filter((name) => /^ppt\/media\//.test(name))
    .map((name) => name.split('/').pop() ?? '')
  const mediaNo = maxNumericSuffix(mediaNames, /image(\d+)\./) + 1
  const mediaPath = `ppt/media/image${mediaNo}.${img.ext}`
  zip.file(mediaPath, img.base64, { base64: true })
  const newTarget = oldTarget.replace(/[^/]+\.\w+$/, `image${mediaNo}.${img.ext}`)
  relXml = relXml.replace(relRe, relMatch[0].replace(`Target="${oldTarget}"`, `Target="${newTarget}"`))
  zip.file(relPath, relXml)

  const ctFile = zip.file('[Content_Types].xml')
  if (ctFile) {
    let ct = await ctFile.async('string')
    if (!new RegExp(`Extension="${img.ext}"`, 'i').test(ct)) {
      ct = ct.replace('</Types>', `<Default Extension="${img.ext}" ContentType="image/${img.ext}"/></Types>`)
      zip.file('[Content_Types].xml', ct)
    }
  }
  return { xml: slideXml, patched: true }
}

