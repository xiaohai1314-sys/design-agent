import { useCallback, type MutableRefObject } from 'react'
import {
  alignSelectedNodes,
  newNodeId,
  nextZ,
  type AlignMode,
  type CanvasEdge,
  type CanvasNode
} from './canvasModel'

/**
 * 选中节点的编辑操作：删除 / 复制 / 锁定 / 分组 / 解组 / 置顶 / 对齐。
 * 从 CanvasBoard.tsx 抽出，控制其 1700 行冻结线（ADR #13）。
 */
export function useCanvasSelectionOps(params: {
  applyGraph: (nextNodes: CanvasNode[], nextEdges?: CanvasEdge[]) => void
  pushHistory: () => void
  nodesRef: MutableRefObject<CanvasNode[]>
  edgesRef: MutableRefObject<CanvasEdge[]>
  selectionRef: MutableRefObject<Set<string>>
  selectedEdgeRef: MutableRefObject<string | null>
  setSelection: (v: Set<string>) => void
  setSelectedEdgeId: (v: string | null) => void
  setNotice: (v: string | null) => void
}) {
  const {
    applyGraph,
    pushHistory,
    nodesRef,
    edgesRef,
    selectionRef,
    selectedEdgeRef,
    setSelection,
    setSelectedEdgeId,
    setNotice
  } = params

  const deleteSelected = useCallback(() => {
    if (selectedEdgeRef.current) {
      pushHistory()
      applyGraph(
        nodesRef.current,
        edgesRef.current.filter((e) => e.id !== selectedEdgeRef.current)
      )
      setSelectedEdgeId(null)
      return
    }
    const sel = selectionRef.current
    if (sel.size === 0) return
    const deletable = new Set(
      nodesRef.current.filter((n) => sel.has(n.id) && !n.locked).map((n) => n.id)
    )
    if (deletable.size === 0) {
      setNotice('选中节点已锁定，请先右键解锁')
      return
    }
    pushHistory()
    const remainingNodes = nodesRef.current
      .filter((node) => !deletable.has(node.id))
      .map((node) => (node.groupId && deletable.has(node.groupId) ? { ...node, groupId: undefined } : node))
    const remainingEdges = edgesRef.current.filter(
      (edge) => !deletable.has(edge.from) && !deletable.has(edge.to)
    )
    applyGraph(remainingNodes, remainingEdges)
    setSelection(new Set([...sel].filter((id) => !deletable.has(id))))
  }, [applyGraph, pushHistory])

  const duplicateSelected = useCallback(
    (sourceList?: CanvasNode[]) => {
      const targets =
        sourceList ?? nodesRef.current.filter((n) => selectionRef.current.has(n.id) && n.status !== 'generating')
      if (targets.length === 0) return
      pushHistory()
      let z = nextZ(nodesRef.current)
      const idMap = new Map<string, string>()
      for (const n of targets) idMap.set(n.id, newNodeId())
      const clones: CanvasNode[] = targets.map((n) => ({
        ...n,
        id: idMap.get(n.id)!,
        x: n.x + 28,
        y: n.y + 28,
        z: z++,
        locked: false,
        groupId: n.groupId ? idMap.get(n.groupId) : undefined,
        createdAt: Date.now()
      }))
      applyGraph([...nodesRef.current, ...clones])
      setSelection(new Set(clones.map((c) => c.id)))
    },
    [applyGraph, pushHistory]
  )

  const toggleLockSelected = useCallback(
    (nodeId?: string) => {
      const ids = nodeId ? new Set([nodeId]) : selectionRef.current
      if (ids.size === 0) return
      const anyUnlocked = nodesRef.current.some((n) => ids.has(n.id) && !n.locked)
      pushHistory()
      applyGraph(
        nodesRef.current.map((n) => (ids.has(n.id) ? { ...n, locked: anyUnlocked } : n))
      )
      setNotice(anyUnlocked ? '已锁定节点（防误拖）' : '已解锁节点')
    },
    [applyGraph, pushHistory]
  )

  const groupSelected = useCallback(() => {
    const sel = nodesRef.current.filter(
      (node) => selectionRef.current.has(node.id) && node.type !== 'group' && node.status !== 'generating'
    )
    if (sel.length < 2) {
      setNotice('至少选中两个节点才能分组')
      return
    }
    pushHistory()
    const minX = Math.min(...sel.map((n) => n.x)) - 20
    const minY = Math.min(...sel.map((n) => n.y)) - 44
    const maxX = Math.max(...sel.map((n) => n.x + n.w)) + 20
    const maxY = Math.max(...sel.map((n) => n.y + n.h)) + 20
    const group: CanvasNode = {
      id: newNodeId(),
      type: 'group',
      x: minX,
      y: minY,
      w: maxX - minX,
      h: maxY - minY,
      z: Math.max(0, Math.min(...sel.map((n) => n.z)) - 1),
      title: '方案分组',
      createdAt: Date.now()
    }
    const selIds = new Set(sel.map((n) => n.id))
    applyGraph([
      ...nodesRef.current.map((node) => (selIds.has(node.id) ? { ...node, groupId: group.id } : node)),
      group
    ])
    setSelection(new Set([group.id]))
  }, [applyGraph, pushHistory])

  const ungroupSelected = useCallback(() => {
    const groups = nodesRef.current.filter(
      (node) => node.type === 'group' && selectionRef.current.has(node.id)
    )
    if (groups.length === 0) return
    pushHistory()
    const ids = new Set(groups.map((g) => g.id))
    applyGraph(
      nodesRef.current
        .filter((node) => !ids.has(node.id))
        .map((node) => (node.groupId && ids.has(node.groupId) ? { ...node, groupId: undefined } : node))
    )
    setSelection(new Set())
  }, [applyGraph, pushHistory])

  const bringToFront = useCallback(
    (id?: string) => {
      const targets = id ? [id] : [...selectionRef.current]
      if (targets.length === 0) return
      pushHistory()
      let z = nextZ(nodesRef.current)
      const set = new Set(targets)
      applyGraph(nodesRef.current.map((node) => (set.has(node.id) ? { ...node, z: z++ } : node)))
    },
    [applyGraph, pushHistory]
  )

  const handleAlign = useCallback(
    (mode: AlignMode) => {
      if (selectionRef.current.size < 2) return
      pushHistory()
      applyGraph(alignSelectedNodes(nodesRef.current, selectionRef.current, mode))
    },
    [applyGraph, pushHistory]
  )

  return {
    deleteSelected,
    duplicateSelected,
    toggleLockSelected,
    groupSelected,
    ungroupSelected,
    bringToFront,
    handleAlign
  }
}
