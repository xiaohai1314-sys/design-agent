/**
 * PPT 富内容解析：渐变填充、原生图表、SmartArt 与图片填充（从 pptParser 拆出，ADR #13）。
 */
import type JSZip from 'jszip'
import { findAllDesc, findChildren, findFirst, type XmlNode } from './xmlMini'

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

export interface PptChartSeries {
  name: string
  values: number[]
}

export interface PptChartModel {
  type: 'bar' | 'line' | 'area' | 'pie' | 'scatter'
  categories: string[]
  series: PptChartSeries[]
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

/** 从 chartN.xml 读缓存数值（不依赖外部工作簿；PowerPoint 一定会写 strCache/numCache） */
export function parseChartModel(tree: XmlNode): PptChartModel | undefined {
  const plots: Array<[string, PptChartModel['type']]> = [
    ['barChart', 'bar'],
    ['lineChart', 'line'],
    ['areaChart', 'area'],
    ['pieChart', 'pie'],
    ['doughnutChart', 'pie'],
    ['scatterChart', 'scatter']
  ]
  let plot: XmlNode | undefined
  let type: PptChartModel['type'] = 'bar'
  for (const [tag, t] of plots) {
    const found = findAllDesc(tree, tag)[0]
    if (found) {
      plot = found
      type = t
      break
    }
  }
  if (!plot) return undefined
  const seriesNodes = findChildren(plot, 'ser')
  if (seriesNodes.length === 0) return undefined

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
  for (const [si, ser] of seriesNodes.entries()) {
    if (si === 0) categories = readPoints(findFirst(ser, 'cat'))
    const tx = findFirst(ser, 'tx')
    const name = tx ? findAllDesc(tx, 'v')[0]?.text?.trim() : ''
    const raw = readPoints(findFirst(ser, type === 'scatter' ? 'yVal' : 'val'))
    series.push({
      name: name || `系列 ${si + 1}`,
      values: raw.map((v) => {
        const n = Number(v)
        return Number.isFinite(n) ? n : 0
      })
    })
  }
  if (series.length === 0) return undefined
  const len = Math.max(...series.map((s) => s.values.length))
  if (len === 0) return undefined
  if (categories.length === 0) categories = Array.from({ length: len }, (_, i) => String(i + 1))
  return { type, categories, series }
}

/** SmartArt 只取节点文字，按出现顺序去重 */
export function parseDiagramItems(tree: XmlNode): string[] {
  const seen = new Set<string>()
  const items: string[] = []
  for (const t of findAllDesc(tree, 't')) {
    const text = t.text.trim()
    if (!text || seen.has(text)) continue
    seen.add(text)
    items.push(text)
    if (items.length >= 40) break
  }
  return items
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
