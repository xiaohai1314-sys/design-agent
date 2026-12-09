import JSZip from 'jszip'
import { findAllDesc, findChildren, findFirst, localTag, parseXml, type XmlNode } from './xmlMini'
import {
  parseChartModel,
  parseColorFromNode,
  parseDiagramDrawing,
  parseDiagramItems,
  parseGradientFill,
  resolveDiagramDrawing,
  resolveFillImage,
  type PptChartModel,
  type PptDiagramShape,
  type PptGradientFill
} from './pptRichContent'

export { parseChartModel, parseDiagramItems, parseGradientFill } from './pptRichContent'
export type {
  PptChartModel,
  PptChartSeries,
  PptChartType,
  PptDiagramShape,
  PptGradientFill,
  PptGradientStop
} from './pptRichContent'

export interface PptParagraphRun {
  text: string
  fontSizePt?: number
  colorHex?: string
  bold?: boolean
}

export interface PptParagraph {
  align?: 'left' | 'center' | 'right'
  text: string
  runs: PptParagraphRun[]
}


export interface PptElementModel {
  elementId: string
  shapeXmlId: string
  name: string
  kind: 'text' | 'image' | 'shape' | 'table' | 'chart' | 'diagram'
  xPct: number
  yPct: number
  wPct: number
  hPct: number
  fillHex?: string
  fillGradient?: PptGradientFill
  fillImageDataUrl?: string
  strokeHex?: string
  text: string
  paragraphs: PptParagraph[]
  imageDataUrl?: string
  tableRows?: string[][]
  chart?: PptChartModel
  /** SmartArt 的 drawing 缓存形状；缺失时退回 diagramItems 文字列表 */
  diagramShapes?: PptDiagramShape[]
  /** SmartArt 只做文字兜底：版式引擎过于复杂，先保证节点文字不丢 */
  diagramItems?: string[]
  /** 元素在幻灯片上的有效旋转角（组合旋转 + 自身 rot），渲染层按此旋转 */
  rotationDeg?: number
}

export interface PptSlideModel {
  slideId: string
  index: number
  slideXmlPath: string
  backgroundHex?: string
  backgroundGradient?: PptGradientFill
  backgroundImageDataUrl?: string
  noteText?: string
  elements: PptElementModel[]
}

export interface PptDeckModel {
  slideWidthEmu: number
  slideHeightEmu: number
  aspectRatio: number
  slides: PptSlideModel[]
}

const DEFAULT_W = 12192000 // 16:9 13.333 in
const DEFAULT_H = 6858000


function parseThemeColors(xml: string): Record<string, string> {
  const map: Record<string, string> = {
    dk1: '#18181b',
    lt1: '#ffffff',
    dk2: '#27272a',
    lt2: '#f4f4f5',
    accent1: '#2563eb',
    accent2: '#ea580c',
    accent3: '#16a34a',
    accent4: '#9333ea',
    accent5: '#0891b2',
    accent6: '#ca8a04',
    tx1: '#18181b',
    bg1: '#ffffff'
  }
  const tree = parseXml(xml)
  const clrScheme = findAllDesc(tree, 'clrScheme')[0]
  if (!clrScheme) return map
  for (const child of clrScheme.children) {
    const k = localTag(child.tag)
    const srgb = findFirst(child, 'srgbClr')
    const sys = findFirst(child, 'sysClr')
    if (srgb?.attrs.val) map[k] = `#${srgb.attrs.val}`
    else if (sys?.attrs.lastClr) map[k] = `#${sys.attrs.lastClr}`
  }
  map.tx1 = map.dk1
  map.tx2 = map.dk2
  map.bg1 = map.lt1
  map.bg2 = map.lt2
  return map
}

function parseXfrmBox(
  spPr: XmlNode | undefined,
  slideW: number,
  slideH: number
): { xPct: number; yPct: number; wPct: number; hPct: number } {
  const xfrm = findFirst(spPr, 'xfrm')
  const off = findFirst(xfrm, 'off')
  const ext = findFirst(xfrm, 'ext')
  const x = Number(off?.attrs.x ?? 0)
  const y = Number(off?.attrs.y ?? 0)
  const cx = Number(ext?.attrs.cx ?? 0)
  const cy = Number(ext?.attrs.cy ?? 0)
  return {
    xPct: Math.max(0, Math.min(100, (x / slideW) * 100)),
    yPct: Math.max(0, Math.min(100, (y / slideH) * 100)),
    wPct: Math.max(1, Math.min(100, (cx / slideW) * 100 || 12)),
    hPct: Math.max(1, Math.min(100, (cy / slideH) * 100 || 8))
  }
}

/**
 * 组合形状（`<p:grpSp>`）的坐标变换：组内子形状的 xfrm 是「子坐标系」坐标，
 * 需经组自身的 off/ext/chOff/chExt 映射回幻灯片坐标，否则组内元素会错位。
 * 用 2×3 仿射矩阵表示（x' = a·x + c·y + e，y' = b·x + d·y + f），
 * 支持嵌套组合（父变换先于子变换）以及组合的 rot / flipH / flipV——
 * 真实 PPT 里组合被旋转过的情况并不少见，只做平移+缩放会把内容画歪。
 */
interface GroupXform {
  a: number
  b: number
  c: number
  d: number
  e: number
  f: number
}

const IDENTITY_GROUP: GroupXform = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }

/** 矩阵相乘：先应用 inner，再应用 outer */
function multiplyXform(outer: GroupXform, inner: GroupXform): GroupXform {
  return {
    a: outer.a * inner.a + outer.c * inner.b,
    b: outer.b * inner.a + outer.d * inner.b,
    c: outer.a * inner.c + outer.c * inner.d,
    d: outer.b * inner.c + outer.d * inner.d,
    e: outer.a * inner.e + outer.c * inner.f + outer.e,
    f: outer.b * inner.e + outer.d * inner.f + outer.f
  }
}

function applyXformToPoint(t: GroupXform, x: number, y: number): { x: number; y: number } {
  return { x: t.a * x + t.c * y + t.e, y: t.b * x + t.d * y + t.f }
}

/** 由 xfrm 构造矩阵：缩放 → 绕自身中心旋转 → 平移到 off */
function readGroupXform(grpSpPr: XmlNode | undefined): GroupXform | null {
  const xfrm = findFirst(grpSpPr, 'xfrm')
  if (!xfrm) return null
  const off = findFirst(xfrm, 'off')
  const ext = findFirst(xfrm, 'ext')
  const chOff = findFirst(xfrm, 'chOff')
  const chExt = findFirst(xfrm, 'chExt')
  const offX = Number(off?.attrs.x ?? 0)
  const offY = Number(off?.attrs.y ?? 0)
  const cx = Number(ext?.attrs.cx ?? 0)
  const cy = Number(ext?.attrs.cy ?? 0)
  const chOffX = Number(chOff?.attrs.x ?? 0)
  const chOffY = Number(chOff?.attrs.y ?? 0)
  const chCx = Number(chExt?.attrs.cx ?? 0)
  const chCy = Number(chExt?.attrs.cy ?? 0)

  const flipH = xfrm.attrs.flipH === '1'
  const flipV = xfrm.attrs.flipV === '1'
  const sx = (chCx > 0 && cx > 0 ? cx / chCx : 1) * (flipH ? -1 : 1)
  const sy = (chCy > 0 && cy > 0 ? cy / chCy : 1) * (flipV ? -1 : 1)
  const rot = xfrm.attrs.rot ? (Number(xfrm.attrs.rot) / 60000) * (Math.PI / 180) : 0

  // 语义：子坐标系以 chOff+chExt/2 为中心，缩放/翻转后绕组中心旋转，再落到 off+ext/2
  // M = T(off + ext/2) · R(rot) · S · T(-(chOff + chExt/2))
  const childCenterX = chOffX + chCx / 2
  const childCenterY = chOffY + chCy / 2
  const cos = Math.cos(rot)
  const sin = Math.sin(rot)
  let m: GroupXform = { a: 1, b: 0, c: 0, d: 1, e: offX + cx / 2, f: offY + cy / 2 }
  m = multiplyXform(m, { a: cos, b: sin, c: -sin, d: cos, e: 0, f: 0 })
  m = multiplyXform(m, { a: sx, b: 0, c: 0, d: sy, e: 0, f: 0 })
  m = multiplyXform(m, { a: 1, b: 0, c: 0, d: 1, e: -childCenterX, f: -childCenterY })
  return m
}

function composeGroupXform(parent: GroupXform, child: GroupXform): GroupXform {
  return multiplyXform(parent, child)
}

function isIdentityXform(t: GroupXform): boolean {
  return t.a === 1 && t.b === 0 && t.c === 0 && t.d === 1 && t.e === 0 && t.f === 0
}

/** 矩阵里的旋转角（度）与镜像标记，供渲染层套 CSS transform */
function xformRotationDeg(t: GroupXform): number {
  return (Math.atan2(t.b, t.a) * 180) / Math.PI
}

function xformIsFlipped(t: GroupXform): boolean {
  return t.a * t.d - t.b * t.c < 0
}

export interface PlaceholderTextStyle {
  sizePt?: number
  colorHex?: string
  bold?: boolean
}

/** 占位符继承：slide 里的占位符通常不带 xfrm，位置/尺寸来自 layout，再回退 master */
interface PlaceholderBoxEmu {
  x: number
  y: number
  cx: number
  cy: number
  /** 该占位符声明的文字样式（lstStyle/defRPr 或首个 rPr） */
  style?: PlaceholderTextStyle
}

/**
 * 从占位符里读文字样式：优先 defRPr（lstStyle 里声明的级别默认），再退 rPr。
 * 母版标题常写成 <a:lvl1pPr><a:defRPr sz="4400" b="1">，正文占位符也走同一套。
 */
export function readPlaceholderTextStyle(
  node: XmlNode,
  themeColors: Record<string, string>
): PlaceholderTextStyle | null {
  for (const tag of ['defRPr', 'rPr']) {
    for (const rPr of findAllDesc(node, tag)) {
      const style = styleFromRPr(rPr, themeColors)
      if (style) return style
    }
  }
  return null
}

/** 从单个 rPr/defRPr 节点取字号、颜色、加粗；三个都没写则返回 null */
function styleFromRPr(rPr: XmlNode, themeColors: Record<string, string>): PlaceholderTextStyle | null {
  const sz = rPr.attrs.sz ? Number(rPr.attrs.sz) : undefined
  const color = parseColorFromNode(findFirst(rPr, 'solidFill'), themeColors)
  const bold = rPr.attrs.b === '1' ? true : rPr.attrs.b === '0' ? false : undefined
  if (!sz && !color && bold === undefined) return null
  return {
    ...(sz && Number.isFinite(sz) ? { sizePt: Math.round(sz / 100) } : {}),
    ...(color ? { colorHex: color } : {}),
    ...(bold !== undefined ? { bold } : {})
  }
}

/**
 * 母版的 <p:txStyles>：真实 PPT 里标题/正文的默认字号几乎都写在这里
 * （titleStyle sz="4400"、bodyStyle sz="3200"），而不是写在版式占位符上。
 */
export interface MasterTextStyles {
  title?: PlaceholderTextStyle
  body?: PlaceholderTextStyle
  other?: PlaceholderTextStyle
}

export function readMasterTextStyles(
  tree: XmlNode,
  themeColors: Record<string, string>
): MasterTextStyles {
  const pick = (tag: string): PlaceholderTextStyle | undefined => {
    const node = findAllDesc(tree, tag)[0]
    if (!node) return undefined
    const lvl1 = findFirst(node, 'lvl1pPr') ?? node
    const def = findFirst(lvl1, 'defRPr')
    return def ? (styleFromRPr(def, themeColors) ?? undefined) : undefined
  }
  return {
    ...(pick('titleStyle') ? { title: pick('titleStyle') } : {}),
    ...(pick('bodyStyle') ? { body: pick('bodyStyle') } : {}),
    ...(pick('otherStyle') ? { other: pick('otherStyle') } : {})
  }
}

/** 占位符按 type 挑母版样式；只有 idx 没有 type 的按正文处理（PPT 默认行为） */
export function pickMasterStyle(
  ph: XmlNode | undefined,
  styles: MasterTextStyles
): PlaceholderTextStyle | undefined {
  const type = ph?.attrs.type ?? ''
  if (type === 'title' || type === 'ctrTitle') return styles.title ?? styles.other
  if (type === 'body' || type === 'subTitle' || type === 'obj' || type === '') {
    return styles.body ?? styles.other
  }
  return styles.other ?? styles.body
}

/** 占位符标记节点：<p:ph> 位于 nvSpPr/nvPicPr → nvPr → ph，必须递归找（findFirst 只看直接子节点） */
function findPlaceholder(node: XmlNode, nvTag: string): XmlNode | undefined {
  return findAllDesc(findFirst(node, nvTag), 'ph')[0]
}

function placeholderKey(ph: XmlNode): string {
  return ph.attrs.idx ?? ph.attrs.type ?? 'body'
}

function collectPlaceholders(
  tree: XmlNode,
  out: Map<string, PlaceholderBoxEmu>,
  themeColors: Record<string, string>
): void {
  const spTree = findAllDesc(tree, 'spTree')[0]
  if (!spTree) return
  const walk = (nodes: XmlNode[]): void => {
    for (const node of nodes) {
      const tag = localTag(node.tag)
      if (tag === 'grpSp') {
        walk(node.children)
        continue
      }
      if (tag !== 'sp' && tag !== 'pic') continue
      const nvTag = tag === 'sp' ? 'nvSpPr' : 'nvPicPr'
      const ph = findPlaceholder(node, nvTag)
      if (!ph) continue
      const key = placeholderKey(ph)
      if (out.has(key)) continue
      const xfrm = findFirst(findFirst(node, 'spPr'), 'xfrm')
      const off = findFirst(xfrm, 'off')
      const ext = findFirst(xfrm, 'ext')
      const style = readPlaceholderTextStyle(node, themeColors)
      // 版式里的占位符常常连 xfrm 都不写（尺寸再往母版继承），
      // 这类条目位置信息为空，但文字样式必须留下
      if (!off || !ext) {
        if (style) {
          out.set(key, { x: 0, y: 0, cx: 0, cy: 0, style })
        }
        continue
      }
      out.set(key, {
        x: Number(off.attrs.x ?? 0),
        y: Number(off.attrs.y ?? 0),
        cx: Number(ext.attrs.cx ?? 0),
        cy: Number(ext.attrs.cy ?? 0),
        ...(style ? { style } : {})
      })
    }
  }
  walk(spTree.children)
}

function boxFromEmu(
  box: PlaceholderBoxEmu | undefined,
  slideW: number,
  slideH: number
): { xPct: number; yPct: number; wPct: number; hPct: number } | null {
  if (!box || box.cx <= 0 || box.cy <= 0) return null
  return {
    xPct: Math.max(0, Math.min(100, (box.x / slideW) * 100)),
    yPct: Math.max(0, Math.min(100, (box.y / slideH) * 100)),
    wPct: Math.max(1, Math.min(100, (box.cx / slideW) * 100)),
    hPct: Math.max(1, Math.min(100, (box.cy / slideH) * 100))
  }
}

/** spPr 里是否自带完整 xfrm（off + ext）；缺失时走版式占位符继承 */
function hasExplicitXfrm(spPr: XmlNode | undefined): boolean {
  const xfrm = findFirst(spPr, 'xfrm')
  return Boolean(findFirst(xfrm, 'off') && findFirst(xfrm, 'ext'))
}

/** 把组内子坐标系的百分比框映射回幻灯片百分比框 */

function applyGroupXformToBox(
  box: { xPct: number; yPct: number; wPct: number; hPct: number },
  t: GroupXform,
  slideW: number,
  slideH: number
): { xPct: number; yPct: number; wPct: number; hPct: number; rotationDeg: number } {
  if (isIdentityXform(t)) return { ...box, rotationDeg: 0 }
  const xEmu = (box.xPct / 100) * slideW
  const yEmu = (box.yPct / 100) * slideH
  const wEmu = (box.wPct / 100) * slideW
  const hEmu = (box.hPct / 100) * slideH
  // 变换中心点、按矩阵的缩放幅值缩放尺寸、把旋转角交给渲染层——
  // 直接对四角取包围盒会让旋转过的元素被二次放大
  const center = applyXformToPoint(t, xEmu + wEmu / 2, yEmu + hEmu / 2)
  const w = wEmu * Math.hypot(t.a, t.b)
  const h = hEmu * Math.hypot(t.c, t.d)
  const x = center.x - w / 2
  const y = center.y - h / 2
  return {
    xPct: Math.max(0, Math.min(100, (x / slideW) * 100)),
    yPct: Math.max(0, Math.min(100, (y / slideH) * 100)),
    wPct: Math.max(1, Math.min(100, (w / slideW) * 100)),
    hPct: Math.max(1, Math.min(100, (h / slideH) * 100)),
    rotationDeg: xformRotationDeg(t)
  }
}

/** 形状自身的 rot（60000 分之一度） */
function readShapeRotationDeg(spPr: XmlNode | undefined): number {
  const raw = findFirst(spPr, 'xfrm')?.attrs.rot
  if (!raw) return 0
  const deg = Number(raw) / 60000
  return Number.isFinite(deg) ? deg : 0
}

export function parseParagraphs(
  txBody: XmlNode | undefined,
  themeColors: Record<string, string>,
  inherited?: PlaceholderTextStyle
): PptParagraph[] {
  if (!txBody) return []
  const paras: PptParagraph[] = []
  for (const pNode of findChildren(txBody, 'p')) {
    const pPr = findFirst(pNode, 'pPr')
    const algn = pPr?.attrs.algn
    const align = algn === 'ctr' ? 'center' : algn === 'r' ? 'right' : 'left'
    const runs: PptParagraphRun[] = []
    for (const rNode of pNode.children) {
      const lTag = localTag(rNode.tag)
      if (lTag === 'r' || lTag === 'fld') {
        const rPr = findFirst(rNode, 'rPr')
        const tNode = findFirst(rNode, 't')
        const txt = tNode?.text ?? ''
        const szRaw = rPr?.attrs.sz ? Number(rPr.attrs.sz) : undefined
        const solidFill = findFirst(rPr, 'solidFill')
        // 显式写了就用显式的；没写才回退到 layout/master 的占位符样式
        const explicitBold = rPr?.attrs.b === '1' ? true : rPr?.attrs.b === '0' ? false : undefined
        runs.push({
          text: txt,
          fontSizePt: szRaw ? Math.round(szRaw / 100) : inherited?.sizePt,
          colorHex: parseColorFromNode(solidFill, themeColors) ?? inherited?.colorHex,
          bold: explicitBold ?? inherited?.bold ?? false
        })
      } else if (lTag === 'br') {
        runs.push({ text: '\n' })
      }
    }
    const text = runs.map((r) => r.text).join('')
    paras.push({ align, text, runs })
  }
  return paras
}


export async function parsePptxDeck(bytes: Uint8Array, includeImages = true): Promise<PptDeckModel> {
  const zip = await JSZip.loadAsync(bytes)

  let slideW = DEFAULT_W
  let slideH = DEFAULT_H
  const presFile = zip.file('ppt/presentation.xml')
  let orderedRelIds: string[] = []
  if (presFile) {
    const presTree = parseXml(await presFile.async('string'))
    const sldSz = findAllDesc(presTree, 'sldSz')[0]
    if (sldSz?.attrs.cx && sldSz?.attrs.cy) {
      slideW = Number(sldSz.attrs.cx) || DEFAULT_W
      slideH = Number(sldSz.attrs.cy) || DEFAULT_H
    }
    orderedRelIds = findAllDesc(presTree, 'sldId')
      .map((n) => n.attrs['r:id'] ?? '')
      .filter(Boolean)
  }

  let themeColors = parseThemeColors('')
  const themeFile = zip.file('ppt/theme/theme1.xml')
  if (themeFile) {
    themeColors = parseThemeColors(await themeFile.async('string'))
  }

  let slidePaths: string[] = []
  const presRelsFile = zip.file('ppt/_rels/presentation.xml.rels')
  if (presRelsFile && orderedRelIds.length > 0) {
    const relTree = parseXml(await presRelsFile.async('string'))
    const idToTarget = new Map<string, string>()
    for (const rel of findAllDesc(relTree, 'Relationship')) {
      if (rel.attrs.Id && rel.attrs.Target) {
        const clean = rel.attrs.Target.replace(/^\/+/, '').replace(/^ppt\//, '')
        idToTarget.set(rel.attrs.Id, `ppt/${clean}`)
      }
    }
    slidePaths = orderedRelIds.map((rid) => idToTarget.get(rid)).filter((p): p is string => Boolean(p))
  }

  if (slidePaths.length === 0) {
    slidePaths = Object.keys(zip.files)
      .filter((name) => /^ppt\/slides\/slide\d+\.xml$/i.test(name))
      .sort((a, b) => {
        const na = parseInt(/slide(\d+)\.xml/i.exec(a)?.[1] ?? '0', 10)
        const nb = parseInt(/slide(\d+)\.xml/i.exec(b)?.[1] ?? '0', 10)
        return na - nb
      })
  }

  const slides: PptSlideModel[] = []
  for (let i = 0; i < slidePaths.length; i++) {
    const slideXmlPath = slidePaths[i]
    const slideFile = zip.file(slideXmlPath)
    if (!slideFile) continue
    const slideNo = i + 1
    const slideId = `slide-${slideNo}`
    const tree = parseXml(await slideFile.async('string'))

    // 解析关系表（图片、备注）
    const baseFile = slideXmlPath.split('/').pop() ?? ''
    const relPath = `ppt/slides/_rels/${baseFile}.rels`
    const relMap = new Map<string, { type: string; target: string }>()
    let noteText: string | undefined
    const relFile = zip.file(relPath)
    if (relFile) {
      const relTree = parseXml(await relFile.async('string'))
      for (const rel of findAllDesc(relTree, 'Relationship')) {
        if (rel.attrs.Id && rel.attrs.Target) {
          const norm = rel.attrs.Target.replace(/^(\.\.\/)+/, 'ppt/').replace(/^\/+/, '')
          relMap.set(rel.attrs.Id, { type: rel.attrs.Type ?? '', target: norm })
          if ((rel.attrs.Type ?? '').endsWith('/notesSlide') && zip.file(norm)) {
            const notesTree = parseXml(await zip.file(norm)!.async('string'))
            const txts = findAllDesc(notesTree, 't')
              .map((t) => t.text.trim())
              .filter(Boolean)
            if (txts.length > 0) noteText = txts.join('\n')
          }
        }
      }
    }

    // 版式/母版继承：占位符在 slide 里通常不带 xfrm，位置/尺寸取自 layout，再回退 master；
    // 背景同理（slide 未设背景时继承 layout / master）
    const layoutPlaceholders = new Map<string, PlaceholderBoxEmu>()
    const masterPlaceholders = new Map<string, PlaceholderBoxEmu>()
    let layoutBg: string | undefined
    let masterBg: string | undefined
    let layoutBgGradient: PptGradientFill | undefined
    let masterBgGradient: PptGradientFill | undefined
    let masterTextStyles: MasterTextStyles = {}
    for (const rel of relMap.values()) {
      if (!rel.type.endsWith('/slideLayout') || !zip.file(rel.target)) continue
      const layoutTree = parseXml(await zip.file(rel.target)!.async('string'))
      const layoutBgNode = findAllDesc(layoutTree, 'bgPr')[0]
      layoutBg = parseColorFromNode(findFirst(layoutBgNode, 'solidFill'), themeColors)
      layoutBgGradient = parseGradientFill(layoutBgNode, themeColors)
      collectPlaceholders(layoutTree, layoutPlaceholders, themeColors)
      const layoutBase = rel.target.split('/').pop() ?? ''
      const layoutRelFile = zip.file(`ppt/slideLayouts/_rels/${layoutBase}.rels`)
      if (!layoutRelFile) continue
      const layoutRelTree = parseXml(await layoutRelFile.async('string'))
      for (const mrel of findAllDesc(layoutRelTree, 'Relationship')) {
        if (!(mrel.attrs.Type ?? '').endsWith('/slideMaster') || !mrel.attrs.Target) continue
        const masterPath = mrel.attrs.Target.replace(/^(\.\.\/)+/, 'ppt/').replace(/^\/+/, '')
        const masterFile = zip.file(masterPath)
        if (!masterFile) continue
        const masterTree = parseXml(await masterFile.async('string'))
        const masterBgNode = findAllDesc(masterTree, 'bgPr')[0]
        masterBg = parseColorFromNode(findFirst(masterBgNode, 'solidFill'), themeColors)
        masterBgGradient = parseGradientFill(masterBgNode, themeColors)
        masterTextStyles = readMasterTextStyles(masterTree, themeColors)
        collectPlaceholders(masterTree, masterPlaceholders, themeColors)
      }
    }

    const bgNode = findAllDesc(tree, 'bgPr')[0]
    const backgroundHex =
      parseColorFromNode(findFirst(bgNode, 'solidFill'), themeColors) ?? layoutBg ?? masterBg
    const backgroundGradient =
      parseGradientFill(bgNode, themeColors) ?? layoutBgGradient ?? masterBgGradient
    const backgroundImageDataUrl = await resolveFillImage(bgNode, relMap, zip, includeImages)

    const spTree = findAllDesc(tree, 'spTree')[0]
    const elements: PptElementModel[] = []

    // 形状框：自带 xfrm 直接用；占位符缺 xfrm 时按 layout → master 继承位置/尺寸
    const resolveBox = (
      node: XmlNode,
      nvTag: string,
      spPr: XmlNode | undefined,
      transform: GroupXform
    ): { xPct: number; yPct: number; wPct: number; hPct: number; rotationDeg: number } => {
      if (!hasExplicitXfrm(spPr)) {
        const ph = findPlaceholder(node, nvTag)
        if (ph) {
          const key = placeholderKey(ph)
          const inherited = boxFromEmu(
            layoutPlaceholders.get(key) ?? masterPlaceholders.get(key),
            slideW,
            slideH
          )
          if (inherited) return applyGroupXformToBox(inherited, transform, slideW, slideH)
        }
      }
      return applyGroupXformToBox(parseXfrmBox(spPr, slideW, slideH), transform, slideW, slideH)
    }

    const visitNodes = async (nodes: XmlNode[], transform: GroupXform): Promise<void> => {
      for (const node of nodes) {
        const tag = localTag(node.tag)
        if (tag === 'grpSp') {
          const childXform = readGroupXform(findFirst(node, 'grpSpPr'))
          await visitNodes(node.children, childXform ? composeGroupXform(transform, childXform) : transform)
          continue
        }
        if (tag === 'sp') {
          const cNvPr = findFirst(findFirst(node, 'nvSpPr'), 'cNvPr')
          const shapeXmlId = cNvPr?.attrs.id ?? String(elements.length + 1)
          const name = cNvPr?.attrs.name || `文本框 ${shapeXmlId}`
          const spPr = findFirst(node, 'spPr')
          const box = resolveBox(node, 'nvSpPr', spPr, transform)
          const totalRot = (((box.rotationDeg + readShapeRotationDeg(spPr)) % 360) + 360) % 360
          const fillHex = parseColorFromNode(findFirst(spPr, 'solidFill'), themeColors)
          const fillGradient = parseGradientFill(spPr, themeColors)
          const fillImageDataUrl = await resolveFillImage(spPr, relMap, zip, includeImages)
          const ln = findFirst(spPr, 'ln')
          const strokeHex = parseColorFromNode(findFirst(ln, 'solidFill'), themeColors)
          const phNode = findPlaceholder(node, 'nvSpPr')
          const inheritedStyle = phNode
            ? (layoutPlaceholders.get(placeholderKey(phNode))?.style ??
              masterPlaceholders.get(placeholderKey(phNode))?.style ??
              pickMasterStyle(phNode, masterTextStyles))
            : undefined
          const paragraphs = parseParagraphs(findFirst(node, 'txBody'), themeColors, inheritedStyle)
          const text = paragraphs.map((p) => p.text).join('\n').trim()
          if (!text && !fillHex && !fillGradient && !fillImageDataUrl && !strokeHex) continue
          elements.push({
            elementId: `${slideId}-el-${shapeXmlId}`,
            shapeXmlId,
            name,
            kind: text ? 'text' : 'shape',
            ...box,
            fillHex,
            ...(fillGradient ? { fillGradient } : {}),
            ...(fillImageDataUrl ? { fillImageDataUrl } : {}),
            strokeHex,
            text,
            paragraphs,
            ...(totalRot ? { rotationDeg: totalRot } : {})
          })
        } else if (tag === 'pic') {
          const cNvPr = findFirst(findFirst(node, 'nvPicPr'), 'cNvPr')
          const shapeXmlId = cNvPr?.attrs.id ?? String(elements.length + 1)
          const name = cNvPr?.attrs.name || `图片 ${shapeXmlId}`
          const spPr = findFirst(node, 'spPr')
          const box = resolveBox(node, 'nvPicPr', spPr, transform)
          const picRot = (((box.rotationDeg + readShapeRotationDeg(spPr)) % 360) + 360) % 360
          const blip = findAllDesc(findFirst(node, 'blipFill'), 'blip')[0]
          const rEmbed = blip?.attrs['r:embed']
          let imageDataUrl: string | undefined
          if (includeImages && rEmbed && relMap.has(rEmbed)) {
            const mediaPath = relMap.get(rEmbed)!.target
            const mediaFile = zip.file(mediaPath)
            if (mediaFile) {
              const b64 = await mediaFile.async('base64')
              const ext = mediaPath.split('.').pop()?.toLowerCase() ?? 'png'
              const mime = ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg' : `image/${ext}`
              imageDataUrl = `data:${mime};base64,${b64}`
            }
          }
          elements.push({
            elementId: `${slideId}-el-${shapeXmlId}`,
            shapeXmlId,
            name,
            kind: 'image',
            ...box,
            ...(picRot ? { rotationDeg: picRot } : {}),
            text: '',
            paragraphs: [],
            imageDataUrl
          })
        } else if (tag === 'graphicFrame') {
          const cNvPr = findFirst(findFirst(node, 'nvGraphicFramePr'), 'cNvPr')
          const shapeXmlId = cNvPr?.attrs.id ?? String(elements.length + 1)
          const xfrm = findFirst(node, 'xfrm')
          const off = findFirst(xfrm, 'off')
          const ext = findFirst(xfrm, 'ext')
          const tbl = findAllDesc(node, 'tbl')[0]
          const graphicData = findAllDesc(node, 'graphicData')[0]
          const uri = graphicData?.attrs.uri ?? ''
          const name =
            cNvPr?.attrs.name ||
            (uri.endsWith('/chart') ? '图表' : uri.endsWith('/diagram') ? 'SmartArt' : `表格 ${shapeXmlId}`)
          const frameBox = applyGroupXformToBox(
            {
              xPct: Math.max(0, Math.min(100, (Number(off?.attrs.x ?? 0) / slideW) * 100)),
              yPct: Math.max(0, Math.min(100, (Number(off?.attrs.y ?? 0) / slideH) * 100)),
              wPct: Math.max(5, Math.min(100, (Number(ext?.attrs.cx ?? 0) / slideW) * 100 || 50)),
              hPct: Math.max(5, Math.min(100, (Number(ext?.attrs.cy ?? 0) / slideH) * 100 || 30))
            },
            transform,
            slideW,
            slideH
          )
          if (tbl) {
            const rows: string[][] = []
            for (const tr of findChildren(tbl, 'tr')) {
              const cells: string[] = []
              for (const tc of findChildren(tr, 'tc')) {
                const cellTxt = findAllDesc(tc, 't')
                  .map((t) => t.text)
                  .join('')
                  .trim()
                cells.push(cellTxt)
              }
              rows.push(cells)
            }
            elements.push({
              elementId: `${slideId}-el-${shapeXmlId}`,
              shapeXmlId,
              name,
              kind: 'table',
              ...frameBox,
              text: rows.map((r) => r.join(' | ')).join('\n'),
              paragraphs: [],
              tableRows: rows
            })
          } else if (uri.endsWith('/chart')) {
            // 原生图表：读 chartN.xml 里的缓存数值，不依赖外部工作簿
            const rId = findAllDesc(node, 'chart')[0]?.attrs['r:id']
            const target = rId ? relMap.get(rId)?.target : undefined
            const chartFile = target ? zip.file(target) : undefined
            const chart = chartFile
              ? parseChartModel(parseXml(await chartFile.async('string')))
              : undefined
            elements.push({
              elementId: `${slideId}-el-${shapeXmlId}`,
              shapeXmlId,
              name,
              kind: 'chart',
              ...frameBox,
              text: '',
              paragraphs: [],
              ...(chart ? { chart } : {})
            })
          } else if (uri.endsWith('/diagram')) {
            // SmartArt：优先读 drawing1.xml 的渲染缓存，缺失时退回节点文字
            const rId = findAllDesc(node, 'relIds')[0]?.attrs['r:dm']
            const target = rId ? relMap.get(rId)?.target : undefined
            const dataFile = target ? zip.file(target) : undefined
            const dataTree = dataFile
              ? parseXml(await dataFile.async('string'))
              : undefined
            const items = dataTree ? parseDiagramItems(dataTree) : []
            const drawingTree =
              dataTree && target
                ? await resolveDiagramDrawing(dataTree, target, relMap, zip)
                : undefined
            const shapes = drawingTree ? parseDiagramDrawing(drawingTree, themeColors) : []
            elements.push({
              elementId: `${slideId}-el-${shapeXmlId}`,
              shapeXmlId,
              name,
              kind: 'diagram',
              ...frameBox,
              text: items.join('\n'),
              paragraphs: [],
              ...(items.length ? { diagramItems: items } : {}),
              ...(shapes.length ? { diagramShapes: shapes } : {})
            })
          }
        }
      }
    }

    if (spTree) {
      await visitNodes(spTree.children, IDENTITY_GROUP)
    }

    slides.push({
      slideId,
      index: slideNo,
      slideXmlPath,
      backgroundHex,
      ...(backgroundGradient ? { backgroundGradient } : {}),
      ...(backgroundImageDataUrl ? { backgroundImageDataUrl } : {}),
      noteText,
      elements
    })
  }

  return {
    slideWidthEmu: slideW,
    slideHeightEmu: slideH,
    aspectRatio: slideW / Math.max(1, slideH),
    slides
  }
}
