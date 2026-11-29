import type { AgentAttachment } from '@shared/protocol'

export type CanvasNodeType = 'image' | 'file' | 'note' | 'group'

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
  groupId?: string
  taskId?: string
  turnNumber?: number
  compare?: { beforePath: string; afterPath: string; beforeTitle?: string; afterTitle?: string }
  createdAt: number
}

export interface CanvasView {
  x: number
  y: number
  scale: number
}

export interface CanvasState {
  version: 1
  nodes: CanvasNode[]
  view: CanvasView
  updatedAt: number
}

export const CANVAS_VERSION = 1 as const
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
  return { version: CANVAS_VERSION, nodes: [], view: { ...CANVAS_DEFAULT_VIEW }, updatedAt: Date.now() }
}

export function loadCanvas(key: string): CanvasState {
  try {
    const raw = localStorage.getItem(key)
    if (!raw) return emptyCanvas()
    const parsed = JSON.parse(raw) as Partial<CanvasState>
    if (!parsed || parsed.version !== CANVAS_VERSION || !Array.isArray(parsed.nodes)) return emptyCanvas()
    return {
      version: CANVAS_VERSION,
      nodes: parsed.nodes,
      view: parsed.view ?? { ...CANVAS_DEFAULT_VIEW },
      updatedAt: parsed.updatedAt ?? Date.now()
    }
  } catch {
    return emptyCanvas()
  }
}

export function saveCanvas(key: string, state: CanvasState): void {
  try {
    localStorage.setItem(key, JSON.stringify({ ...state, updatedAt: Date.now() }))
  } catch {
    // 存储不可用时静默忽略，画布仍可在内存中使用
  }
}

export function nextZ(nodes: CanvasNode[]): number {
  return nodes.reduce((max, node) => Math.max(max, node.z), 0) + 1
}

export function newNodeId(): string {
  return `n_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`
}

export function defaultNodeSize(type: CanvasNodeType): { w: number; h: number } {
  switch (type) {
    case 'image':
      return { w: 260, h: 180 }
    case 'note':
      return { w: 220, h: 140 }
    case 'group':
      return { w: 340, h: 260 }
    default:
      return { w: 220, h: 92 }
  }
}

export function createNodeFromPath(
  path: string,
  title: string,
  x: number,
  y: number,
  z: number,
  extra?: { taskId?: string; turnNumber?: number }
): CanvasNode {
  const image = isImagePath(path)
  const size = defaultNodeSize(image ? 'image' : 'file')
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
    taskId: extra?.taskId,
    turnNumber: extra?.turnNumber,
    createdAt: Date.now()
  }
}

export function toAttachment(node: CanvasNode): AgentAttachment | null {
  if (!node.path) return null
  return {
    path: node.path,
    name: node.title || baseName(node.path),
    kind: isImagePath(node.path) ? 'image' : 'file'
  }
}

export function formatBytes(size?: number): string {
  if (!size || size <= 0) return ''
  if (size < 1024) return `${size} B`
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`
  if (size < 1024 * 1024 * 1024) return `${(size / (1024 * 1024)).toFixed(1)} MB`
  return `${(size / (1024 * 1024 * 1024)).toFixed(2)} GB`
}
