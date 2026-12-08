import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parsePptxDeck } from '@shared/pptParser'
import JSZip from 'jszip'
import type { PptOperation } from '@shared/protocol'
import { applyPptOperationsToFile } from '../src/main/pptPatcher'

const FIXTURE = join(process.cwd(), 'scripts', 'fixtures', 'ppt', 'sample.pptx')
const PNG_B64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='

let sandbox = ''
let deckPath = ''

beforeAll(() => {
  sandbox = mkdtempSync(join(tmpdir(), 'ppt-patcher-test-'))
  deckPath = join(sandbox, 'sample.pptx')
  copyFileSync(FIXTURE, deckPath)
})

afterAll(() => {
  rmSync(sandbox, { recursive: true, force: true })
})

describe('applyPptOperationsToFile', () => {
  it('文字 / 样式 / 几何 / 背景 / 插入元素一次写回', async () => {
    const before = await parsePptxDeck(readFileSync(deckPath), true)
    const slide = before.slides[0]
    const title = slide.elements.find((e) => e.kind === 'text')
    expect(title).toBeTruthy()

    const ops: PptOperation[] = [
      { op: 'set_background', slideId: slide.slideId, colorHex: 'FF0000' },
      {
        op: 'insert_text',
        slideId: slide.slideId,
        text: '测试插入',
        xPct: 10,
        yPct: 10,
        wPct: 30,
        hPct: 12,
        fontSizePt: 20
      },
      { op: 'update_text', slideId: slide.slideId, elementId: title!.elementId, text: '标题改' },
      {
        op: 'update_style',
        slideId: slide.slideId,
        elementId: title!.elementId,
        fontSizePt: 24,
        bold: true,
        colorHex: '00FF00',
        align: 'center'
      },
      {
        op: 'update_geometry',
        slideId: slide.slideId,
        elementId: title!.elementId,
        xPct: 10,
        yPct: 20,
        wPct: 35,
        hPct: 12
      },
      {
        op: 'insert_image',
        slideId: slide.slideId,
        dataUrl: `data:image/png;base64,${PNG_B64}`,
        xPct: 60,
        yPct: 60,
        wPct: 20,
        hPct: 20
      }
    ]

    const res = await applyPptOperationsToFile(deckPath, ops)
    expect(res.ok).toBe(true)
    expect(res.appliedCount).toBe(ops.length)

    const after = await parsePptxDeck(readFileSync(deckPath), true)
    const out = after.slides[0]
    expect(out.backgroundHex).toBe('#FF0000')
    expect(out.elements.some((e) => e.text.includes('测试插入'))).toBe(true)
    expect(out.elements.filter((e) => e.kind === 'image').length).toBeGreaterThanOrEqual(1)

    const changed = out.elements.find((e) => e.text.endsWith('改'))
    expect(changed).toBeTruthy()
    expect(Math.abs(changed!.xPct - 10)).toBeLessThan(1)
    expect(Math.abs(changed!.wPct - 35)).toBeLessThan(1)
    expect(changed!.paragraphs[0]?.runs[0]?.fontSizePt).toBe(24)
    expect(changed!.paragraphs[0]?.runs[0]?.bold).toBe(true)
    expect(changed!.paragraphs[0]?.align).toBe('center')
  })

  it('置顶与删除元素', async () => {
    const before = await parsePptxDeck(readFileSync(deckPath), true)
    const slide = before.slides[0]
    const changed = slide.elements.find((e) => e.text.endsWith('改'))
    const other = slide.elements.find(
      (e) => e.elementId !== changed?.elementId && e.kind !== 'image'
    )
    expect(changed).toBeTruthy()
    expect(other).toBeTruthy()

    const res = await applyPptOperationsToFile(deckPath, [
      { op: 'reorder', slideId: slide.slideId, elementId: changed!.elementId, direction: 'front' },
      { op: 'delete_element', slideId: slide.slideId, elementId: other!.elementId }
    ])
    expect(res.ok).toBe(true)

    const after = await parsePptxDeck(readFileSync(deckPath), true)
    const els = after.slides[0].elements
    expect(els.some((e) => e.elementId === other!.elementId)).toBe(false)
    expect(els[els.length - 1]?.elementId).toBe(changed!.elementId)
  })

  it('删除幻灯片会同步清理 [Content_Types].xml 的 Override', async () => {
    const path = join(sandbox, 'delete-slide.pptx')
    copyFileSync(FIXTURE, path)
    const deck = await parsePptxDeck(readFileSync(path), true)
    const slide = deck.slides[0]
    const res = await applyPptOperationsToFile(path, [{ op: 'delete_slide', slideId: slide.slideId }])
    expect(res.ok).toBe(true)
    const zip = await JSZip.loadAsync(readFileSync(path))
    const ct = await zip.file('[Content_Types].xml')!.async('string')
    expect(ct).not.toMatch(/PartName="\/ppt\/slides\/slide1\.xml"/)
    expect(ct).toMatch(/PartName="\/ppt\/slides\/slide2\.xml"/)
  })

  it('删页后按播放顺序编辑命中真实 XML（rels 映射，不按文件编号猜）', async () => {
    const path = join(sandbox, 'rels-mapping.pptx')
    copyFileSync(FIXTURE, path)
    // 删掉播放第 1 页（slide1.xml）后，原 slide2.xml 变成播放第 1 页（slide-1）
    const delRes = await applyPptOperationsToFile(path, [
      { op: 'delete_slide', slideId: 'slide-1' }
    ])
    expect(delRes.ok).toBe(true)
    expect(delRes.appliedCount).toBe(1)

    const midDeck = await parsePptxDeck(readFileSync(path), true)
    expect(midDeck.slides.length).toBe(1)
    // 播放第 1 页现在应该是真实文件 slide2.xml
    expect(midDeck.slides[0].slideXmlPath).toBe('ppt/slides/slide2.xml')
    const target = midDeck.slides[0].elements.find((e) => e.kind === 'text')
    expect(target).toBeTruthy()

    // 对播放序号 slide-1 的 update_text 必须落在 slide2.xml，而不是猜 slide1.xml（已删）
    const editRes = await applyPptOperationsToFile(path, [
      { op: 'update_text', slideId: 'slide-1', elementId: target!.elementId, text: '删页后仍命中' }
    ])
    expect(editRes.ok).toBe(true)
    expect(editRes.appliedCount).toBe(1)

    const zip = await JSZip.loadAsync(readFileSync(path))
    expect(zip.file('ppt/slides/slide1.xml')).toBeNull()
    const slide2 = await zip.file('ppt/slides/slide2.xml')!.async('string')
    expect(slide2).toContain('删页后仍命中')
  })

  it('add_note 为无备注页的幻灯片补建备注并写入文本', async () => {
    const path = join(sandbox, 'add-note.pptx')
    copyFileSync(FIXTURE, path)
    const deck = await parsePptxDeck(readFileSync(path), true)
    const slide = deck.slides[0]
    // 夹具没有 notesMaster：补建 master 超出 patch 职责，此场景应如实返回未应用而非假成功
    const res = await applyPptOperationsToFile(path, [
      { op: 'add_note', slideId: slide.slideId, note: '演讲者备注内容' }
    ])
    expect(res.ok).toBe(true)
    // 没有 notesMaster 时不能虚报 appliedCount（报告 P1 假阳性）
    expect(res.appliedCount).toBe(0)

    // 有备注页时编辑备注：手动注入一个带 notesSlide 的结构再测写入路径
    const zip = await JSZip.loadAsync(readFileSync(path))
    const slide2RelsPath = 'ppt/slides/_rels/slide2.xml.rels'
    let rels = (await zip.file(slide2RelsPath)?.async('string')) ?? ''
    if (rels && !rels.includes('/notesSlide')) {
      rels = rels.replace(
        '</Relationships>',
        '<Relationship Id="rId900" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide" Target="../notesSlides/notesSlide1.xml"/></Relationships>'
      )
      zip.file(slide2RelsPath, rels)
      zip.file(
        'ppt/notesSlides/notesSlide1.xml',
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
          '<p:notes xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" ' +
          'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" ' +
          'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">' +
          '<p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>' +
          '<p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>' +
          '<p:sp><p:nvSpPr><p:cNvPr id="2" name="Notes Placeholder"/><p:cNvSpPr/><p:nvPr><p:ph type="body"/></p:nvPr></p:nvSpPr>' +
          '<p:spPr/><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:t>old note</a:t></a:r></a:p></p:txBody></p:sp>' +
          '</p:spTree></p:cSld></p:notes>'
      )
    }
    const buf = await zip.generateAsync({ type: 'nodebuffer' })
    const withNotes = join(sandbox, 'add-note-existing.pptx')
    writeFileSync(withNotes, buf)
    const deck2 = await parsePptxDeck(readFileSync(withNotes), true)
    const slide2 = deck2.slides.find((s) => s.slideXmlPath === 'ppt/slides/slide2.xml')
    expect(slide2?.noteText).toBe('old note')

    const editRes = await applyPptOperationsToFile(withNotes, [
      { op: 'add_note', slideId: slide2!.slideId, note: '新备注文本' }
    ])
    expect(editRes.ok).toBe(true)
    expect(editRes.appliedCount).toBe(1)
    const after = await parsePptxDeck(readFileSync(withNotes), true)
    expect(after.slides.find((s) => s.slideXmlPath === 'ppt/slides/slide2.xml')?.noteText).toBe('新备注文本')
  })

  it('update_text 空行与带属性 <a:t> 不丢字', async () => {
    const path = join(sandbox, 'empty-lines.pptx')
    copyFileSync(FIXTURE, path)
    // 直接构造带 xml:space 属性与空行的场景：把 slide1 的标题改成两行含空行
    const zip = await JSZip.loadAsync(readFileSync(path))
    let slide1 = await zip.file('ppt/slides/slide1.xml')!.async('string')
    // 找第一个 txBody，替换为带属性 <a:t xml:space="preserve"> 的三段结构
    slide1 = slide1.replace(
      /<p:txBody>[\s\S]*?<\/p:txBody>/,
      '<p:txBody><a:bodyPr/><a:lstStyle/>' +
        '<a:p><a:r><a:t xml:space="preserve">第一行</a:t></a:r></a:p>' +
        '<a:p><a:r><a:t xml:space="preserve">第二行</a:t></a:r></a:p>' +
        '<a:p><a:r><a:t xml:space="preserve">第三行</a:t></a:r></a:p>' +
        '</p:txBody>'
    )
    zip.file('ppt/slides/slide1.xml', slide1)
    const buf = await zip.generateAsync({ type: 'nodebuffer' })
    const withAttrs = join(sandbox, 'attr-t.pptx')
    writeFileSync(withAttrs, buf)

    const deck = await parsePptxDeck(readFileSync(withAttrs), true)
    const slide = deck.slides[0]
    const textEl = slide.elements.find((e) => e.text.includes('第一行'))
    expect(textEl).toBeTruthy()

    // 行数一致（3 段 vs 3 行），走保留样式路径：中间行是空字符串
    const res = await applyPptOperationsToFile(withAttrs, [
      { op: 'update_text', slideId: slide.slideId, elementId: textEl!.elementId, text: '改后一行\n\n改后三行' }
    ])
    expect(res.ok).toBe(true)
    expect(res.appliedCount).toBe(1)

    const zip2 = await JSZip.loadAsync(readFileSync(withAttrs))
    const xml = await zip2.file('ppt/slides/slide1.xml')!.async('string')
    // 三段结构保留，中间空行的 <a:t> 仍存在（带 xml:space 属性）
    expect(xml).toContain('改后一行')
    expect(xml).toContain('改后三行')
    expect((xml.match(/<a:t xml:space="preserve">/g) ?? []).length).toBe(3)
    expect(xml).not.toContain('<a:t></a:t></a:r></a:p><a:p><a:r><a:t xml:space')
  })

  it('update_text 到无 txBody 的形状如实返回未应用（假阳性回归）', async () => {
    const path = join(sandbox, 'no-txbody.pptx')
    copyFileSync(FIXTURE, path)
    // 注入一个无 txBody 的纯形状
    const zip = await JSZip.loadAsync(readFileSync(path))
    let slide1 = await zip.file('ppt/slides/slide1.xml')!.async('string')
    slide1 = slide1.replace(
      '</p:spTree>',
      '<p:sp><p:nvSpPr><p:cNvPr id="990" name="纯形状"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>' +
        '<p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="100000" cy="100000"/></a:xfrm>' +
        '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/></p:spPr></p:sp></p:spTree>'
    )
    zip.file('ppt/slides/slide1.xml', slide1)
    const buf = await zip.generateAsync({ type: 'nodebuffer' })
    const withShape = join(sandbox, 'no-txbody.pptx.out')
    writeFileSync(withShape, buf)

    const res = await applyPptOperationsToFile(withShape, [
      { op: 'update_text', slideId: 'slide-1', elementId: 'slide-1-el-990', text: '不该生效' }
    ])
    expect(res.ok).toBe(true)
    // 无 txBody：必须如实 appliedCount=0，不能虚报成功
    expect(res.appliedCount).toBe(0)
    const zip2 = await JSZip.loadAsync(readFileSync(withShape))
    const xml = await zip2.file('ppt/slides/slide1.xml')!.async('string')
    expect(xml).not.toContain('不该生效')
  })

  it('insert_image 兼容自闭合 <Relationships/>', async () => {
    const path = join(sandbox, 'self-closing-rels.pptx')
    copyFileSync(FIXTURE, path)
    // 把 slide1 的 rels 换成自闭合形式（无现有关系时某些工具会这样写）
    const zip = await JSZip.loadAsync(readFileSync(path))
    const relsPath = 'ppt/slides/_rels/slide1.xml.rels'
    const orig = await zip.file(relsPath)!.async('string')
    const m = /<Relationships\b[^>]*>/.exec(orig)
    expect(m).toBeTruthy()
    // 构造一个完全自闭合的空 rels（保留声明属性）
    const decl = orig.slice(0, m!.index)
    const attrsMatch = /<Relationships\b([^>]*)>/.exec(orig)
    zip.file(relsPath, `${decl}<Relationships${attrsMatch![1]}/>`)
    const buf = await zip.generateAsync({ type: 'nodebuffer' })
    const scPath = join(sandbox, 'self-closing.pptx')
    writeFileSync(scPath, buf)

    const deck = await parsePptxDeck(readFileSync(scPath), true)
    const slide = deck.slides[0]
    const res = await applyPptOperationsToFile(scPath, [
      {
        op: 'insert_image',
        slideId: slide.slideId,
        dataUrl: `data:image/png;base64,${PNG_B64}`,
        xPct: 10,
        yPct: 10,
        wPct: 20,
        hPct: 20
      }
    ])
    expect(res.ok).toBe(true)
    expect(res.appliedCount).toBe(1)
    const zip2 = await JSZip.loadAsync(readFileSync(scPath))
    const rels2 = await zip2.file(relsPath)!.async('string')
    // 自闭合被展开且图片关系写入成功
    expect(rels2).toContain('</Relationships>')
    expect(rels2).toMatch(/Type="[^"]*\/image"/)
    const media = Object.keys(zip2.files).filter((n) => /^ppt\/media\/image\d+\./.test(n))
    expect(media.length).toBeGreaterThanOrEqual(1)
  })

  it('update_text 兼容自闭合 <a:t/>（展开成成对标签，不拼出非法 XML）', async () => {
    const path = join(sandbox, 'self-closing-t.pptx')
    copyFileSync(FIXTURE, path)
    const zip = await JSZip.loadAsync(readFileSync(path))
    let slide1 = await zip.file('ppt/slides/slide1.xml')!.async('string')
    slide1 = slide1.replace(
      /<p:txBody>[\s\S]*?<\/p:txBody>/,
      '<p:txBody><a:bodyPr/><a:lstStyle/>' +
        '<a:p><a:r><a:t/></a:r></a:p>' +
        '<a:p><a:r><a:t>第二段</a:t></a:r></a:p>' +
        '</p:txBody>'
    )
    zip.file('ppt/slides/slide1.xml', slide1)
    const outPath = join(sandbox, 'self-closing-t.out.pptx')
    writeFileSync(outPath, await zip.generateAsync({ type: 'nodebuffer' }))

    const deck = await parsePptxDeck(readFileSync(outPath), true)
    const el = deck.slides[0].elements.find((e) => e.text.includes('第二段'))
    expect(el).toBeTruthy()

    const res = await applyPptOperationsToFile(outPath, [
      { op: 'update_text', slideId: deck.slides[0].slideId, elementId: el!.elementId, text: '自闭合改写\n第二行' }
    ])
    expect(res.ok).toBe(true)
    expect(res.appliedCount).toBe(1)

    const zip2 = await JSZip.loadAsync(readFileSync(outPath))
    const xml = await zip2.file('ppt/slides/slide1.xml')!.async('string')
    // 自闭合被展开成 <a:t>内容</a:t>，绝不能出现 <a:t/>文本</a:t> 这种非法结构
    expect(xml).toContain('自闭合改写')
    expect(xml).not.toMatch(/<a:t\b[^>]*\/>[^<]*<\/a:t>/)
    const parsed = await parsePptxDeck(readFileSync(outPath), true)
    const outEl = parsed.slides[0].elements.find((e) => e.text.includes('自闭合改写'))
    expect(outEl?.text).toContain('第二行')
  })

  it('update_style 兼容自闭合 <a:p/>：pPr 不会被插到段落外面', async () => {
    const path = join(sandbox, 'self-closing-p.pptx')
    copyFileSync(FIXTURE, path)
    const zip = await JSZip.loadAsync(readFileSync(path))
    let slide1 = await zip.file('ppt/slides/slide1.xml')!.async('string')
    slide1 = slide1.replace(
      /<p:txBody>[\s\S]*?<\/p:txBody>/,
      '<p:txBody><a:bodyPr/><a:lstStyle/>' +
        '<a:p><a:r><a:t>普通段</a:t></a:r></a:p>' +
        '<a:p/>' +
        '</p:txBody>'
    )
    zip.file('ppt/slides/slide1.xml', slide1)
    const outPath = join(sandbox, 'self-closing-p.out.pptx')
    writeFileSync(outPath, await zip.generateAsync({ type: 'nodebuffer' }))

    const deck = await parsePptxDeck(readFileSync(outPath), true)
    const el = deck.slides[0].elements.find((e) => e.text.includes('普通段'))
    expect(el).toBeTruthy()

    const res = await applyPptOperationsToFile(outPath, [
      { op: 'update_style', slideId: deck.slides[0].slideId, elementId: el!.elementId, align: 'center' }
    ])
    expect(res.ok).toBe(true)

    const zip2 = await JSZip.loadAsync(readFileSync(outPath))
    const xml = await zip2.file('ppt/slides/slide1.xml')!.async('string')
    // 自闭合 <a:p/> 被展开且 pPr 在段落内部
    expect(xml).toMatch(/<a:p[^>]*><a:pPr[^>]*\balgn="ctr"\/><\/a:p>/)
    expect(xml).not.toContain('</a:p><a:pPr')
    // XML 结构合法（能被 exceljs/pptParser 重新解析）
    const parsed = await parsePptxDeck(readFileSync(outPath), true)
    const outEl = parsed.slides[0].elements.find((e) => e.text.includes('普通段'))
    expect(outEl?.paragraphs[0]?.align).toBe('center')
  })

  it('update_text 空段落（无 <a:t>）补写 run，不丢字', async () => {
    const path = join(sandbox, 'empty-para.pptx')
    copyFileSync(FIXTURE, path)
    const zip = await JSZip.loadAsync(readFileSync(path))
    let slide1 = await zip.file('ppt/slides/slide1.xml')!.async('string')
    slide1 = slide1.replace(
      /<p:txBody>[\s\S]*?<\/p:txBody>/,
      '<p:txBody><a:bodyPr/><a:lstStyle/>' +
        '<a:p><a:endParaRPr lang="zh-CN"/></a:p>' +
        '<a:p><a:r><a:t>第二段</a:t></a:r></a:p>' +
        '</p:txBody>'
    )
    zip.file('ppt/slides/slide1.xml', slide1)
    const outPath = join(sandbox, 'empty-para.out.pptx')
    writeFileSync(outPath, await zip.generateAsync({ type: 'nodebuffer' }))

    const deck = await parsePptxDeck(readFileSync(outPath), true)
    const el = deck.slides[0].elements.find((e) => e.text.includes('第二段'))
    expect(el).toBeTruthy()

    const res = await applyPptOperationsToFile(outPath, [
      { op: 'update_text', slideId: deck.slides[0].slideId, elementId: el!.elementId, text: '补写的首行\n第二行' }
    ])
    expect(res.ok).toBe(true)

    const zip2 = await JSZip.loadAsync(readFileSync(outPath))
    const xml = await zip2.file('ppt/slides/slide1.xml')!.async('string')
    expect(xml).toContain('补写的首行')
    // run 必须插在 endParaRPr 之前（OOXML 子元素顺序）
    expect(xml).toMatch(/<a:r><a:t>补写的首行<\/a:t><\/a:r><a:endParaRPr/)
  })

  it('add_note 兼容多行 shape XML 与带 true/false 的 b 属性', async () => {
    const path = join(sandbox, 'add-note-multiline.pptx')
    copyFileSync(FIXTURE, path)
    // 构造已有 notesSlide、占位符含多行属性且 b="true" 的场景
    const zip = await JSZip.loadAsync(readFileSync(path))
    const slide2RelsPath = 'ppt/slides/_rels/slide2.xml.rels'
    let rels = (await zip.file(slide2RelsPath)?.async('string')) ?? ''
    rels = rels.replace(
      '</Relationships>',
      '<Relationship Id="rId900" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide" Target="../notesSlides/notesSlide7.xml"/></Relationships>'
    )
    zip.file(slide2RelsPath, rels)
    zip.file(
      'ppt/notesSlides/notesSlide7.xml',
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<p:notes xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" ' +
        'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" ' +
        'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">' +
        '<p:cSld><p:spTree>' +
        '<p:sp><p:nvSpPr><p:cNvPr id="2" name="Slide Image"/><p:cNvSpPr/><p:nvPr>' +
        '<p:ph type="sldImg"/></p:nvPr></p:nvSpPr>\n  <p:spPr><a:xfrm><a:off x="0" y="0"/></a:xfrm></p:spPr>' +
        '<p:txBody><a:bodyPr/><a:p><a:endParaRPr/></a:p></p:txBody></p:sp>' +
        '<p:sp><p:nvSpPr><p:cNvPr id="3" name="Notes Placeholder"/><p:cNvSpPr/><p:nvPr>' +
        '<p:ph type="body"/></p:nvPr></p:nvSpPr>\n  <p:spPr/>\n  <p:txBody><a:bodyPr/>\n  ' +
        '<a:p><a:r><a:rPr b="true"/><a:t>old</a:t></a:r></a:p>\n  </p:txBody></p:sp>' +
        '</p:spTree></p:cSld></p:notes>'
    )
    const outPath = join(sandbox, 'add-note-multiline.out.pptx')
    writeFileSync(outPath, await zip.generateAsync({ type: 'nodebuffer' }))

    const deck = await parsePptxDeck(readFileSync(outPath), true)
    const slide2 = deck.slides.find((s) => s.slideXmlPath === 'ppt/slides/slide2.xml')
    expect(slide2?.noteText).toBe('old')

    const res = await applyPptOperationsToFile(outPath, [
      { op: 'add_note', slideId: slide2!.slideId, note: '多行结构备注' }
    ])
    expect(res.ok).toBe(true)
    expect(res.appliedCount).toBe(1)

    const zip2 = await JSZip.loadAsync(readFileSync(outPath))
    const notes = await zip2.file('ppt/notesSlides/notesSlide7.xml')!.async('string')
    expect(notes).toContain('多行结构备注')
    // 备注写进了 body 占位符，而不是 sldImg 占位符
    const bodyIdx = notes.indexOf('type="body"')
    expect(notes.indexOf('多行结构备注')).toBeGreaterThan(bodyIdx)
    // rels 只有一条 notesSlide 关系（existingTarget 命中后没有穿透新建第二条）
    const rels2 = await zip2.file(slide2RelsPath)!.async('string')
    const noteRelCount = (rels2.match(/<Relationship\b[^>]*(?:\/>|>[\s\S]*?<\/Relationship>)/g) ?? [])
      .filter((el) => /Type="[^"]*\/notesSlide"/.test(el)).length
    expect(noteRelCount).toBe(1)
  })
})

describe('二审回归补充', () => {
  it('update_text 空段落含 <a:pPr/> 时 run 插在 pPr 之后（不插进段落属性前）', async () => {
    const path = join(sandbox, 'empty-para-ppr.pptx')
    copyFileSync(FIXTURE, path)
    const zip = await JSZip.loadAsync(readFileSync(path))
    let slide1 = await zip.file('ppt/slides/slide1.xml')!.async('string')
    slide1 = slide1.replace(
      /<p:txBody>[\s\S]*?<\/p:txBody>/,
      '<p:txBody><a:bodyPr/><a:lstStyle/>' +
        '<a:p><a:pPr algn="ctr"/><a:endParaRPr lang="zh-CN"/></a:p>' +
        '<a:p><a:r><a:t>第二段</a:t></a:r></a:p>' +
        '</p:txBody>'
    )
    zip.file('ppt/slides/slide1.xml', slide1)
    const outPath = join(sandbox, 'empty-para-ppr.out.pptx')
    writeFileSync(outPath, await zip.generateAsync({ type: 'nodebuffer' }))

    const deck = await parsePptxDeck(readFileSync(outPath), true)
    const el = deck.slides[0].elements.find((e) => e.text.includes('第二段'))
    expect(el).toBeTruthy()

    const res = await applyPptOperationsToFile(outPath, [
      { op: 'update_text', slideId: deck.slides[0].slideId, elementId: el!.elementId, text: '首行带样式\n第二行' }
    ])
    expect(res.ok).toBe(true)

    const zip2 = await JSZip.loadAsync(readFileSync(outPath))
    const xml = await zip2.file('ppt/slides/slide1.xml')!.async('string')
    // run 必须插在 <a:pPr> 之后、endParaRPr 之前
    expect(xml).toMatch(/<a:p\b[^>]*><a:pPr\b[^>]*><a:r><a:t>首行带样式<\/a:t><\/a:r><a:endParaRPr/)
    expect(xml).not.toContain('<a:r><a:t>首行带样式</a:t></a:r><a:pPr')
  })

  it('update_text 混含自闭合 <a:p/> 时段落计数正确，不走全量重建', async () => {
    const path = join(sandbox, 'mixed-self-closing.pptx')
    copyFileSync(FIXTURE, path)
    const zip = await JSZip.loadAsync(readFileSync(path))
    let slide1 = await zip.file('ppt/slides/slide1.xml')!.async('string')
    slide1 = slide1.replace(
      /<p:txBody>[\s\S]*?<\/p:txBody>/,
      '<p:txBody><a:bodyPr/><a:lstStyle/>' +
        '<a:p><a:r><a:rPr lang="zh-CN" sz="1800"/><a:t>第一行</a:t></a:r></a:p>' +
        '<a:p/>' +
        '<a:p><a:r><a:rPr lang="zh-CN" sz="1800"/><a:t>第三行</a:t></a:r></a:p>' +
        '</p:txBody>'
    )
    zip.file('ppt/slides/slide1.xml', slide1)
    const outPath = join(sandbox, 'mixed-self-closing.out.pptx')
    writeFileSync(outPath, await zip.generateAsync({ type: 'nodebuffer' }))

    const deck = await parsePptxDeck(readFileSync(outPath), true)
    const el = deck.slides[0].elements.find((e) => e.text.includes('第一行'))
    expect(el).toBeTruthy()

    const res = await applyPptOperationsToFile(outPath, [
      { op: 'update_text', slideId: deck.slides[0].slideId, elementId: el!.elementId, text: '改一\n改二\n改三' }
    ])
    expect(res.ok).toBe(true)
    expect(res.appliedCount).toBe(1)

    // 自闭合段落展开后被当作空段落补 run：三行都落位，原有 rPr 的 sz 保留（全量重建会丢）
    const parsed = await parsePptxDeck(readFileSync(outPath), true)
    const outEl = parsed.slides[0].elements.find((e) => e.text.includes('改一'))
    expect(outEl?.paragraphs).toHaveLength(3)
    const p1 = outEl?.paragraphs[0]
    expect(p1 && 'runs' in p1 ? p1.runs?.[0]?.fontSizePt : undefined).toBe(18)
  })

  it('update_style：刚补写的空段落 run（无 rPr）也逐 run 吃到样式', async () => {
    const path = join(sandbox, 'injected-run-style.pptx')
    copyFileSync(FIXTURE, path)
    const zip = await JSZip.loadAsync(readFileSync(path))
    let slide1 = await zip.file('ppt/slides/slide1.xml')!.async('string')
    slide1 = slide1.replace(
      /<p:txBody>[\s\S]*?<\/p:txBody>/,
      '<p:txBody><a:bodyPr/><a:lstStyle/>' +
        '<a:p><a:endParaRPr lang="zh-CN"/></a:p>' +
        '<a:p><a:r><a:t>第二段</a:t></a:r></a:p>' +
        '</p:txBody>'
    )
    zip.file('ppt/slides/slide1.xml', slide1)
    const outPath = join(sandbox, 'injected-run-style.out.pptx')
    writeFileSync(outPath, await zip.generateAsync({ type: 'nodebuffer' }))

    // 先补写空段落 run
    const deck1 = await parsePptxDeck(readFileSync(outPath), true)
    const el1 = deck1.slides[0].elements.find((e) => e.text.includes('第二段'))
    expect(el1).toBeTruthy()
    await applyPptOperationsToFile(outPath, [
      { op: 'update_text', slideId: deck1.slides[0].slideId, elementId: el1!.elementId, text: '补写的首行\n第二行' }
    ])

    // 再对同一形状应用 update_style
    const deck2 = await parsePptxDeck(readFileSync(outPath), true)
    const el2 = deck2.slides[0].elements.find((e) => e.text.includes('补写的首行'))
    expect(el2).toBeTruthy()
    const res = await applyPptOperationsToFile(outPath, [
      { op: 'update_style', slideId: deck2.slides[0].slideId, elementId: el2!.elementId, fontSizePt: 30, bold: true }
    ])
    expect(res.ok).toBe(true)

    const zip2 = await JSZip.loadAsync(readFileSync(outPath))
    const xml = await zip2.file('ppt/slides/slide1.xml')!.async('string')
    // 补写的 run 现在有了 rPr 且字号为 30pt（sz="3000"）、加粗
    expect(xml).toMatch(/<a:r><a:rPr[^>]*sz="3000"[^>]*b="1"[^>]*><\/a:rPr><a:t>补写的首行<\/a:t>/)
  })

  it('add_note：已有 notesSlide 但 body 占位符未命中时如实返回，不重复新建关系', async () => {
    const path = join(sandbox, 'add-note-no-body.pptx')
    copyFileSync(FIXTURE, path)
    const zip = await JSZip.loadAsync(readFileSync(path))
    const slide2RelsPath = 'ppt/slides/_rels/slide2.xml.rels'
    let rels = (await zip.file(slide2RelsPath)?.async('string')) ?? ''
    rels = rels.replace(
      '</Relationships>',
      '<Relationship Id="rId900" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide" Target="../notesSlides/notesSlide8.xml"/></Relationships>'
    )
    zip.file(slide2RelsPath, rels)
    // notesSlide 只有 sldImg 占位符，没有 body 占位符
    zip.file(
      'ppt/notesSlides/notesSlide8.xml',
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<p:notes xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" ' +
        'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" ' +
        'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">' +
        '<p:cSld><p:spTree>' +
        '<p:sp><p:nvSpPr><p:cNvPr id="2" name="Slide Image"/><p:cNvSpPr/><p:nvPr>' +
        '<p:ph type="sldImg"/></p:nvPr></p:nvSpPr>' +
        '<p:txBody><a:bodyPr/><a:p><a:r><a:t>img</a:t></a:r></a:p></p:txBody></p:sp>' +
        '</p:spTree></p:cSld></p:notes>'
    )
    const outPath = join(sandbox, 'add-note-no-body.out.pptx')
    writeFileSync(outPath, await zip.generateAsync({ type: 'nodebuffer' }))

    const deck = await parsePptxDeck(readFileSync(outPath), true)
    const slide2 = deck.slides.find((s) => s.slideXmlPath === 'ppt/slides/slide2.xml')
    expect(slide2).toBeTruthy()

    const res = await applyPptOperationsToFile(outPath, [
      { op: 'add_note', slideId: slide2!.slideId, note: '不应写入' }
    ])
    expect(res.ok).toBe(true)
    expect(res.appliedCount).toBe(0)

    // rels 里只有一条 notesSlide 关系（穿透会变成两条）
    const zip2 = await JSZip.loadAsync(readFileSync(outPath))
    const rels2 = await zip2.file(slide2RelsPath)!.async('string')
    const noteRelCount = (rels2.match(/<Relationship\b[^>]*(?:\/>|>[\s\S]*?<\/Relationship>)/g) ?? [])
      .filter((el) => /Type="[^"]*\/notesSlide"/.test(el)).length
    expect(noteRelCount).toBe(1)
    expect(Object.keys(zip2.files).filter((n) => /notesSlide9\.xml/.test(n))).toHaveLength(0)
  })

  it('add_note：notesMaster 多行 XML 的 body 占位符也能命中', async () => {
    const path = join(sandbox, 'add-note-master-multiline.pptx')
    copyFileSync(FIXTURE, path)
    const zip = await JSZip.loadAsync(readFileSync(path))
    zip.file(
      'ppt/notesMasters/notesMaster1.xml',
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<p:notesMaster xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" ' +
        'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" ' +
        'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">' +
        '<p:cSld><p:spTree>' +
        '<p:sp><p:nvSpPr><p:cNvPr id="2" name="Notes Placeholder"/><p:cNvSpPr/><p:nvPr>' +
        '<p:ph type="body"/></p:nvPr></p:nvSpPr>\n  <p:spPr/>\n  <p:txBody><a:bodyPr/>\n  ' +
        '<a:p><a:r><a:t>master text</a:t></a:r></a:p>\n  </p:txBody></p:sp>' +
        '</p:spTree></p:cSld></p:notesMaster>'
    )
    const outPath = join(sandbox, 'add-note-master-multiline.out.pptx')
    writeFileSync(outPath, await zip.generateAsync({ type: 'nodebuffer' }))

    const deck = await parsePptxDeck(readFileSync(outPath), true)
    const slide1 = deck.slides[0]
    const res = await applyPptOperationsToFile(outPath, [
      { op: 'add_note', slideId: slide1.slideId, note: '多行 master 备注' }
    ])
    expect(res.ok).toBe(true)
    expect(res.appliedCount).toBe(1)
    const zip2 = await JSZip.loadAsync(readFileSync(outPath))
    const notes = await zip2.file('ppt/notesSlides/notesSlide1.xml')!.async('string')
    expect(notes).toContain('多行 master 备注')
  })
})

describe('组合形状（grpSp）坐标变换', () => {
  const GROUP_SLIDE_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
<p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>
<p:grpSp>
<p:nvGrpSpPr><p:cNvPr id="10" name="组合 1"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
<p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="6096000" cy="3429000"/><a:chOff x="0" y="0"/><a:chExt cx="12192000" cy="6858000"/></a:xfrm></p:grpSpPr>
<p:sp><p:nvSpPr><p:cNvPr id="11" name="组内方块"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
<p:spPr><a:xfrm><a:off x="1219200" y="685800"/><a:ext cx="1219200" cy="685800"/></a:xfrm><a:solidFill><a:srgbClr val="FF0000"/></a:solidFill></p:spPr>
<p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang="zh-CN"/><a:t>组内方块</a:t></a:r></a:p></p:txBody>
</p:sp></p:grpSp>
</p:spTree></p:cSld></p:sld>`

  async function buildGroupDeck(): Promise<string> {
    const zip = new JSZip()
    zip.file('ppt/slides/slide1.xml', GROUP_SLIDE_XML)
    const bytes = await zip.generateAsync({ type: 'uint8array' })
    const p = join(sandbox, `group-${Date.now()}-${Math.random().toString(36).slice(2)}.pptx`)
    writeFileSync(p, Buffer.from(bytes))
    return p
  }

  it('解析层把组内子坐标映射回幻灯片坐标（组缩放 0.5 → 5%）', async () => {
    const p = await buildGroupDeck()
    const deck = await parsePptxDeck(readFileSync(p), true)
    const el = deck.slides[0].elements.find((e) => e.text === '组内方块')
    expect(el).toBeTruthy()
    // 子坐标 10%/10%，组缩放 0.5 → 幻灯片 5%/5%
    expect(Math.abs(el!.xPct - 5)).toBeLessThan(0.5)
    expect(Math.abs(el!.yPct - 5)).toBeLessThan(0.5)
    expect(Math.abs(el!.wPct - 5)).toBeLessThan(0.5)
    expect(Math.abs(el!.hPct - 5)).toBeLessThan(0.5)
  })

  it('update_geometry 反变换写回子坐标系，重解析位置一致', async () => {
    const p = await buildGroupDeck()
    const deck = await parsePptxDeck(readFileSync(p), true)
    const el = deck.slides[0].elements[0]
    const res = await applyPptOperationsToFile(p, [
      {
        op: 'update_geometry',
        slideId: deck.slides[0].slideId,
        elementId: el.elementId,
        xPct: 20,
        yPct: 20,
        wPct: 10,
        hPct: 10
      }
    ])
    expect(res.ok).toBe(true)
    const after = await parsePptxDeck(readFileSync(p), true)
    const el2 = after.slides[0].elements.find((e) => e.elementId === el.elementId)!
    expect(Math.abs(el2.xPct - 20)).toBeLessThan(0.5)
    expect(Math.abs(el2.yPct - 20)).toBeLessThan(0.5)
    expect(Math.abs(el2.wPct - 10)).toBeLessThan(0.5)
    expect(Math.abs(el2.hPct - 10)).toBeLessThan(0.5)
  })
})
