import type { GenerateMode } from '@shared/imageTaskPresets'
import type { CanvasEdge, CanvasNode } from './canvasModel'

/**
 * 画布多参考图节点的连线顺序操作（与 canvasModel.incomingSourceNodes 的「按连线顺序」口径一致）：
 * - 运行时参考图按 edges 中连入本节点的先后顺序取用（第 1 张为底图）；
 * - 互换顺序 = 交换 edges 里前两条「图片/对比卡」来源入边的位置，跳过便签/文件等非参考图入边。
 */

/** 是否可作为参考图入边来源（与 referenceAttachments 口径一致） */
function isRefSource(node: CanvasNode | undefined): boolean {
  return Boolean(node && (node.type === 'image' || Boolean(node.compare)))
}

/** 交换某节点前两张连入参考图（前两条不同参考图来源的入边换位）；不足两张返回原数组 */
export function swapFirstIncomingSources(
  nodes: CanvasNode[],
  edges: CanvasEdge[],
  nodeId: string
): CanvasEdge[] {
  const byId = new Map(nodes.map((n) => [n.id, n]))
  const idx: number[] = []
  for (let i = 0; i < edges.length && idx.length < 2; i++) {
    const e = edges[i]
    if (e.to !== nodeId || !isRefSource(byId.get(e.from))) continue
    if (!idx.some((k) => edges[k].from === e.from)) idx.push(i)
  }
  if (idx.length < 2) return edges
  const next = [...edges]
  ;[next[idx[0]], next[idx[1]]] = [next[idx[1]], next[idx[0]]]
  return next
}

/** 多参考图生成模式的参考图角色标签（按取用顺序：图1 底图 / 图2 源）；单图模式返回空数组 */
export function refRoleLabels(mode: GenerateMode, count: number): string[] {
  if (count < 2) return []
  const second =
    mode === 'styleTransfer'
      ? '风格参考'
      : mode === 'channelTransfer'
        ? '通道源'
        : mode === 'blend'
          ? '叠加层'
          : mode === 'fusion'
            ? '融合参考'
            : null
  if (!second) return []
  const first = mode === 'fusion' ? '主图' : '底图'
  return Array.from({ length: count }, (_, i) => (i === 0 ? first : second))
}
