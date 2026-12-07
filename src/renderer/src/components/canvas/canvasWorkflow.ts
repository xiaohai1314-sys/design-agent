import type { CanvasEdge, CanvasNode } from './canvasModel'

/**
 * 从给定动作节点出发，按依赖拓扑顺序排出需要运行的节点链。
 * 沿「上游 → 下游」方向遍历，穿过中间的图片节点继续找下游动作节点；环时以起点为界截断。
 */
export function topologicalRunOrder(
  nodes: CanvasNode[],
  edges: CanvasEdge[],
  startId: string
): string[] {
  const actionTypes = new Set(['generate', 'agent', 'videoGen'])
  const byId = new Map(nodes.map((n) => [n.id, n]))
  if (!actionTypes.has(byId.get(startId)?.type ?? '')) return []
  const downstream = new Map<string, string[]>()
  for (const e of edges) {
    const list = downstream.get(e.from) ?? []
    list.push(e.to)
    downstream.set(e.from, list)
  }
  const order: string[] = []
  const visited = new Set<string>()
  const visiting = new Set<string>()
  const visit = (id: string): void => {
    if (visited.has(id) || visiting.has(id)) return
    visiting.add(id)
    // 先把自身入列，保证起点/上游动作节点永远排在前；环里回到起点时也不会抢到前面
    if (actionTypes.has(byId.get(id)?.type ?? '')) order.push(id)
    visited.add(id)
    for (const next of downstream.get(id) ?? []) visit(next)
    visiting.delete(id)
  }
  visit(startId)
  return order
}
