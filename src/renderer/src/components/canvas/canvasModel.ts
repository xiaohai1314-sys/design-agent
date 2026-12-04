import type { AgentAttachment } from '@shared/protocol'

export type CanvasNodeType = 'image' | 'file' | 'note' | 'group'
export type NoteTone = 'amber' | 'paper' | 'teal' | 'sage'

export interface CanvasNode {
  id: string
  type: CanvasNodeType
  x: number
  y: number
  w: number
  h: number
  z: number
  path?: string
  title?: string
  note?: string
  tone?: NoteTone
  locked?: boolean
  naturalWidth?: number
  naturalHeight?: number
  /** true 表示用户未手动改过尺寸，图片真实尺寸加载后可自动校准宽高比 */
  autoSized?: boolean
  groupId?: string
  taskId?: string
  turnNumber?: number
  aiPrompt?: string
  sourceNodeIds?: string[]
  status?: 'generating' | 'error'
  compare?: { beforePath: string; afterPath: string; beforeTitle?: string; afterTitle?: string }
  createdAt: number
}

export interface CanvasEdge {
  id: string
  from: string
  to: string
  kind: 'ai' | 'manual'
  label?: string
}

export interface CanvasView {
  x: number
  y: number
  scale: number
}

export interface CanvasState {
  version: 2
  nodes: CanvasNode[]
  edges: CanvasEdge[]
  view: CanvasView
  updatedAt: number
}

export interface SnapGuide {
  axis: 'x' | 'y'
  pos: number
  from: number
  to: number
}

export const CANVAS_VERSION = 2 as const
export const CANVAS_MIN_SIZE = { w: 120, h: 72 }
export const CANVAS_DEFAULT_VIEW: CanvasView = { x: 48, y: 48, scale: 1 }

const IMAGE_RE = /\.(png|jpe?g|webp|gif|bmp|svg|avif)$/i
const PREVIEW_RE =
  /\.(dwg|dxf|skp|3dm|glb|gltf|obj|fbx|stl|ply|dae|pdf|xlsx|xls|docx|pptx|png|jpe?g|webp|gif|bmp|svg|avif)$/i

export function isImagePath(path: string): boolean {
  return IMAGE_RE.test(path)
}

export function isPreviewablePath(path: string): boolean {
  return PREVIEW_RE.test(path)
}

export function baseName(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).pop() ?? path
}

export function canvasStorageKey(taskId: string | null): string {
  return taskId ? `design-agent:canvas:task:${taskId}` : 'design-agent:canvas:global'
}

export function emptyCanvas(): CanvasState {
  return {
    version: CANVAS_VERSION,
    nodes: [],
    edges: [],
    view: { ...CANVAS_DEFAULT_VIEW },
    updatedAt: Date.now()
  }
}

/** 兼容解析 v1 与 v2 画布 JSON，过滤残缺条目与临时生成中占位节点 */
export function parseCanvasJson(raw: string | null | undefined): CanvasState | null {
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as Omit<Partial<CanvasState>, 'version'> & { version?: number }
    if (!parsed || (parsed.version !== 1 && parsed.version !== 2) || !Array.isArray(parsed.nodes)) {
      return null
    }
    const nodes = parsed.nodes
      .filter((n): n is CanvasNode => Boolean(n && typeof n.id === 'string' && n.status !== 'generating'))
      .map((n) => ({ ...n }))
    const validIds = new Set(nodes.map((n) => n.id))
    const edges = Array.isArray(parsed.edges)
      ? parsed.edges.filter(
          (e): e is CanvasEdge =>
            Boolean(e && typeof e.id === 'string' && validIds.has(e.from) && validIds.has(e.to))
        )
      : []
    const view =
      parsed.view &&
      Number.isFinite(parsed.view.x) &&
      Number.isFinite(parsed.view.y) &&
      Number.isFinite(parsed.view.scale)
        ? parsed.view
        : { ...CANVAS_DEFAULT_VIEW }
    return {
      version: CANVAS_VERSION,
      nodes,
      edges,
      view,
      updatedAt: typeof parsed.updatedAt === 'number' ? parsed.updatedAt : Date.now()
    }
  } catch {
    return null
  }
}

export function loadCanvasLocal(key: string): CanvasState | null {
  try {
    return parseCanvasJson(localStorage.getItem(key))
  } catch {
    return null
  }
}

export function saveCanvasLocal(key: string, state: CanvasState): void {
  try {
    const serializable: CanvasState = {
      ...state,
      nodes: state.nodes.filter((n) => n.status !== 'generating'),
      updatedAt: Date.now()
    }
    localStorage.setItem(key, JSON.stringify(serializable))
  } catch {
    // 忽略浏览器存储配额或隐私模式异常
  }
}

export function serializeCanvas(state: CanvasState): string {
  const cleanNodes = state.nodes.filter((n) => n.status !== 'generating')
  const validIds = new Set(cleanNodes.map((n) => n.id))
  const cleanEdges = state.edges.filter((e) => validIds.has(e.from) && validIds.has(e.to))
  return JSON.stringify(
    {
      version: CANVAS_VERSION,
      nodes: cleanNodes,
      edges: cleanEdges,
      view: state.view,
      updatedAt: Date.now()
    } satisfies CanvasState,
    null,
    2
  )
}

export function nextZ(nodes: CanvasNode[]): number {
  return nodes.reduce((max, node) => Math.max(max, node.z), 0) + 1
}

export function newNodeId(): string {
  return `n_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`
}

export function newEdgeId(): string {
  return `e_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`
}

export function defaultNodeSize(type: CanvasNodeType): { w: number; h: number } {
  switch (type) {
    case 'image':
      return { w: 280, h: 200 }
    case 'note':
      return { w: 232, h: 156 }
    case 'group':
      return { w: 360, h: 280 }
    default:
      return { w: 236, h: 92 }
  }
}

/** 按图片真实分辨率计算舒服的初始显示尺寸（不把竖图硬裁成横图） */
export function fitImageDimensions(
  naturalWidth: number,
  naturalHeight: number,
  targetBase = 280
): { w: number; h: number } {
  if (naturalWidth <= 0 || naturalHeight <= 0) return defaultNodeSize('image')
  const ratio = naturalWidth / naturalHeight
  if (ratio >= 1) {
    const w = Math.min(360, Math.max(220, Math.round(targetBase * Math.min(ratio, 1.3))))
    const h = Math.max(120, Math.round(w / ratio))
    return { w, h }
  }
  const h = Math.min(380, Math.max(220, Math.round(targetBase / Math.max(ratio, 0.72))))
  const w = Math.max(150, Math.round(h * ratio))
  return { w, h }
}

export function createNodeFromPath(
  path: string,
  title: string,
  x: number,
  y: number,
  z: number,
  extra?: {
    taskId?: string
    turnNumber?: number
    aiPrompt?: string
    sourceNodeIds?: string[]
    naturalWidth?: number
    naturalHeight?: number
  }
): CanvasNode {
  const image = isImagePath(path)
  const size =
    image && extra?.naturalWidth && extra?.naturalHeight
      ? fitImageDimensions(extra.naturalWidth, extra.naturalHeight)
      : defaultNodeSize(image ? 'image' : 'file')
  return {
    id: newNodeId(),
    type: image ? 'image' : 'file',
    x,
    y,
    w: size.w,
    h: size.h,
    z,
    path,
    title,
    naturalWidth: extra?.naturalWidth,
    naturalHeight: extra?.naturalHeight,
    autoSized: image && !(extra?.naturalWidth && extra?.naturalHeight),
    taskId: extra?.taskId,
    turnNumber: extra?.turnNumber,
    aiPrompt: extra?.aiPrompt,
    sourceNodeIds: extra?.sourceNodeIds,
    createdAt: Date.now()
  }
}

export function toAttachment(node: CanvasNode): AgentAttachment | null {
  if (node.path) {
    return {
      path: node.path,
      name: node.title || baseName(node.path),
      kind: isImagePath(node.path) ? 'image' : 'file'
    }
  }
  if (node.compare?.afterPath) {
    return {
      path: node.compare.afterPath,
      name: node.compare.afterTitle || baseName(node.compare.afterPath),
      kind: 'image'
    }
  }
  return null
}

/** 拖动节点时计算与其它静态节点的对齐吸附偏移及辅助线 */
export function computeSnap(
  movingBounds: { x: number; y: number; w: number; h: number },
  movingIds: Set<string>,
  allNodes: CanvasNode[],
  thresholdWorld: number
): { dx: number; dy: number; guides: SnapGuide[] } {
  const mLeft = movingBounds.x
  const mRight = movingBounds.x + movingBounds.w
  const mCx = movingBounds.x + movingBounds.w / 2
  const mTop = movingBounds.y
  const mBottom = movingBounds.y + movingBounds.h
  const mCy = movingBounds.y + movingBounds.h / 2

  let bestDx: number | null = null
  let bestXDist = thresholdWorld + 0.001
  let bestXGuide: SnapGuide | null = null

  let bestDy: number | null = null
  let bestYDist = thresholdWorld + 0.001
  let bestYGuide: SnapGuide | null = null

  for (const other of allNodes) {
    if (movingIds.has(other.id)) continue
    const oLeft = other.x
    const oRight = other.x + other.w
    const oCx = other.x + other.w / 2
    const oTop = other.y
    const oBottom = other.y + other.h
    const oCy = other.y + other.h / 2

    const xPairs: Array<[number, number]> = [
      [mLeft, oLeft],
      [mLeft, oRight],
      [mRight, oLeft],
      [mRight, oRight],
      [mCx, oCx]
    ]
    for (const [mVal, oVal] of xPairs) {
      const dist = Math.abs(oVal - mVal)
      if (dist < bestXDist) {
        bestXDist = dist
        bestDx = oVal - mVal
        bestXGuide = {
          axis: 'x',
          pos: oVal,
          from: Math.min(mTop, oTop) - 16,
          to: Math.max(mBottom, oBottom) + 16
        }
      }
    }

    const yPairs: Array<[number, number]> = [
      [mTop, oTop],
      [mTop, oBottom],
      [mBottom, oTop],
      [mBottom, oBottom],
      [mCy, oCy]
    ]
    for (const [mVal, oVal] of yPairs) {
      const dist = Math.abs(oVal - mVal)
      if (dist < bestYDist) {
        bestYDist = dist
        bestDy = oVal - mVal
        bestYGuide = {
          axis: 'y',
          pos: oVal,
          from: Math.min(mLeft, oLeft) - 16,
          to: Math.max(mRight, oRight) + 16
        }
      }
    }
  }

  const guides: SnapGuide[] = []
  if (bestXGuide) guides.push(bestXGuide)
  if (bestYGuide) guides.push(bestYGuide)
  return { dx: bestDx ?? 0, dy: bestDy ?? 0, guides }
}

export type AlignMode = 'left' | 'center-x' | 'right' | 'top' | 'center-y' | 'bottom' | 'dist-x' | 'dist-y'

/** 多选对齐 / 等距分布，同时保持分组框与组内子节点同步移动 */
export function alignSelectedNodes(
  allNodes: CanvasNode[],
  selectedIds: Set<string>,
  mode: AlignMode
): CanvasNode[] {
  const targets = allNodes.filter((n) => selectedIds.has(n.id) && !n.locked)
  if (targets.length < 2) return allNodes

  const deltaById = new Map<string, { dx: number; dy: number }>()
  const minX = Math.min(...targets.map((n) => n.x))
  const maxX = Math.max(...targets.map((n) => n.x + n.w))
  const minY = Math.min(...targets.map((n) => n.y))
  const maxY = Math.max(...targets.map((n) => n.y + n.h))
  const midX = (minX + maxX) / 2
  const midY = (minY + maxY) / 2

  if (mode === 'dist-x' && targets.length >= 3) {
    const sorted = [...targets].sort((a, b) => a.x - b.x)
    const totalW = sorted.reduce((sum, n) => sum + n.w, 0)
    const span = sorted[sorted.length - 1].x + sorted[sorted.length - 1].w - sorted[0].x
    const gap = (span - totalW) / (sorted.length - 1)
    let cur = sorted[0].x
    for (const n of sorted) {
      deltaById.set(n.id, { dx: cur - n.x, dy: 0 })
      cur += n.w + gap
    }
  } else if (mode === 'dist-y' && targets.length >= 3) {
    const sorted = [...targets].sort((a, b) => a.y - b.y)
    const totalH = sorted.reduce((sum, n) => sum + n.h, 0)
    const span = sorted[sorted.length - 1].y + sorted[sorted.length - 1].h - sorted[0].y
    const gap = (span - totalH) / (sorted.length - 1)
    let cur = sorted[0].y
    for (const n of sorted) {
      deltaById.set(n.id, { dx: 0, dy: cur - n.y })
      cur += n.h + gap
    }
  } else {
    for (const n of targets) {
      let dx = 0
      let dy = 0
      if (mode === 'left') dx = minX - n.x
      else if (mode === 'right') dx = maxX - (n.x + n.w)
      else if (mode === 'center-x') dx = midX - (n.x + n.w / 2)
      else if (mode === 'top') dy = minY - n.y
      else if (mode === 'bottom') dy = maxY - (n.y + n.h)
      else if (mode === 'center-y') dy = midY - (n.y + n.h / 2)
      deltaById.set(n.id, { dx, dy })
    }
  }

  return allNodes.map((node) => {
    const own = deltaById.get(node.id)
    if (own) return { ...node, x: node.x + own.dx, y: node.y + own.dy }
    const parent = node.groupId ? deltaById.get(node.groupId) : undefined
    if (parent && !selectedIds.has(node.id)) {
      return { ...node, x: node.x + parent.dx, y: node.y + parent.dy }
    }
    return node
  })
}

export function getNodesBoundingBox(nodes: CanvasNode[]): {
  minX: number
  minY: number
  maxX: number
  maxY: number
  width: number
  height: number
} | null {
  if (nodes.length === 0) return null
  const minX = Math.min(...nodes.map((n) => n.x))
  const minY = Math.min(...nodes.map((n) => n.y))
  const maxX = Math.max(...nodes.map((n) => n.x + n.w))
  const maxY = Math.max(...nodes.map((n) => n.y + n.h))
  return { minX, minY, maxX, maxY, width: maxX - minX, height: maxY - minY }
}

/** 计算贝塞尔连线的起止锚点（自动按相对方位选左/右或上/下） */
export function computeEdgeAnchors(
  from: CanvasNode,
  to: CanvasNode
): { x1: number; y1: number; x2: number; y2: number; path: string; midX: number; midY: number } {
  const fcx = from.x + from.w / 2
  const fcy = from.y + from.h / 2
  const tcx = to.x + to.w / 2
  const tcy = to.y + to.h / 2
  const dx = tcx - fcx
  const dy = tcy - fcy

  let x1: number
  let y1: number
  let x2: number
  let y2: number
  let c1x: number
  let c1y: number
  let c2x: number
  let c2y: number

  if (Math.abs(dx) >= Math.abs(dy)) {
    const dir = dx >= 0 ? 1 : -1
    x1 = dir > 0 ? from.x + from.w : from.x
    y1 = fcy
    x2 = dir > 0 ? to.x : to.x + to.w
    y2 = tcy
    const bend = Math.max(48, Math.min(180, Math.abs(x2 - x1) * 0.45))
    c1x = x1 + dir * bend
    c1y = y1
    c2x = x2 - dir * bend
    c2y = y2
  } else {
    const dir = dy >= 0 ? 1 : -1
    x1 = fcx
    y1 = dir > 0 ? from.y + from.h : from.y
    x2 = tcx
    y2 = dir > 0 ? to.y : to.y + to.h
    const bend = Math.max(48, Math.min(180, Math.abs(y2 - y1) * 0.45))
    c1x = x1
    c1y = y1 + dir * bend
    c2x = x2
    c2y = y2 - dir * bend
  }

  return {
    x1,
    y1,
    x2,
    y2,
    path: `M ${x1} ${y1} C ${c1x} ${c1y}, ${c2x} ${c2y}, ${x2} ${y2}`,
    midX: (x1 + x2) / 2,
    midY: (y1 + y2) / 2
  }
}

export function formatBytes(size?: number): string {
  if (!size || size <= 0) return ''
  if (size < 1024) return `${size} B`
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`
  if (size < 1024 * 1024 * 1024) return `${(size / (1024 * 1024)).toFixed(1)} MB`
  return `${(size / (1024 * 1024 * 1024)).toFixed(2)} GB`
}

/** 拖动中的操作状态（自 CanvasBoard.tsx 外移，P1-2 CanvasBoard 拆分） */
export type DragState =
  | { kind: 'pan'; sx: number; sy: number; vx: number; vy: number; moved: boolean }
  | { kind: 'marquee'; sx: number; sy: number; cx: number; cy: number; additive: boolean }
  | {
      kind: 'move'
      sx: number
      sy: number
      origins: Array<{ id: string; x: number; y: number; w: number; h: number }>
      movingIds: Set<string>
      moved: boolean
    }
  | {
      kind: 'resize'
      sx: number
      sy: number
      id: string
      dir: string
      aspectRatio: number | null
      origin: { x: number; y: number; w: number; h: number }
      children: Array<{ id: string; x: number; y: number; w: number; h: number }>
    }
  | {
      kind: 'connect'
      fromId: string
      toWorld: { x: number; y: number }
    }
