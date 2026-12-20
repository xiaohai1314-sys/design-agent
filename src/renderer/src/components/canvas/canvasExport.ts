import { normalizeGenerateMode, type GenerateMode } from '@shared/imageTaskPresets'
import {
  baseName,
  computeEdgeAnchors,
  getNodesBoundingBox,
  type CanvasEdge,
  type CanvasNode,
  type NoteTone
} from './canvasModel'

function loadImageElement(src: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image()
    img.onload = () => resolve(img)
    img.onerror = () => resolve(null)
    img.src = src
  })
}

/** 优先读取原图用于高清导出，失败时回退缩略图 */
async function loadHiResImage(path?: string): Promise<HTMLImageElement | null> {
  if (!path) return null
  try {
    const preview = await window.designAgent.files.readPreview(path)
    if (preview.kind === 'image' && preview.content) {
      const src = preview.content.startsWith('data:')
        ? preview.content
        : `data:${preview.mime || 'image/png'};base64,${preview.content}`
      const img = await loadImageElement(src)
      if (img) return img
    }
  } catch {
    // 回退缩略图
  }
  try {
    const thumb = await window.designAgent.files.readThumb(path)
    if (thumb.ok && thumb.dataUrl) return await loadImageElement(thumb.dataUrl)
  } catch {
    // 忽略
  }
  return null
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
): void {
  const radius = Math.min(r, w / 2, h / 2)
  ctx.beginPath()
  ctx.moveTo(x + radius, y)
  ctx.arcTo(x + w, y, x + w, y + h, radius)
  ctx.arcTo(x + w, y + h, x, y + h, radius)
  ctx.arcTo(x, y + h, x, y, radius)
  ctx.arcTo(x, y, x + w, y, radius)
  ctx.closePath()
}

function drawCoverImage(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement,
  x: number,
  y: number,
  w: number,
  h: number
): void {
  const ir = img.naturalWidth / Math.max(1, img.naturalHeight)
  const tr = w / Math.max(1, h)
  let sx = 0
  let sy = 0
  let sw = img.naturalWidth
  let sh = img.naturalHeight
  if (ir > tr) {
    sw = img.naturalHeight * tr
    sx = (img.naturalWidth - sw) / 2
  } else {
    sh = img.naturalWidth / tr
    sy = (img.naturalHeight - sh) / 2
  }
  ctx.drawImage(img, sx, sy, sw, sh, x, y, w, h)
}

function wrapTextLines(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const lines: string[] = []
  for (const para of text.split(/\r?\n/)) {
    if (!para) {
      lines.push('')
      continue
    }
    let current = ''
    for (const ch of para) {
      if (ctx.measureText(current + ch).width > maxWidth && current) {
        lines.push(current)
        current = ch
      } else {
        current += ch
      }
    }
    if (current) lines.push(current)
  }
  return lines
}

function notePalette(tone: NoteTone | undefined, dark: boolean): { bg: string; header: string; border: string } {
  if (dark) {
    switch (tone) {
      case 'teal':
        return { bg: '#162c33', header: '#93d5e5', border: '#2a5664' }
      case 'sage':
        return { bg: '#182b24', header: '#96dfb9', border: '#2c5444' }
      case 'paper':
        return { bg: '#20292f', header: '#d3dee5', border: '#33424c' }
      default:
        return { bg: '#2f2718', header: '#fcd34d', border: '#5c4620' }
    }
  }
  switch (tone) {
    case 'teal':
      return { bg: '#edf7f9', header: '#154454', border: '#bdd6dd' }
    case 'sage':
      return { bg: '#eef7f1', header: '#1d573a', border: '#bddcc9' }
    case 'paper':
      return { bg: '#ffffff', header: '#3f464e', border: '#ddd9d0' }
    default:
      return { bg: '#fffbeb', header: '#78350f', border: '#fde68a' }
  }
}

/**
 * 离屏高清渲染整张画布或选中区域为 2x PNG（最高 4096px），不受当前屏幕视口和缩放限制。
 */
export async function renderCanvasToHiResPng(params: {
  nodes: CanvasNode[]
  edges: CanvasEdge[]
  dark?: boolean
  padding?: number
}): Promise<{ ok: true; dataUrl: string; width: number; height: number } | { ok: false; error: string }> {
  const activeNodes = params.nodes.filter((n) => n.status !== 'generating')
  const bounds = getNodesBoundingBox(activeNodes)
  if (!bounds) return { ok: false, error: '画布上没有可导出的节点' }

  const pad = params.padding ?? 56
  const worldW = bounds.width + pad * 2
  const worldH = bounds.height + pad * 2
  const maxDim = 4096
  const scale = Math.min(2, maxDim / Math.max(worldW, worldH, 1))
  const outW = Math.max(1, Math.round(worldW * scale))
  const outH = Math.max(1, Math.round(worldH * scale))

  const canvas = document.createElement('canvas')
  canvas.width = outW
  canvas.height = outH
  const ctx = canvas.getContext('2d')
  if (!ctx) return { ok: false, error: '无法创建离屏渲染画布' }

  const dark = Boolean(params.dark)
  const bgColor = dark ? '#12171a' : '#f6f5f2'
  const cardBg = dark ? '#1b2227' : '#ffffff'
  const borderColor = dark ? '#2a363e' : '#e4e1da'
  const inkColor = dark ? '#eef2f4' : '#18181b'
  const mutedColor = dark ? '#98a8b2' : '#52525b'
  const brandColor = dark ? '#6bc6da' : '#1f4e5f'

  // 预加载全部图片
  const paths = new Set<string>()
  for (const node of activeNodes) {
    if (node.type === 'image' && node.path) paths.add(node.path)
    if (node.compare) {
      paths.add(node.compare.beforePath)
      paths.add(node.compare.afterPath)
    }
  }
  const imgMap = new Map<string, HTMLImageElement | null>()
  await Promise.all(
    [...paths].map(async (p) => {
      imgMap.set(p, await loadHiResImage(p))
    })
  )

  ctx.fillStyle = bgColor
  ctx.fillRect(0, 0, outW, outH)

  ctx.save()
  ctx.scale(scale, scale)
  ctx.translate(-bounds.minX + pad, -bounds.minY + pad)

  // 1. 先绘制分组框
  const sorted = [...activeNodes].sort((a, b) => {
    const ga = a.type === 'group' ? 0 : 1
    const gb = b.type === 'group' ? 0 : 1
    return ga !== gb ? ga - gb : a.z - b.z
  })

  for (const node of sorted.filter((n) => n.type === 'group')) {
    ctx.save()
    drawRoundedRect(ctx, node.x, node.y, node.w, node.h, 16)
    ctx.fillStyle = dark ? 'rgba(79,163,184,0.09)' : 'rgba(235,243,245,0.45)'
    ctx.fill()
    ctx.setLineDash([6, 4])
    ctx.lineWidth = 1.5
    ctx.strokeStyle = dark ? 'rgba(94,184,205,0.4)' : '#bdd6dd'
    ctx.stroke()
    ctx.setLineDash([])
    ctx.font = '600 12px "Microsoft YaHei", system-ui, sans-serif'
    ctx.fillStyle = brandColor
    ctx.fillText(node.title || '分组', node.x + 12, node.y + 20)
    ctx.restore()
  }

  // 2. 绘制节点间贝塞尔连线
  const byId = new Map(activeNodes.map((n) => [n.id, n]))
  for (const edge of params.edges) {
    const from = byId.get(edge.from)
    const to = byId.get(edge.to)
    if (!from || !to) continue
    const a = computeEdgeAnchors(from, to)
    ctx.save()
    ctx.strokeStyle = edge.kind === 'ai' ? brandColor : mutedColor
    ctx.lineWidth = edge.kind === 'ai' ? 2 : 1.5
    if (edge.kind === 'manual') ctx.setLineDash([5, 4])
    ctx.stroke(new Path2D(a.path))
    ctx.setLineDash([])
    // 末端圆点
    ctx.beginPath()
    ctx.arc(a.x2, a.y2, 4, 0, Math.PI * 2)
    ctx.fillStyle = edge.kind === 'ai' ? brandColor : mutedColor
    ctx.fill()
    if (edge.label) {
      ctx.font = '500 11px "Microsoft YaHei", system-ui, sans-serif'
      const tw = ctx.measureText(edge.label).width + 12
      drawRoundedRect(ctx, a.midX - tw / 2, a.midY - 10, tw, 20, 10)
      ctx.fillStyle = cardBg
      ctx.fill()
      ctx.strokeStyle = borderColor
      ctx.lineWidth = 1
      ctx.stroke()
      ctx.fillStyle = mutedColor
      ctx.textAlign = 'center'
      ctx.textBaseline = 'middle'
      ctx.fillText(edge.label, a.midX, a.midY)
    }
    ctx.restore()
  }

  // 3. 绘制所有非分组节点
  for (const node of sorted.filter((n) => n.type !== 'group')) {
    ctx.save()
    ctx.shadowColor = dark ? 'rgba(0,0,0,0.35)' : 'rgba(24,24,27,0.08)'
    ctx.shadowBlur = 12
    ctx.shadowOffsetY = 3
    drawRoundedRect(ctx, node.x, node.y, node.w, node.h, 12)
    ctx.fillStyle = cardBg
    ctx.fill()
    ctx.shadowColor = 'transparent'

    ctx.save()
    drawRoundedRect(ctx, node.x, node.y, node.w, node.h, 12)
    ctx.clip()

    if (node.compare) {
      const beforeImg = imgMap.get(node.compare.beforePath)
      const afterImg = imgMap.get(node.compare.afterPath)
      const half = node.w / 2
      // 对比卡是「拉幕」构图：两张图都以整卡尺寸铺满、各自只露半边；
      // 把图各自压进半卡会改变取景裁剪，左右画面错位
      ctx.save()
      ctx.beginPath()
      ctx.rect(node.x, node.y, half, node.h)
      ctx.clip()
      if (beforeImg) drawCoverImage(ctx, beforeImg, node.x, node.y, node.w, node.h)
      ctx.restore()
      ctx.save()
      ctx.beginPath()
      ctx.rect(node.x + half, node.y, half, node.h)
      ctx.clip()
      if (afterImg) drawCoverImage(ctx, afterImg, node.x + half, node.y, node.w, node.h)
      ctx.restore()
      ctx.strokeStyle = '#ffffff'
      ctx.lineWidth = 2
      ctx.beginPath()
      ctx.moveTo(node.x + half, node.y)
      ctx.lineTo(node.x + half, node.y + node.h)
      ctx.stroke()
      ctx.font = '600 11px "Microsoft YaHei", system-ui, sans-serif'
      for (const [label, lx] of [
        ['前', node.x + 8],
        ['后', node.x + half + 8]
      ] as const) {
        drawRoundedRect(ctx, lx, node.y + 8, 22, 18, 4)
        ctx.fillStyle = 'rgba(0,0,0,0.62)'
        ctx.fill()
        ctx.fillStyle = '#ffffff'
        ctx.fillText(label, lx + 5, node.y + 21)
      }
    } else if (node.type === 'image') {
      const img = node.path ? imgMap.get(node.path) : null
      if (img) {
        drawCoverImage(ctx, img, node.x, node.y, node.w, node.h)
      } else {
        ctx.fillStyle = dark ? '#20292f' : '#f3f1ec'
        ctx.fillRect(node.x, node.y, node.w, node.h)
      }
      const caption = node.title || (node.path ? baseName(node.path) : '')
      if (caption) {
        const grad = ctx.createLinearGradient(0, node.y + node.h - 32, 0, node.y + node.h)
        grad.addColorStop(0, 'rgba(0,0,0,0)')
        grad.addColorStop(1, 'rgba(0,0,0,0.62)')
        ctx.fillStyle = grad
        ctx.fillRect(node.x, node.y + node.h - 32, node.w, 32)
        ctx.font = '500 12px "Microsoft YaHei", system-ui, sans-serif'
        ctx.fillStyle = '#ffffff'
        ctx.fillText(caption, node.x + 10, node.y + node.h - 9, node.w - 20)
      }
    } else if (node.type === 'note') {
      const pal = notePalette(node.tone, dark)
      ctx.fillStyle = pal.bg
      ctx.fillRect(node.x, node.y, node.w, node.h)
      ctx.strokeStyle = pal.border
      ctx.lineWidth = 1
      ctx.beginPath()
      ctx.moveTo(node.x, node.y + 28)
      ctx.lineTo(node.x + node.w, node.y + 28)
      ctx.stroke()
      ctx.font = '600 12px "Microsoft YaHei", system-ui, sans-serif'
      ctx.fillStyle = pal.header
      ctx.fillText(node.title || '备注', node.x + 10, node.y + 18, node.w - 20)
      ctx.font = '400 12px "Microsoft YaHei", system-ui, sans-serif'
      ctx.fillStyle = inkColor
      const lines = wrapTextLines(ctx, node.note ?? '', node.w - 20)
      lines.forEach((line, idx) => {
        const ly = node.y + 46 + idx * 18
        if (ly < node.y + node.h - 8) ctx.fillText(line, node.x + 10, ly)
      })
    } else {
      ctx.fillStyle = cardBg
      ctx.fillRect(node.x, node.y, node.w, node.h)
      drawRoundedRect(ctx, node.x + 12, node.y + node.h / 2 - 16, 32, 32, 8)
      ctx.fillStyle = dark ? '#273239' : '#f3f1ec'
      ctx.fill()
      ctx.font = '700 11px "Microsoft YaHei", system-ui, sans-serif'
      ctx.fillStyle = brandColor
      // 动作/视频节点没有可预览的位图，按节点类型给出中文标识，而不是一律显示 FILE
      const kindLabel =
        node.type === 'generate'
          ? ({ image: '生图', upscale: '放大', layerSplit: '拆层', styleTransfer: '风格', multiAngle: '多角', storyboard: '分镜', fusion: '融合', blend: '叠加', channelTransfer: '通道', modelPurify: '净化', quickRender: '渲染', planColorize: '填色', furnitureThreeView: '三视' } as Record<GenerateMode, string>)[normalizeGenerateMode(node.generateMode)]
          : node.type === 'agent'
            ? '智能体'
            : node.type === 'videoGen' || node.type === 'video'
              ? '视频'
              : node.type === 'group'
                ? '分组'
                : (node.path?.split('.').pop() || '文件').toUpperCase().slice(0, 4)
      ctx.textAlign = 'center'
      ctx.textBaseline = 'middle'
      ctx.fillText(kindLabel, node.x + 28, node.y + node.h / 2)
      ctx.textAlign = 'left'
      ctx.textBaseline = 'alphabetic'
      ctx.font = '600 12px "Microsoft YaHei", system-ui, sans-serif'
      ctx.fillStyle = inkColor
      ctx.fillText(node.title || (node.path ? baseName(node.path) : ''), node.x + 54, node.y + node.h / 2 - 2, node.w - 66)
      ctx.font = '400 11px "Microsoft YaHei", system-ui, sans-serif'
      ctx.fillStyle = mutedColor
      ctx.fillText(kindLabel, node.x + 54, node.y + node.h / 2 + 15)
    }

    ctx.restore()
    drawRoundedRect(ctx, node.x, node.y, node.w, node.h, 12)
    ctx.strokeStyle = borderColor
    ctx.lineWidth = 1
    ctx.stroke()
    ctx.restore()
  }

  ctx.restore()
  return { ok: true, dataUrl: canvas.toDataURL('image/png'), width: outW, height: outH }
}
