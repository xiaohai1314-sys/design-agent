import React, { useCallback, useEffect } from 'react'
import { createNodeFromPath, nextZ, type CanvasEdge, type CanvasNode } from './canvasModel'
import type { CanvasScope } from './canvasBoardTypes'

interface CanvasBoardFileDropParams {
  activeTaskId: string | null
  active: boolean
  applyGraph: (nextNodes: CanvasNode[], nextEdges?: CanvasEdge[]) => void
  pushHistory: () => void
  nodesRef: { current: CanvasNode[] }
  setSelection: React.Dispatch<React.SetStateAction<Set<string>>>
  clipboardNodesRef: { current: CanvasNode[] }
  duplicateSelected: (sourceList?: CanvasNode[]) => void
  clientToWorld: (clientX: number, clientY: number) => { x: number; y: number }
  viewportRef: { current: HTMLDivElement | null }
  scope: CanvasScope
  workspaceRoot?: string
  setNotice: React.Dispatch<React.SetStateAction<string | null>>
}

export function useCanvasBoardFileDrop({
  activeTaskId,
  active,
  applyGraph,
  pushHistory,
  nodesRef,
  setSelection,
  clipboardNodesRef,
  duplicateSelected,
  clientToWorld,
  viewportRef,
  scope,
  workspaceRoot,
  setNotice
}: CanvasBoardFileDropParams) {
  const addFilesAt = useCallback(
    (items: Array<{ path: string; title: string }>, at?: { x: number; y: number }) => {
      if (items.length === 0) return
      pushHistory()
      const baseX = at?.x ?? 80
      const baseY = at?.y ?? 80
      const startZ = nextZ(nodesRef.current)
      const added = items.map((item, index) =>
        createNodeFromPath(
          item.path,
          item.title,
          baseX + (index % 4) * 304,
          baseY + Math.floor(index / 4) * 236,
          startZ + index,
          { taskId: activeTaskId ?? undefined }
        )
      )
      applyGraph([...nodesRef.current, ...added])
      setSelection(new Set(added.map((node) => node.id)))
    },
    [activeTaskId, applyGraph, pushHistory]
  )

  // 粘贴：系统剪贴板有图片时存图上板，否则若有复制的画布节点则粘贴节点
  useEffect(() => {
    if (!active) return
    const onPaste = (event: ClipboardEvent): void => {
      const target = event.target as HTMLElement | null
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) {
        return
      }
      const items = Array.from(event.clipboardData?.items ?? [])
      const imageItem = items.find((item) => item.type.startsWith('image/'))
      if (imageItem) {
        const blob = imageItem.getAsFile()
        if (!blob) return
        event.preventDefault()
        const reader = new FileReader()
        reader.onload = async () => {
          const dataUrl = String(reader.result ?? '')
          const base64 = dataUrl.replace(/^data:image\/[a-z0-9+.-]+;base64,/i, '')
          if (!base64) return
          const attachment = await window.designAgent.agent.writeTempImage({
            base64,
            name: `clipboard_${Date.now()}.png`,
            rootDir: workspaceRoot
          })
          const rect = viewportRef.current?.getBoundingClientRect()
          const at = rect
            ? clientToWorld(rect.left + rect.width / 2, rect.top + rect.height / 2)
            : { x: 120, y: 120 }
          addFilesAt([{ path: attachment.path, title: attachment.name }], at)
        }
        reader.readAsDataURL(blob)
        return
      }
      if (clipboardNodesRef.current.length > 0) {
        event.preventDefault()
        duplicateSelected(clipboardNodesRef.current)
      }
    }
    window.addEventListener('paste', onPaste)
    return () => window.removeEventListener('paste', onPaste)
  }, [active, addFilesAt, clientToWorld, duplicateSelected, workspaceRoot])

  // 拖拽文件进画布：自动通过 importAsset 本地化外部文件，彻底解决重启后丢授权变灰
  const onDrop = async (event: React.DragEvent): Promise<void> => {
    event.preventDefault()
    const files = Array.from(event.dataTransfer.files)
    if (files.length === 0) return
    const world = clientToWorld(event.clientX, event.clientY)
    const items: Array<{ path: string; title: string }> = []
    const failed: string[] = []
    let copiedCount = 0
    for (const file of files) {
      const rawPath = (await window.designAgent.app?.getPathForFile(file)) || ''
      if (!rawPath) continue
      const imported = await window.designAgent.canvas.importAsset({
        sourcePath: rawPath,
        scope,
        rootDir: workspaceRoot
      })
      if (imported.ok && imported.path) {
        if (imported.copied) copiedCount += 1
        items.push({ path: imported.path, title: file.name })
      } else {
        failed.push(`${file.name}${imported.error ? `（${imported.error}）` : ''}`)
      }
    }
    addFilesAt(items, world)
    if (failed.length > 0) {
      setNotice(`未添加：${failed.slice(0, 2).join('；')}${failed.length > 2 ? ' 等' : ''}`)
    } else if (copiedCount > 0) {
      setNotice(`已导入 ${items.length} 个文件（${copiedCount} 个外部资产已归档到画布目录）`)
    }
  }

  return { onDrop }
}
