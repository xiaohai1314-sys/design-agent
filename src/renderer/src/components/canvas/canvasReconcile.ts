import type { Deliverable } from '@shared/protocol'
import { isImagePath, type CanvasNode } from './canvasModel'

/**
 * 交付图补位：任务在画布之外（切到别的任务、或离开画布页）期间生成的图，
 * 回到该任务时补进画布，避免「图在对话里、画布上没有」。
 *
 * 幂等口径：
 * - 按「已对账到的最大回合号」推进，只补标记之后的新回合，绝不重复灌历史；
 * - 首次对账（无标记）只记基线、不回溯，避免第一次打开就把整批旧图铺满画布；
 * - 已在画布上的路径（含对比卡的 before/after）直接跳过。
 */

export interface ReconcilePlan {
  /** 需要补位到画布的交付图（按回合升序） */
  add: Array<{ path: string; title: string; turnNumber: number }>
  /** 本次应写回的标记（已对账到的最大回合号） */
  marker: number
  /** 是否为首轮基线（此时 add 恒为空） */
  baseline: boolean
}

const canvasPathsOf = (nodes: readonly CanvasNode[]): Set<string> => {
  const paths = new Set<string>()
  for (const n of nodes) {
    if (n.path) paths.add(n.path)
    if (n.compare?.beforePath) paths.add(n.compare.beforePath)
    if (n.compare?.afterPath) paths.add(n.compare.afterPath)
  }
  return paths
}

export function planDeliverableReconcile(params: {
  deliverables: Array<Deliverable & { turnNumber: number }>
  nodes: readonly CanvasNode[]
  /** 上次已对账到的最大回合号；null/undefined 表示该任务尚未对账过 */
  marker: number | null | undefined
}): ReconcilePlan {
  const maxTurn = params.deliverables.reduce((m, d) => Math.max(m, d.turnNumber), 0)
  if (params.marker === null || params.marker === undefined) {
    return { add: [], marker: maxTurn, baseline: true }
  }
  const onCanvas = canvasPathsOf(params.nodes)
  const add = params.deliverables
    .filter((d) => d.turnNumber > params.marker!)
    .filter((d) => isImagePath(d.path) && !onCanvas.has(d.path))
    .sort((a, b) => a.turnNumber - b.turnNumber)
    .map((d) => ({ path: d.path, title: d.title, turnNumber: d.turnNumber }))
  return { add, marker: Math.max(params.marker!, maxTurn), baseline: false }
}

const KEY_PREFIX = 'design-agent:canvas-reconciled:'

/** 读取该任务已对账到的回合号；无记录返回 null（首轮只记基线） */
export function readReconcileMarker(taskId: string): number | null {
  try {
    const raw = window.localStorage.getItem(KEY_PREFIX + taskId)
    if (raw === null) return null
    const n = Number(raw)
    return Number.isFinite(n) ? n : null
  } catch {
    return null
  }
}

export function writeReconcileMarker(taskId: string, marker: number): void {
  try {
    window.localStorage.setItem(KEY_PREFIX + taskId, String(marker))
  } catch {
    // 存储不可用时退化为「每次只补标记之后」，不会重复灌历史
  }
}

/** 补位落位锚点：现有内容的右侧、顶对齐；空画布给固定起点 */
export function reconcileAnchor(nodes: readonly CanvasNode[]): { x: number; y: number } {
  if (nodes.length === 0) return { x: 120, y: 120 }
  const right = nodes.reduce((m, n) => Math.max(m, n.x + n.w), 0)
  const top = nodes.reduce((m, n) => Math.min(m, n.y), Number.POSITIVE_INFINITY)
  return { x: right + 96, y: Number.isFinite(top) ? top : 120 }
}
