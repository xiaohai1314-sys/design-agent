import { baseName, type CanvasNode, type CanvasView } from './canvasModel'

/**
 * 画布板上搜索的纯逻辑：按节点标题 / 提示词（生图）/ 目标（建模）/ 备注正文 /
 * 文件名匹配，结果定位时把节点平移到视口中心并保持当前缩放。
 */

export type CanvasSearchField = 'title' | 'prompt' | 'goal' | 'note' | 'path'

export interface CanvasSearchMatch {
  node: CanvasNode
  /** 首个命中的字段（决定列表里的说明文案） */
  field: CanvasSearchField
  /** 命中字段的文本片段（展示用，已截断） */
  snippet: string
}

const FIELD_LABELS: Record<CanvasSearchField, string> = {
  title: '标题',
  prompt: '提示词',
  goal: '建模目标',
  note: '备注',
  path: '文件名'
}

export function canvasSearchFieldLabel(field: CanvasSearchField): string {
  return FIELD_LABELS[field]
}

function nodeSearchFields(node: CanvasNode): Array<{ field: CanvasSearchField; text?: string }> {
  return [
    { field: 'title', text: node.title },
    { field: 'prompt', text: node.prompt },
    { field: 'goal', text: node.goal },
    { field: 'note', text: node.note },
    { field: 'path', text: node.path ? baseName(node.path) : undefined }
  ]
}

/** 关键词匹配：不区分大小写子串；空关键词返回空。保持节点原始顺序（z 序由调用方决定） */
export function searchCanvasNodes(nodes: CanvasNode[], query: string): CanvasSearchMatch[] {
  const kw = query.trim().toLowerCase()
  if (!kw) return []
  const matches: CanvasSearchMatch[] = []
  for (const node of nodes) {
    if (node.status === 'generating') continue
    for (const { field, text } of nodeSearchFields(node)) {
      if (!text) continue
      const idx = text.toLowerCase().indexOf(kw)
      if (idx < 0) continue
      const start = Math.max(0, idx - 18)
      const snippet = `${start > 0 ? '…' : ''}${text.slice(start, start + 72).replace(/\s+/g, ' ')}`
      matches.push({ node, field, snippet })
      break
    }
  }
  return matches
}

/** 定位视图：把节点中心移到视口中心，保持当前缩放不变 */
export function computeFocusView(
  node: { x: number; y: number; w: number; h: number },
  viewportSize: { w: number; h: number },
  scale: number
): CanvasView {
  const cx = node.x + node.w / 2
  const cy = node.y + node.h / 2
  return {
    scale,
    x: viewportSize.w / 2 - cx * scale,
    y: viewportSize.h / 2 - cy * scale
  }
}
