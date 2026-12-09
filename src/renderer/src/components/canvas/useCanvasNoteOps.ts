import type { MutableRefObject } from 'react'
import {
  defaultNodeSize,
  newNodeId,
  nextZ,
  type CanvasNode,
  type NoteTone
} from './canvasModel'
import { findFreeNodePlacement } from './canvasPlacement'

/**
 * 便签与重命名：新建便签 / 改内容 / 改色调 / 开始重命名 / 提交重命名。
 * 从 CanvasBoard.tsx 抽出，控制其 1700 行冻结线（ADR #13）。
 */
export function useCanvasNoteOps(params: {
  viewportRef: MutableRefObject<HTMLDivElement | null>
  nodesRef: MutableRefObject<CanvasNode[]>
  clientToWorld: (clientX: number, clientY: number) => { x: number; y: number }
  applyGraph: (nextNodes: CanvasNode[]) => void
  pushHistory: () => void
  setSelection: (v: Set<string>) => void
  renamingId: string | null
  renameValue: string
  setRenamingId: (v: string | null) => void
  setRenameValue: (v: string) => void
}) {
  const {
    viewportRef,
    nodesRef,
    clientToWorld,
    applyGraph,
    pushHistory,
    setSelection,
    renamingId,
    renameValue,
    setRenamingId,
    setRenameValue
  } = params

  const addNote = (tone: NoteTone = 'amber'): void => {
    const size = defaultNodeSize('note')
    const rect = viewportRef.current?.getBoundingClientRect()
    const center = rect
      ? clientToWorld(rect.left + rect.width / 2, rect.top + rect.height / 2)
      : { x: 120, y: 120 }
    const pos = findFreeNodePlacement(nodesRef.current, size, center)
    pushHistory()
    const node: CanvasNode = {
      id: newNodeId(),
      type: 'note',
      tone,
      x: pos.x,
      y: pos.y,
      w: size.w,
      h: size.h,
      z: nextZ(nodesRef.current),
      title: '设计备注',
      note: '',
      createdAt: Date.now()
    }
    applyGraph([...nodesRef.current, node])
    setSelection(new Set([node.id]))
  }

  const updateNote = (id: string, note: string): void => {
    applyGraph(nodesRef.current.map((node) => (node.id === id ? { ...node, note } : node)))
  }

  const updateNoteTone = (id: string, tone: NoteTone): void => {
    pushHistory()
    applyGraph(nodesRef.current.map((node) => (node.id === id ? { ...node, tone } : node)))
  }

  const startRename = (node: CanvasNode): void => {
    setRenamingId(node.id)
    setRenameValue(node.title || '分组')
  }

  const commitRename = (): void => {
    const id = renamingId
    if (!id) return
    const next = renameValue.trim() || '分组'
    pushHistory()
    applyGraph(nodesRef.current.map((node) => (node.id === id ? { ...node, title: next } : node)))
    setRenamingId(null)
  }

  return { addNote, updateNote, updateNoteTone, startRename, commitRename }
}
