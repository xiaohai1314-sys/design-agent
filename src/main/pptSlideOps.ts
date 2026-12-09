import type JSZip from 'jszip'

/**
 * 幻灯片级操作（删页 / 增页 / 排序）。
 * 只改 presentation.xml 的 sldIdLst、presentation 关系表与 [Content_Types]，
 * 不碰各页自身的 XML——排序尤其不能重写页面内容，否则会打乱页内引用。
 */

export async function deleteSlide(zip: JSZip, slideXmlPath: string): Promise<boolean> {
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

async function slideRelIdOf(zip: JSZip, slideXmlPath: string): Promise<string | null> {
  const relsFile = zip.file('ppt/_rels/presentation.xml.rels')
  if (!relsFile) return null
  const rels = await relsFile.async('string')
  const baseName = slideXmlPath.split('/').pop() ?? ''
  if (!baseName) return null
  for (const el of rels.match(/<Relationship\b[^>]*(?:\/>|>[\s\S]*?<\/Relationship>)/g) ?? []) {
    const type = /Type="([^"]+)"/.exec(el)?.[1] ?? ''
    const target = /Target="([^"]+)"/.exec(el)?.[1] ?? ''
    if (type.endsWith('/slide') && target.split('/').pop() === baseName) {
      return /Id="([^"]+)"/.exec(el)?.[1] ?? null
    }
  }
  return null
}

/**
 * 增页：复制指定页（含其 rels），插到该页之后。
 * 复制 rels 意味着两页共享同一批媒体文件——PowerPoint 允许，也不必复制二进制。
 * 备注页不复制（备注是讲者私有内容，复制过来通常是噪音）。
 */
export async function duplicateSlide(zip: JSZip, slideXmlPath: string): Promise<boolean> {
  const presFile = zip.file('ppt/presentation.xml')
  const relsFile = zip.file('ppt/_rels/presentation.xml.rels')
  const srcFile = zip.file(slideXmlPath)
  if (!presFile || !relsFile || !srcFile) return false

  const srcRelId = await slideRelIdOf(zip, slideXmlPath)
  if (!srcRelId) return false

  const slideNames = Object.keys(zip.files)
    .map((n) => /^ppt\/slides\/slide(\d+)\.xml$/.exec(n)?.[1])
    .filter((n): n is string => Boolean(n))
    .map(Number)
  const newNo = (slideNames.length ? Math.max(...slideNames) : 0) + 1
  const newPath = `ppt/slides/slide${newNo}.xml`

  zip.file(newPath, await srcFile.async('uint8array'))
  const srcRels = zip.file(`ppt/slides/_rels/${slideXmlPath.split('/').pop()}.rels`)
  if (srcRels) {
    zip.file(`ppt/slides/_rels/slide${newNo}.xml.rels`, await srcRels.async('uint8array'))
  }

  // presentation 关系表：新增一条 slide 关系
  let rels = await relsFile.async('string')
  const usedIds = [...rels.matchAll(/Id="rId(\d+)"/g)].map((m) => Number(m[1]))
  const newRelId = `rId${(usedIds.length ? Math.max(...usedIds) : 0) + 1}`
  rels = rels.replace(
    '</Relationships>',
    `<Relationship Id="${newRelId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide${newNo}.xml"/></Relationships>`
  )
  zip.file('ppt/_rels/presentation.xml.rels', rels)

  // 插到源页的 sldId 之后，保证「复制出来的页」就在原页后面
  let pres = await presFile.async('string')
  const usedSlideIds = [...pres.matchAll(/<p:sldId\b[^>]*\bid="(\d+)"/g)].map((m) => Number(m[1]))
  const newSldId = (usedSlideIds.length ? Math.max(...usedSlideIds) : 255) + 1
  const newEntry = `<p:sldId id="${newSldId}" r:id="${newRelId}"/>`
  const srcEntryRe = new RegExp(`<p:sldId\\b[^>]*r:id="${srcRelId}"[^>]*/>`)
  if (srcEntryRe.test(pres)) {
    pres = pres.replace(srcEntryRe, (m) => `${m}${newEntry}`)
  } else {
    pres = pres.replace('</p:sldIdLst>', `${newEntry}</p:sldIdLst>`)
  }
  zip.file('ppt/presentation.xml', pres)

  // Content_Types 必须为新页登记 Override，否则 PowerPoint 报文件损坏
  const ctFile = zip.file('[Content_Types].xml')
  if (ctFile) {
    const ct = await ctFile.async('string')
    if (!ct.includes(`PartName="/${newPath}"`)) {
      zip.file(
        '[Content_Types].xml',
        ct.replace(
          '</Types>',
          `<Override PartName="/${newPath}" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/></Types>`
        )
      )
    }
  }
  return true
}

/** 排序：把某页的 sldId 移到目标位置（只改播放顺序，不动文件内容） */
export async function moveSlide(zip: JSZip, slideXmlPath: string, toIndex: number): Promise<boolean> {
  const presFile = zip.file('ppt/presentation.xml')
  if (!presFile) return false
  const relId = await slideRelIdOf(zip, slideXmlPath)
  if (!relId) return false
  const pres = await presFile.async('string')
  const listMatch = /<p:sldIdLst>([\s\S]*?)<\/p:sldIdLst>/.exec(pres)
  if (!listMatch) return false
  const entries = listMatch[1].match(/<p:sldId\b[^>]*\/>/g) ?? []
  const from = entries.findIndex((e) => e.includes(`r:id="${relId}"`))
  if (from < 0) return false
  const target = Math.max(0, Math.min(entries.length - 1, Math.trunc(toIndex)))
  if (target === from) return true
  const next = [...entries]
  const [moved] = next.splice(from, 1)
  next.splice(target, 0, moved)
  zip.file('ppt/presentation.xml', pres.replace(listMatch[0], `<p:sldIdLst>${next.join('')}</p:sldIdLst>`))
  return true
}
