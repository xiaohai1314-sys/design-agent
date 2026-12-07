import type { CanvasEdge, CanvasNode } from './canvasModel'

const ACTION_NODE_TYPES = new Set(['generate', 'agent', 'videoGen'])

/**
 * 从给定动作节点出发，用 Kahn 算法按依赖拓扑顺序排出下游动作节点链。
 * - 先沿上游→下游收集可达子图，再按入度为 0 依次出队，保证菱形 DAG（A→C, A→B, B→C）
 *   中上游 B 必定排在下游 C 之前；
 * - 若子图存在环导致 Kahn 无法排完，按从 startId 出发的 BFS 序补充剩余动作节点并截断，
 *   避免死循环。
 */
export function topologicalRunOrder(
  nodes: CanvasNode[],
  edges: CanvasEdge[],
  startId: string
): string[] {
  const byId = new Map(nodes.map((n) => [n.id, n]))
  if (!ACTION_NODE_TYPES.has(byId.get(startId)?.type ?? '')) return []

  const downstream = new Map<string, string[]>()
  for (const e of edges) {
    if (!byId.has(e.from) || !byId.has(e.to)) continue
    const list = downstream.get(e.from) ?? []
    list.push(e.to)
    downstream.set(e.from, list)
  }

  // 1. 从 startId 收集可达子图（按 BFS 顺序记录发现次序，供有环时兜底）
  const reachable = new Set<string>([startId])
  const bfsOrder: string[] = [startId]
  for (let i = 0; i < bfsOrder.length; i++) {
    const cur = bfsOrder[i]
    for (const nxt of downstream.get(cur) ?? []) {
      if (!reachable.has(nxt)) {
        reachable.add(nxt)
        bfsOrder.push(nxt)
      }
    }
  }

  // 2. 统计可达子图内部入度并执行 Kahn 拓扑排序
  const inDegree = new Map<string, number>()
  for (const id of reachable) inDegree.set(id, 0)
  for (const u of reachable) {
    for (const v of downstream.get(u) ?? []) {
      if (reachable.has(v)) inDegree.set(v, (inDegree.get(v) ?? 0) + 1)
    }
  }

  const queue: string[] = []
  for (const id of bfsOrder) {
    if ((inDegree.get(id) ?? 0) === 0) queue.push(id)
  }

  const topo: string[] = []
  const emitted = new Set<string>()
  for (let i = 0; i < queue.length; i++) {
    const u = queue[i]
    emitted.add(u)
    topo.push(u)
    for (const v of downstream.get(u) ?? []) {
      if (!reachable.has(v)) continue
      const deg = (inDegree.get(v) ?? 0) - 1
      inDegree.set(v, deg)
      if (deg === 0) queue.push(v)
    }
  }

  // 3. 若存在环导致部分节点未出队，按 BFS 发现序补齐（以 startId 为首）
  if (emitted.size < reachable.size) {
    for (const id of bfsOrder) {
      if (!emitted.has(id)) topo.push(id)
    }
  }

  return topo.filter((id) => ACTION_NODE_TYPES.has(byId.get(id)?.type ?? ''))
}
