import {
  baseName,
  getNodesBoundingBox,
  newEdgeId,
  newNodeId,
  type CanvasEdge,
  type CanvasNode,
  type CanvasState
} from './canvasModel'

/**
 * 整板打包（导出/导入）的纯逻辑：
 * - 导出：收集全部节点引用的本地文件（节点 path + compare 前后图），去重后分配
 *   包内相对路径 assets/<序号>_<文件名>，板子 JSON 里的路径改写为包内路径；
 *   generate 节点上的提示词/模版/渲染参数即节点关联的配方数据，一并摘出。
 * - 导入：主进程把包内文件解到目标画布资产目录并回传 pathMap，本模块负责
 *   路径回填、id 全部重发（避免与现有板冲突）、分组/血缘引用重映射、
 *   整体偏移到现有内容右下方后合并。
 */

export const CANVAS_PACKAGE_FORMAT = 'design-agent/canvas-package@1'

export interface PackageAssetPlan {
  sourcePath: string
  packagePath: string
}

export interface PackageRecipe {
  nodeId: string
  prompt?: string
  templateName?: string
  panorama?: boolean
  renderSelection?: CanvasNode['renderSelection']
  /** 第二批生成节点模式与参数（整板打包时保留配方语义） */
  generateMode?: CanvasNode['generateMode']
  upscaleFactor?: number
  upscaleSharpen?: boolean
  stylePreset?: string
  angles?: string[]
  storyboardShots?: number
  storyboardCollage?: boolean
  /** 可选项 6：叠加混合 / 通道迁移 / 平面填色参数 */
  blendMode?: CanvasNode['blendMode']
  blendOpacity?: number
  channelMode?: CanvasNode['channelMode']
  channelStrength?: number
  planPalette?: string
  threeViewConsistent?: boolean
}

export interface PackagePlan {
  assets: PackageAssetPlan[]
  /** 路径已改写为包内相对路径的板子（写进 board.json） */
  board: CanvasState
  /** 引用了但源文件路径为空/重复未打包的说明（当前仅记录未打包的 compare 缺失等） */
  missing: string[]
  recipes: PackageRecipe[]
}

function sanitizeFileName(name: string): string {
  return name.replace(/[<>:"/\\|?*]/g, '_').slice(0, 64) || 'asset'
}

/** Windows 路径归一化：大小写、点段、分隔符统一，供同源去重（保留原字符串作为导出源路径） */
export function canonicalAssetPath(sourcePath: string): string {
  const forward = sourcePath.replace(/\\/g, '/').toLowerCase()
  const parts: string[] = []
  for (const part of forward.split('/')) {
    if (!part || part === '.') continue
    if (part === '..') { parts.pop(); continue }
    parts.push(part)
  }
  return parts.join('/')
}

/** 收集一个节点引用的全部文件路径（主 path + compare 前后图） */
export function nodeFilePaths(node: CanvasNode): string[] {
  const paths: string[] = []
  if (node.path) paths.push(node.path)
  if (node.compare) {
    paths.push(node.compare.beforePath)
    paths.push(node.compare.afterPath)
  }
  return paths
}

export function buildPackagePlan(state: CanvasState): PackagePlan {
  const bySource = new Map<string, string>()
  const assets: PackageAssetPlan[] = []
  const packagePathFor = (sourcePath: string): string => {
    const key = canonicalAssetPath(sourcePath)
    const existing = bySource.get(key)
    if (existing) return existing
    const packagePath = `assets/${assets.length + 1}_${sanitizeFileName(baseName(sourcePath))}`
    bySource.set(key, packagePath)
    assets.push({ sourcePath, packagePath })
    return packagePath
  }

  const nodes = state.nodes.map((node) => {
    const next: CanvasNode = { ...node }
    if (next.path) next.path = packagePathFor(next.path)
    if (next.compare) {
      next.compare = {
        ...next.compare,
        beforePath: packagePathFor(next.compare.beforePath),
        afterPath: packagePathFor(next.compare.afterPath)
      }
    }
    return next
  })

  const recipes: PackageRecipe[] = state.nodes
    .filter((n) => n.type === 'generate')
    .map((n) => ({
      nodeId: n.id,
      prompt: n.prompt,
      templateName: n.templateName,
      panorama: n.panorama,
      renderSelection: n.renderSelection,
      ...(n.generateMode ? { generateMode: n.generateMode } : {}),
      ...(n.upscaleFactor !== undefined ? { upscaleFactor: n.upscaleFactor } : {}),
      ...(n.upscaleSharpen !== undefined ? { upscaleSharpen: n.upscaleSharpen } : {}),
      ...(n.stylePreset ? { stylePreset: n.stylePreset } : {}),
      ...(n.angles ? { angles: [...n.angles] } : {}),
      ...(n.storyboardShots !== undefined ? { storyboardShots: n.storyboardShots } : {}),
      ...(n.storyboardCollage !== undefined ? { storyboardCollage: n.storyboardCollage } : {}),
      ...(n.blendMode !== undefined ? { blendMode: n.blendMode } : {}),
      ...(n.blendOpacity !== undefined ? { blendOpacity: n.blendOpacity } : {}),
      ...(n.channelMode !== undefined ? { channelMode: n.channelMode } : {}),
      ...(n.channelStrength !== undefined ? { channelStrength: n.channelStrength } : {}),
      ...(n.planPalette ? { planPalette: n.planPalette } : {}),
      ...(n.threeViewConsistent !== undefined ? { threeViewConsistent: n.threeViewConsistent } : {})
    }))

  return {
    assets,
    board: { ...state, nodes, updatedAt: Date.now() },
    missing: [],
    recipes
  }
}

export interface PackageManifest {
  format: typeof CANVAS_PACKAGE_FORMAT
  exportedAt: number
  files: PackageAssetPlan[]
  recipes: PackageRecipe[]
  missing: string[]
}

export function buildPackageManifest(plan: PackagePlan, exportedAt: number): PackageManifest {
  return {
    format: CANVAS_PACKAGE_FORMAT,
    exportedAt,
    files: plan.assets,
    recipes: plan.recipes,
    missing: plan.missing
  }
}

/**
 * 导入合并（纯函数）：imported 的路径先经 pathMap 回填为本机绝对路径（不在
 * pathMap 里的包内路径保持原样并计入 unresolved），然后全部 id 重发、
 * groupId/sourceNodeIds 按旧→新映射改写，整体平移到 current 内容包围盒的
 * 右下方（空板则放在 80,80），与 current 合并返回新状态。
 */
export function mergeImportedBoard(
  current: CanvasState,
  imported: CanvasState,
  pathMap: Record<string, string>
): { state: CanvasState; importedCount: number; unresolved: string[] } {
  const unresolved: string[] = []
  const resolvePath = (p: string): string => {
    const hit = pathMap[p]
    if (hit) return hit
    if (p.startsWith('assets/')) {
      unresolved.push(p)
      return ''
    }
    return p
  }

  const idMap = new Map<string, string>()
  for (const n of imported.nodes) idMap.set(n.id, newNodeId())

  const importedBounds = getNodesBoundingBox(imported.nodes)
  const currentBounds = getNodesBoundingBox(current.nodes)
  let dx = 0
  let dy = 0
  if (importedBounds) {
    if (currentBounds) {
      dx = currentBounds.maxX + 60 - importedBounds.minX
      dy = currentBounds.minY - importedBounds.minY
    } else {
      dx = 80 - importedBounds.minX
      dy = 80 - importedBounds.minY
    }
  }
  const baseZ = current.nodes.reduce((max, n) => Math.max(max, n.z), 0)

  const nodes: CanvasNode[] = imported.nodes.map((node, idx) => {
    const next: CanvasNode = {
      ...node,
      id: idMap.get(node.id)!,
      x: node.x + dx,
      y: node.y + dy,
      z: baseZ + idx + 1,
      groupId: node.groupId ? idMap.get(node.groupId) : undefined,
      sourceNodeIds: node.sourceNodeIds
        ?.map((id) => idMap.get(id))
        .filter((id): id is string => Boolean(id)),
      createdAt: Date.now()
    }
    if (next.path) next.path = resolvePath(next.path)
    if (next.compare) {
      next.compare = {
        ...next.compare,
        beforePath: resolvePath(next.compare.beforePath),
        afterPath: resolvePath(next.compare.afterPath)
      }
    }
    return next
  })

  const edges: CanvasEdge[] = imported.edges
    .filter((e) => idMap.has(e.from) && idMap.has(e.to))
    .map((e) => ({ ...e, id: newEdgeId(), from: idMap.get(e.from)!, to: idMap.get(e.to)! }))

  return {
    state: {
      version: 2,
      nodes: [...current.nodes, ...nodes],
      edges: [...current.edges, ...edges],
      view: current.view,
      updatedAt: Date.now()
    },
    importedCount: nodes.length,
    unresolved
  }
}
