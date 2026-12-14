/**
 * PPT 富内容解析：渐变填充、原生图表、SmartArt 与图片填充（从 pptParser 拆出，ADR #13）。
 */
import type JSZip from 'jszip'
import { findAllDesc, findChildren, findFirst, localTag, parseXml, type XmlNode } from './xmlMini'

export interface PptGradientStop {
  posPct: number
  colorHex: string
}

export interface PptGradientFill {
  /** OOXML 角度（度，顺时针自 x 轴）；渲染层换算成 CSS 角度 */
  angleDeg: number
  radial: boolean
  stops: PptGradientStop[]
}

export type PptChartType = 'bar' | 'line' | 'area' | 'pie' | 'scatter'

export interface PptChartSeries {
  name: string
  values: number[]
  /** 组合图里每个系列可以有自己的类型；缺省沿用图表类型 */
  type?: PptChartType
}

export interface PptChartModel {
  type: PptChartType
  categories: string[]
  series: PptChartSeries[]
  title?: string
  categoryAxisTitle?: string
  valueAxisTitle?: string
}

export interface PptDiagramShape {
  xPct: number
  yPct: number
  wPct: number
  hPct: number
  text: string
  fontSizePt?: number
  fillHex?: string
  strokeHex?: string
  kind: 'shape' | 'line'
}

export function parseColorFromNode(node: XmlNode | undefined, themeColors: Record<string, string>): string | undefined {
  if (!node) return undefined
  const srgb = findFirst(node, 'srgbClr')
  if (srgb?.attrs.val) return `#${srgb.attrs.val}`
  const scheme = findFirst(node, 'schemeClr')
  if (scheme?.attrs.val && themeColors[scheme.attrs.val]) {
    return themeColors[scheme.attrs.val]
  }
  return undefined
}

/**
 * 解析 `<a:gradFill>`。传入的是填充容器（spPr / bgPr），渐变必须是它的直接子节点——
 * 线条的 gradFill 嵌在 `<a:ln>` 里，不能被误当成形状填充。
 */
export function parseGradientFill(
  container: XmlNode | undefined,
  themeColors: Record<string, string>
): PptGradientFill | undefined {
  const grad = container ? findFirst(container, 'gradFill') : undefined
  if (!grad) return undefined
  const stops: PptGradientStop[] = []
  for (const gs of findAllDesc(grad, 'gs')) {
    const colorHex = parseColorFromNode(gs, themeColors)
    if (!colorHex) continue
    // gs/@pos 是千分之一百分比（0..100000）
    const posPct = Math.max(0, Math.min(100, Number(gs.attrs.pos ?? 0) / 1000))
    stops.push({ posPct: Number.isFinite(posPct) ? posPct : 0, colorHex })
  }
  if (stops.length < 2) return undefined
  stops.sort((a, b) => a.posPct - b.posPct)
  const lin = findFirst(grad, 'lin')
  const radial = Boolean(findFirst(grad, 'path'))
  const rawAngle = lin?.attrs.ang ? Number(lin.attrs.ang) / 60000 : 0
  return { angleDeg: Number.isFinite(rawAngle) ? rawAngle : 0, radial, stops }
}

const PLOT_TYPES: Array<[string, PptChartType]> = [
  ['barChart', 'bar'],
  ['bar3DChart', 'bar'],
  ['lineChart', 'line'],
  ['line3DChart', 'line'],
  ['areaChart', 'area'],
  ['area3DChart', 'area'],
  ['pieChart', 'pie'],
  ['pie3DChart', 'pie'],
  ['doughnutChart', 'pie'],
  ['ofPieChart', 'pie'],
  ['scatterChart', 'scatter']
]

/** 从 chartN.xml 读缓存数值（不依赖外部工作簿；PowerPoint 一定会写 strCache/numCache） */
export function parseChartModel(tree: XmlNode): PptChartModel | undefined {
  const plotArea = findAllDesc(tree, 'plotArea')[0]
  if (!plotArea) return undefined
  // 组合图：plotArea 下可以同时有 barChart + lineChart，每个 plot 的系列类型各自保留
  const plots: Array<{ node: XmlNode; type: PptChartType }> = []
  for (const child of plotArea.children) {
    const match = PLOT_TYPES.find(([tag]) => localTag(child.tag) === tag)
    if (match) plots.push({ node: child, type: match[1] })
  }
  if (plots.length === 0) return undefined

  const readPoints = (container: XmlNode | undefined): string[] => {
    if (!container) return []
    const cache =
      findAllDesc(container, 'strLit')[0] ??
      findAllDesc(container, 'numLit')[0] ??
      findAllDesc(container, 'strCache')[0] ??
      findAllDesc(container, 'numCache')[0]
    const pts = cache ? findAllDesc(cache, 'pt') : findAllDesc(container, 'pt')
    return pts
      .map((pt, i) => ({ idx: Number(pt.attrs.idx ?? i), v: findFirst(pt, 'v')?.text ?? '' }))
      .sort((a, b) => a.idx - b.idx)
      .map((p) => p.v)
  }

  const series: PptChartSeries[] = []
  let categories: string[] = []
  let seriesIndex = 0
  for (const plot of plots) {
    for (const ser of findChildren(plot.node, 'ser')) {
      if (categories.length === 0) categories = readPoints(findFirst(ser, 'cat'))
      const tx = findFirst(ser, 'tx')
      const name = tx ? findAllDesc(tx, 'v')[0]?.text?.trim() : ''
      const raw = readPoints(findFirst(ser, plot.type === 'scatter' ? 'yVal' : 'val'))
      series.push({
        name: name || `系列 ${seriesIndex + 1}`,
        values: raw.map((v) => {
          const n = Number(v)
          return Number.isFinite(n) ? n : 0
        }),
        ...(plot.type !== plots[0].type ? { type: plot.type } : {})
      })
      seriesIndex += 1
    }
  }
  if (series.length === 0) return undefined
  const len = Math.max(...series.map((s) => s.values.length))
  if (len === 0) return undefined
  if (categories.length === 0) categories = Array.from({ length: len }, (_, i) => String(i + 1))

  const chartNode = findAllDesc(tree, 'chart')[0]
  const catAx = findAllDesc(plotArea, 'catAx')[0]
  const valAx = findAllDesc(plotArea, 'valAx')[0]
  return {
    type: plots[0].type,
    categories,
    series,
    ...(richText(findFirst(chartNode, 'title')) ? { title: richText(findFirst(chartNode, 'title')) } : {}),
    ...(richText(findFirst(catAx, 'title')) ? { categoryAxisTitle: richText(findFirst(catAx, 'title')) } : {}),
    ...(richText(findFirst(valAx, 'title')) ? { valueAxisTitle: richText(findFirst(valAx, 'title')) } : {})
  }
}

/** 取标题/富文本节点里的纯文字（a:t 拼接） */
function richText(node: XmlNode | undefined): string | undefined {
  if (!node) return undefined
  const text = findAllDesc(node, 't')
    .map((t) => t.text)
    .join('')
    .trim()
  return text || undefined
}

/**
 * SmartArt 只取节点文字，按出现顺序去重（drawing 缺失时的兜底）。
 * 按 dgm:pt 节点拼：同一节点内多个 a:r run 拼接、多个 a:p 段落以空格连接，
 * 避免「目」「标」这类拆开的 run 被当成两个节点；无 pt 结构时退回逐 a:t。
 */
export function parseDiagramItems(tree: XmlNode): string[] {
  const seen = new Set<string>()
  const items: string[] = []
  const push = (raw: string): boolean => {
    const text = raw.replace(/\s+/g, ' ').trim()
    if (!text || seen.has(text)) return items.length < 40
    seen.add(text)
    items.push(text)
    return items.length < 40
  }
  const points = findAllDesc(tree, 'pt')
  if (points.length > 0) {
    for (const point of points) {
      const paragraphs = findAllDesc(point, 'p').map((paragraph) =>
        findAllDesc(paragraph, 't')
          .map((t) => t.text)
          .join('')
      )
      const text =
        paragraphs.filter((paragraph) => paragraph.trim()).join(' ') ||
        findAllDesc(point, 't')
          .map((t) => t.text)
          .join('')
      if (!push(text)) break
    }
    return items
  }
  for (const t of findAllDesc(tree, 't')) {
    if (!push(t.text)) break
  }
  return items
}

interface DiagramXform {
  ox: number
  oy: number
  sx: number
  sy: number
}

const pct = (value: number, min = 0): number => Math.max(min, Math.min(100, value))

/**
 * SmartArt 的渲染结果缓存在 drawing1.xml（`data1.xml` 的 `dsp:dataModelExt@relId` 指向它）。
 * 直接按缓存形状还原位置/填充/文字，比从 data1 重新跑版式引擎可靠得多。
 */
export function parseDiagramDrawing(
  tree: XmlNode,
  themeColors: Record<string, string>
): PptDiagramShape[] {
  const spTree = findAllDesc(tree, 'spTree')[0]
  if (!spTree) return []
  const rootXfrm = findFirst(findFirst(spTree, 'grpSpPr'), 'xfrm')
  const rootChOff = findFirst(rootXfrm, 'chOff')
  const rootChExt = findFirst(rootXfrm, 'chExt')

  const raw: Array<{
    x: number
    y: number
    w: number
    h: number
    text: string
    fontSizePt?: number
    fillHex?: string
    strokeHex?: string
    kind: 'shape' | 'line'
  }> = []

  const visit = (nodes: XmlNode[], t: DiagramXform): void => {
    for (const node of nodes) {
      const tag = localTag(node.tag)
      if (tag === 'grpSp') {
        const gx = findFirst(findFirst(node, 'grpSpPr'), 'xfrm')
        const off = findFirst(gx, 'off')
        const ext = findFirst(gx, 'ext')
        const chOff = findFirst(gx, 'chOff')
        const chExt = findFirst(gx, 'chExt')
        let next = t
        if (off && ext && chOff && chExt) {
          const cw = Number(chExt.attrs.cx) || 1
          const ch = Number(chExt.attrs.cy) || 1
          next = {
            ox: t.ox + (Number(off.attrs.x ?? 0) - Number(chOff.attrs.x ?? 0)) * t.sx,
            oy: t.oy + (Number(off.attrs.y ?? 0) - Number(chOff.attrs.y ?? 0)) * t.sy,
            sx: t.sx * ((Number(ext.attrs.cx) || 0) / cw),
            sy: t.sy * ((Number(ext.attrs.cy) || 0) / ch)
          }
        }
        visit(node.children, next)
        continue
      }
      if (tag !== 'sp' && tag !== 'cxnSp') continue
      const spPr = findFirst(node, 'spPr')
      const xfrm = findFirst(spPr, 'xfrm')
      const off = findFirst(xfrm, 'off')
      const ext = findFirst(xfrm, 'ext')
      if (!off || !ext) continue
      const prst = findFirst(spPr, 'prstGeom')?.attrs.prst ?? ''
      const isLine = tag === 'cxnSp' || /line|connector/i.test(prst)
      const w = (Number(ext.attrs.cx) || 0) * t.sx
      const h = (Number(ext.attrs.cy) || 0) * t.sy
      // 水平/垂直连接线的另一个维度就是 0，不能按形状的尺寸条件过滤掉
      if (isLine ? w <= 0 && h <= 0 : w <= 0 || h <= 0) continue
      const txBody = findFirst(node, 'txBody')
      const text = txBody
        ? findAllDesc(txBody, 't')
            .map((x) => x.text)
            .join('')
            .trim()
        : ''
      const sz = findAllDesc(txBody, 'rPr')[0]?.attrs.sz
      const fillHex = parseColorFromNode(findFirst(spPr, 'solidFill'), themeColors)
      const strokeHex = parseColorFromNode(findFirst(findFirst(spPr, 'ln'), 'solidFill'), themeColors)
      raw.push({
        x: t.ox + Number(off.attrs.x ?? 0) * t.sx,
        y: t.oy + Number(off.attrs.y ?? 0) * t.sy,
        w,
        h,
        text,
        ...(sz ? { fontSizePt: Number(sz) / 100 } : {}),
        ...(fillHex ? { fillHex } : {}),
        ...(strokeHex ? { strokeHex } : {}),
        kind: isLine ? 'line' : 'shape'
      })
    }
  }
  visit(spTree.children, { ox: 0, oy: 0, sx: 1, sy: 1 })
  if (raw.length === 0) return []

  let cx = rootChOff ? Number(rootChOff.attrs.x ?? 0) : Math.min(...raw.map((r) => r.x))
  let cy = rootChOff ? Number(rootChOff.attrs.y ?? 0) : Math.min(...raw.map((r) => r.y))
  let cw = rootChExt ? Number(rootChExt.attrs.cx ?? 0) : 0
  let ch = rootChExt ? Number(rootChExt.attrs.cy ?? 0) : 0
  if (!(cw > 0) || !(ch > 0)) {
    cx = Math.min(...raw.map((r) => r.x))
    cy = Math.min(...raw.map((r) => r.y))
    cw = Math.max(...raw.map((r) => r.x + r.w)) - cx || 1
    ch = Math.max(...raw.map((r) => r.y + r.h)) - cy || 1
  }
  return raw.map((r) => ({
    xPct: pct(((r.x - cx) / cw) * 100),
    yPct: pct(((r.y - cy) / ch) * 100),
    wPct: pct((r.w / cw) * 100, 0.5),
    hPct: pct((r.h / ch) * 100, 0.5),
    text: r.text,
    ...(r.fontSizePt ? { fontSizePt: r.fontSizePt } : {}),
    ...(r.fillHex ? { fillHex: r.fillHex } : {}),
    ...(r.strokeHex ? { strokeHex: r.strokeHex } : {}),
    kind: r.kind
  }))
}

/** 把 OOXML 相对路径（可能含 ../）解析成包内绝对路径 */
function resolveRelTarget(baseDir: string, target: string): string {
  if (target.startsWith('/')) return target.replace(/^\/+/, '')
  const out: string[] = []
  for (const part of `${baseDir}/${target}`.split('/')) {
    if (!part || part === '.') continue
    if (part === '..') out.pop()
    else out.push(part)
  }
  return out.join('/')
}

/** 从 data1.xml 找到并读取 SmartArt 的 drawing 缓存（缺失时返回 undefined，退回文字列表） */
export async function resolveDiagramDrawing(
  dataTree: XmlNode,
  dataTarget: string,
  relMap: Map<string, { type: string; target: string }>,
  zip: JSZip
): Promise<XmlNode | undefined> {
  const relId = findAllDesc(dataTree, 'dataModelExt')[0]?.attrs.relId
  if (!relId) return undefined
  const fromSlide = relMap.get(relId)
  let target = fromSlide?.type.endsWith('/diagramDrawing') ? fromSlide.target : undefined
  if (!target) {
    const base = dataTarget.split('/').pop() ?? ''
    const relsFile = zip.file(`ppt/diagrams/_rels/${base}.rels`)
    if (relsFile) {
      const relsTree = parseXml(await relsFile.async('string'))
      const rel = findAllDesc(relsTree, 'Relationship').find(
        (r) => r.attrs.Id === relId && (r.attrs.Type ?? '').endsWith('/diagramDrawing')
      )
      if (rel?.attrs.Target) {
        target = resolveRelTarget(dataTarget.replace(/\/[^/]+$/, ''), rel.attrs.Target)
      }
    }
  }
  if (!target) return undefined
  const file = zip.file(target)
  return file ? parseXml(await file.async('string')) : undefined
}

/** 填充为图片（`<a:blipFill>`）时，把引用媒体读成 data URL；容器需是 spPr / bgPr */
export async function resolveFillImage(
  container: XmlNode | undefined,
  relMap: Map<string, { type: string; target: string }>,
  zip: JSZip,
  includeImages: boolean
): Promise<string | undefined> {
  if (!includeImages || !container) return undefined
  const blipFill = findFirst(container, 'blipFill')
  if (!blipFill) return undefined
  const rEmbed = findAllDesc(blipFill, 'blip')[0]?.attrs['r:embed']
  if (!rEmbed || !relMap.has(rEmbed)) return undefined
  const mediaPath = relMap.get(rEmbed)!.target
  const mediaFile = zip.file(mediaPath)
  if (!mediaFile) return undefined
  const b64 = await mediaFile.async('base64')
  const ext = mediaPath.split('.').pop()?.toLowerCase() ?? 'png'
  const mime = ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg' : `image/${ext}`
  return `data:${mime};base64,${b64}`
}
