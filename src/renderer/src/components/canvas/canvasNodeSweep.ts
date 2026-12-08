import type { CanvasEdge, CanvasNode } from './canvasModel'

/**
 * 画布节点残留清理（从 canvasModel 拆出，控制其 800 行预算，ADR #13）。
 * 场景：任务登记（pendingAiJobRef）不跨载入/任务切换存活，遗留的「生成中」占位卡
 * 不会再有结果回填，载入时必须清掉，否则永远显示「AI 生成中…」。
 */

/**
 * 载入画布时清理「生成中」残留节点：任务登记（pendingAiJobRef）不跨载入/切换存活，
 * 这些占位卡不会再有结果回填，留着只会永远显示「AI 生成中…」。
 */
export function dropStaleGeneratingNodes(
  nodes: CanvasNode[],
  edges: CanvasEdge[]
): { nodes: CanvasNode[]; edges: CanvasEdge[]; removed: number } {
  const stale = new Set(nodes.filter((n) => n.status === 'generating').map((n) => n.id))
  if (stale.size === 0) return { nodes, edges, removed: 0 }
  return {
    nodes: nodes.filter((n) => !stale.has(n.id)),
    edges: edges.filter((e) => !stale.has(e.from) && !stale.has(e.to)),
    removed: stale.size
  }
}

/** 载入后清理残留占位卡并顺带提示（removed>0 才提示，避免每次载入刷屏） */
export function sweepStaleGenerating(
  nodes: CanvasNode[],
  edges: CanvasEdge[],
  notify?: (msg: string) => void
): { nodes: CanvasNode[]; edges: CanvasEdge[]; removed: number } {
  const res = dropStaleGeneratingNodes(nodes, edges)
  if (res.removed > 0) notify?.(`已清理 ${res.removed} 个未完成的生成占位卡`)
  return res
}
