import { useCallback } from 'react'
import {
  baseName,
  parseCanvasJson,
  serializeCanvas,
  type CanvasEdge,
  type CanvasNode,
  type CanvasView
} from './canvasModel'
import { buildPackageManifest, buildPackagePlan, mergeImportedBoard } from './canvasPackage'

export interface CanvasPackageDeps {
  scope: 'task' | 'global'
  workspaceRoot?: string
  activeTaskTitle?: string
  nodesRef: React.MutableRefObject<CanvasNode[]>
  edgesRef: React.MutableRefObject<CanvasEdge[]>
  viewRef: React.MutableRefObject<CanvasView>
  applyGraph: (nextNodes: CanvasNode[], nextEdges?: CanvasEdge[]) => void
  pushHistory: () => void
  setNotice: (v: string | null) => void
  setSelection: (v: Set<string>) => void
}

/**
 * 整板打包导出/导入（第 8 项）：导出把全部节点原图 + 板子结构 + 节点配方摘录
 * 打成一个 zip；导入把包解到当前作用域的画布资产目录后合并进当前板
 * （id 全部重发、整体偏移到现有内容右侧，不覆盖已有节点）。
 */
export function useCanvasPackage(deps: CanvasPackageDeps): {
  exportPackage: () => Promise<void>
  importPackage: () => Promise<void>
} {
  const { nodesRef, edgesRef, applyGraph, pushHistory, setNotice, setSelection } = deps

  const exportPackage = useCallback(async () => {
    const nodes = nodesRef.current
    if (nodes.length === 0) {
      setNotice('画布为空，无法导出整板包')
      return
    }
    const state = {
      version: 2 as const,
      nodes,
      edges: edgesRef.current,
      view: deps.viewRef.current,
      updatedAt: Date.now()
    }
    const plan = buildPackagePlan(state)
    const manifest = buildPackageManifest(plan, Date.now())
    const result = await window.designAgent.canvas.exportPackage({
      raw: serializeCanvas(plan.board),
      manifest: JSON.stringify(manifest, null, 2),
      assets: plan.assets,
      suggestedName: `${deps.activeTaskTitle || 'AI画布'}_整板包.zip`
    })
    if (result.ok && result.savedPath) {
      const missing = result.missingFiles?.length ?? 0
      setNotice(
        missing > 0
          ? `整板包已导出（${plan.assets.length - missing}/${plan.assets.length} 个文件打包成功，${missing} 个源文件缺失未打包）：${baseName(result.savedPath)}`
          : `整板包已导出（${plan.assets.length} 个文件）：${baseName(result.savedPath)}`
      )
    } else if (!result.canceled) {
      setNotice(result.error || '整板包导出失败')
    }
  }, [deps.activeTaskTitle, edgesRef, nodesRef, setNotice])

  const importPackage = useCallback(async () => {
    const result = await window.designAgent.canvas.importPackage({
      scope: deps.scope,
      rootDir: deps.workspaceRoot
    })
    if (!result.ok) {
      if (!result.canceled) setNotice(result.error || '整板包导入失败')
      return
    }
    const imported = parseCanvasJson(result.boardRaw)
    if (!imported) {
      setNotice('整板包内的画布数据无法解析，导入中止')
      return
    }
    pushHistory()
    const current = {
      version: 2 as const,
      nodes: nodesRef.current,
      edges: edgesRef.current,
      view: deps.viewRef.current,
      updatedAt: Date.now()
    }
    const merged = mergeImportedBoard(current, imported, result.pathMap ?? {})
    applyGraph(merged.state.nodes, merged.state.edges)
    setSelection(new Set())
    setNotice(
      merged.unresolved.length > 0
        ? `已导入 ${merged.importedCount} 个节点（${merged.unresolved.length} 个包内文件未能还原，节点路径待手动修复）`
        : `已导入 ${merged.importedCount} 个节点到当前画布`
    )
  }, [applyGraph, deps.scope, deps.workspaceRoot, edgesRef, nodesRef, pushHistory, setNotice, setSelection])

  return { exportPackage, importPackage }
}
