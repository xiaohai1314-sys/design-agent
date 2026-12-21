import type { AgentAttachment } from '@shared/protocol'
import {
  DEFAULT_ANGLE_IDS,
  generateModeMeta,
  normalizeGenerateMode,
  type BlendMode,
  type ChannelTransferMode,
  type GenerateMode
} from '@shared/imageTaskPresets'
import type { RenderParamSelection } from '../../renderParams'
import type { CanvasNodeProgress } from './canvasDirectImageProgress'

export type { GenerateMode } from '@shared/imageTaskPresets'

export type CanvasNodeType =
  | 'image'
  | 'file'
  | 'note'
  | 'group'
  | 'generate'
  | 'agent'
  | 'videoGen'
  | 'video'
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
  /** generate 节点自带的生图提示词 */
  prompt?: string
  /** generate 节点最近一次点选的提示词模版名（配方留存用） */
  templateName?: string
  /** generate 节点开启了全景模式（运行时在提示词后附加等距圆柱投影约束段） */
  panorama?: boolean
  /** generate 节点的渲染器参数选择（与手写提示词分开存，运行时拼进任务文本） */
  renderSelection?: RenderParamSelection
  /** generate 节点的单次画幅（拼进任务文本，调用 generate_image 时传 size） */
  imageSize?: string
  /** generate 节点的出图张数（1-4，拼进任务文本，调用 generate_image 时传 batch） */
  imageBatch?: number
  /** generate 节点的单次生图渠道（为空走全局主渠道；运行时经 pendingImageChannelId 置顶降级链） */
  imageChannelId?: string
  /** generate 节点的生成模式（第二批：高清放大 / 图层分解 / 风格迁移 / 多角度 / 分镜拼图；缺省为普通生图） */
  generateMode?: GenerateMode
  /** 高清放大倍率（2 / 4）与是否锐化增强 */
  upscaleFactor?: number
  upscaleSharpen?: boolean
  /** 风格迁移预设 id（灯光/风格，见 @shared/imageTaskPresets） */
  stylePreset?: string
  /** 多角度机位 id 列表 */
  angles?: string[]
  /** 分镜格数（1-6）与是否自动拼图 */
  storyboardShots?: number
  storyboardCollage?: boolean
  /** 叠加混合 / 通道迁移 / 平面填色参数（可选项 6） */
  blendMode?: BlendMode
  blendOpacity?: number
  channelMode?: ChannelTransferMode
  channelStrength?: number
  planPalette?: string
  /** 家具三视图：两步高一致模式（先正视再并行侧/俯视） */
  threeViewConsistent?: boolean
  /** videoGen 节点：把连入的多张图作为分镜首帧，逐张生成视频 */
  videoBatch?: boolean
  /** agent 节点的建模目标描述 */
  goal?: string
  /** agent 节点的步数上限（拼进任务文本约束智能体） */
  maxSteps?: number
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
  progress?: CanvasNodeProgress // 直连出图分步进度（批量模式占位卡用）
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

const VIDEO_RE = /\.(mp4|webm|mov|m4v)$/i

export function isVideoPath(path: string): boolean {
  return VIDEO_RE.test(path)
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

/**
 * @deprecated 全量状态双写 localStorage 已废弃（第 1 项落盘加固）：全量状态只落盘，
 * localStorage 只留视图小状态（saveCanvasViewLocal）。本函数仅保留兼容，不再有调用方。
 */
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

/** 读旧版 localStorage 全量画布的原始 JSON（只读回退/迁移来源，不写不删） */
export function readCanvasLocalRaw(key: string): string | null {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

export type CanvasLoadSource = 'disk' | 'legacy' | 'empty'

export interface CanvasLoadDecision {
  state: CanvasState | null
  source: CanvasLoadSource
  /** true 表示用的是旧 localStorage 数据，需要迁移写盘（写成功前不删旧数据） */
  needsMigration: boolean
}

/**
 * 画布载入来源决策（纯函数）：磁盘文件优先；磁盘缺失/损坏时才回退旧 localStorage
 * 全量数据并标记待迁移；两者都没有 → 空画布。
 */
export function decideCanvasLoad(
  diskRaw: string | null | undefined,
  legacyRaw: string | null | undefined
): CanvasLoadDecision {
  const diskState = parseCanvasJson(diskRaw)
  if (diskState) return { state: diskState, source: 'disk', needsMigration: false }
  const legacyState = parseCanvasJson(legacyRaw)
  if (legacyState) return { state: legacyState, source: 'legacy', needsMigration: true }
  return { state: null, source: 'empty', needsMigration: false }
}

/** 保存失败提示节流：只在「成功→失败」与「失败→恢复」的状态跃迁时提示，避免防抖保存刷屏 */
export function saveNoticeTransition(
  wasFailing: boolean,
  isFailing: boolean
): 'failed' | 'recovered' | null {
  if (!wasFailing && isFailing) return 'failed'
  if (wasFailing && !isFailing) return 'recovered'
  return null
}

/** localStorage 只留视图小状态：键 = 全量键 + ':view' */
export function canvasViewStorageKey(key: string): string {
  return `${key}:view`
}

export function saveCanvasViewLocal(key: string, view: CanvasView): void {
  try {
    localStorage.setItem(canvasViewStorageKey(key), JSON.stringify(view))
  } catch {
    // 视图小状态写失败无碍（磁盘文件里也有一份），不打扰用户
  }
}

export function loadCanvasViewLocal(key: string): CanvasView | null {
  try {
    const raw = localStorage.getItem(canvasViewStorageKey(key))
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<CanvasView>
    if (
      parsed &&
      Number.isFinite(parsed.x) &&
      Number.isFinite(parsed.y) &&
      Number.isFinite(parsed.scale)
    ) {
      return { x: parsed.x!, y: parsed.y!, scale: parsed.scale! }
    }
    return null
  } catch {
    return null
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

export function newNodeId(): string { return `n_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}` }
export function newEdgeId(): string { return `e_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}` }

export function defaultNodeSize(type: CanvasNodeType): { w: number; h: number } {
  switch (type) {
    case 'image':
      return { w: 280, h: 200 }
    case 'note':
      return { w: 232, h: 156 }
    case 'group':
      return { w: 360, h: 280 }
    case 'generate':
      return { w: 288, h: 240 }
    case 'videoGen':
      return { w: 280, h: 228 }
    case 'video':
      return { w: 320, h: 200 }
    case 'agent':
      return { w: 264, h: 228 }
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
  const video = !image && isVideoPath(path)
  const size =
    image && extra?.naturalWidth && extra?.naturalHeight
      ? fitImageDimensions(extra.naturalWidth, extra.naturalHeight)
      : defaultNodeSize(image ? 'image' : video ? 'video' : 'file')
  return {
    id: newNodeId(),
    type: image ? 'image' : video ? 'video' : 'file',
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

/** 连入某节点的上游节点（edges 中 to === nodeId 的 from 端），按连线顺序返回（同源去重，先连入者在前） */
export function incomingSourceNodes(
  nodes: CanvasNode[],
  edges: CanvasEdge[],
  nodeId: string
): CanvasNode[] {
  const order = new Map<string, number>()
  for (const e of edges) if (e.to === nodeId && !order.has(e.from)) order.set(e.from, order.size)
  return [...order.keys()]
    .map((id) => nodes.find((n) => n.id === id))
    .filter((n): n is CanvasNode => Boolean(n))
}

/** 上游节点里可作参考图的（image / 带 compare 的节点）→ 附件列表，顺序与 incomingSourceNodes 一致 */
export function referenceAttachments(
  nodes: CanvasNode[],
  edges: CanvasEdge[],
  nodeId: string
): AgentAttachment[] {
  return incomingSourceNodes(nodes, edges, nodeId)
    .filter((n) => n.type === 'image' || Boolean(n.compare))
    .map((n) => toAttachment(n))
    .filter((a): a is AgentAttachment => Boolean(a))
}

/** 新建可执行节点（generate 生图 / videoGen 视频 / agent 建模）的工厂：带默认文案与步数 */
export function createActionNode(
  type: 'generate' | 'agent' | 'videoGen',
  x: number,
  y: number,
  z: number,
  generateMode?: GenerateMode
): CanvasNode {
  const size = defaultNodeSize(type)
  const mode = type === 'generate' ? normalizeGenerateMode(generateMode) : undefined
  const meta = mode ? generateModeMeta(mode) : null
  return {
    id: newNodeId(),
    type,
    x,
    y,
    w: size.w,
    h: size.h,
    z,
    title: meta ? meta.title : type === 'generate' ? '生图节点' : type === 'videoGen' ? '视频节点' : '建模节点',
    prompt: type === 'generate' || type === 'videoGen' ? '' : undefined,
    goal: type === 'agent' ? '' : undefined,
    maxSteps: type === 'agent' ? 40 : undefined,
    ...(type === 'generate' && mode
      ? {
          generateMode: mode,
          ...(mode === 'upscale' ? { upscaleFactor: 2, upscaleSharpen: true } : {}),
          ...(mode === 'multiAngle' ? { angles: [...DEFAULT_ANGLE_IDS] } : {}),
          ...(mode === 'storyboard' ? { storyboardShots: 4, storyboardCollage: true } : {}),
          ...(mode === 'blend' ? { blendMode: 'normal' as const, blendOpacity: 50 } : {}),
          ...(mode === 'channelTransfer' ? { channelMode: 'color' as const, channelStrength: 100 } : {}),
          ...(mode === 'furnitureThreeView' ? { threeViewConsistent: true } : {})
        }
      : {}),
    createdAt: Date.now()
  }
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

export interface WorldRect {
  x: number
  y: number
  w: number
  h: number
}

/**
 * 当前视图可见的世界坐标矩形（纯函数）：由视图平移/缩放与视口像素尺寸反推，
 * 再按屏幕像素边距外扩（边距内的节点提前挂载，避免拖动时边缘闪烁）。
 */
export function computeVisibleWorldRect(
  view: CanvasView,
  viewportSize: { w: number; h: number },
  marginScreenPx = 480
): WorldRect {
  const scale = view.scale > 0 ? view.scale : 1
  const margin = marginScreenPx / scale
  return {
    x: -view.x / scale - margin,
    y: -view.y / scale - margin,
    w: viewportSize.w / scale + margin * 2,
    h: viewportSize.h / scale + margin * 2
  }
}

/** 节点矩形与可见矩形是否相交（纯函数） */
export function isNodeRectVisible(
  node: { x: number; y: number; w: number; h: number },
  rect: WorldRect
): boolean {
  return (
    node.x < rect.x + rect.w &&
    node.x + node.w > rect.x &&
    node.y < rect.y + rect.h &&
    node.y + node.h > rect.y
  )
}

/** 可裁剪（只渲染占位）的节点类型：内容重、但不承载进行中的交互 */
const CULLABLE_NODE_TYPES: ReadonlySet<CanvasNodeType> = new Set(['image', 'video', 'file', 'note'])

/**
 * 是否把节点裁剪为占位（纯函数）：仅重内容类型可裁；分组框（结构参照）、
 * 可执行节点（表单交互）、生成中占位、已选中、正在重命名的节点永不裁，
 * 保证拖拽/框选/连线/编辑的命中与状态不被裁剪破坏。
 */
export function shouldCullNode(
  node: CanvasNode,
  rect: WorldRect,
  selectedIds: ReadonlySet<string>,
  renamingId?: string | null
): boolean {
  if (!CULLABLE_NODE_TYPES.has(node.type) && !node.compare) return false
  if (node.status === 'generating') return false
  if (selectedIds.has(node.id)) return false
  if (renamingId && node.id === renamingId) return false
  return !isNodeRectVisible(node, rect)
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

/** 动作节点运行文本（实现外移至 canvasTaskText.ts） */
export { buildAgentTaskText, buildGeneratePrompt, buildVideoTaskText } from './canvasTaskText'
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
      /** 从节点哪一侧拖出（决定预览线的起点在左/右边缘） */
      fromSide: 'left' | 'right'
      toWorld: { x: number; y: number }
    }
