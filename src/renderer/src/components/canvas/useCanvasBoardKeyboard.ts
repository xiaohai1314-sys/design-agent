import React, { useEffect } from 'react'
import type { CanvasNode } from './canvasModel'

interface CanvasBoardKeyboardParams {
  active: boolean
  undo: () => void
  redo: () => void
  resetZoom: () => void
  fitView: () => void
  deleteSelected: () => void
  duplicateSelected: (sourceList?: CanvasNode[]) => void
  groupSelected: () => void
  ungroupSelected: () => void
  nodesRef: { current: CanvasNode[] }
  selectionRef: { current: Set<string> }
  clipboardNodesRef: { current: CanvasNode[] }
  spaceRef: { current: boolean }
  setSpaceDown: React.Dispatch<React.SetStateAction<boolean>>
  setSelection: React.Dispatch<React.SetStateAction<Set<string>>>
  setSearchOpen: React.Dispatch<React.SetStateAction<boolean>>
  setSelectedEdgeId: React.Dispatch<React.SetStateAction<string | null>>
  setMenu: React.Dispatch<React.SetStateAction<{ x: number; y: number; nodeId?: string } | null>>
  setExportMenuOpen: React.Dispatch<React.SetStateAction<boolean>>
  setNotice: React.Dispatch<React.SetStateAction<string | null>>
}

export function useCanvasBoardKeyboard({
  active,
  undo,
  redo,
  resetZoom,
  fitView,
  deleteSelected,
  duplicateSelected,
  groupSelected,
  ungroupSelected,
  nodesRef,
  selectionRef,
  clipboardNodesRef,
  spaceRef,
  setSpaceDown,
  setSelection,
  setSearchOpen,
  setSelectedEdgeId,
  setMenu,
  setExportMenuOpen,
  setNotice
}: CanvasBoardKeyboardParams): void {
  useEffect(() => {
    if (!active) return
    const isTyping = (target: EventTarget | null): boolean => {
      const el = target as HTMLElement | null
      if (!el) return false
      const tag = el.tagName
      return tag === 'INPUT' || tag === 'TEXTAREA' || el.isContentEditable
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (isTyping(event.target)) return
      if (event.code === 'Space') {
        event.preventDefault()
        spaceRef.current = true
        setSpaceDown(true)
        return
      }
      const mod = event.ctrlKey || event.metaKey
      const key = event.key.toLowerCase()
      if (mod && key === 'z') {
        event.preventDefault()
        if (event.shiftKey) redo()
        else undo()
        return
      }
      if (mod && key === 'y') {
        event.preventDefault()
        redo()
        return
      }
      if (mod && key === 'a') {
        event.preventDefault()
        setSelection(new Set(nodesRef.current.map((n) => n.id)))
        return
      }
      if (mod && key === 'f') {
        event.preventDefault()
        setSearchOpen(true)
        return
      }
      if (mod && key === 'd') {
        event.preventDefault()
        duplicateSelected()
        return
      }
      if (mod && key === 'c') {
        const picked = nodesRef.current.filter((n) => selectionRef.current.has(n.id))
        if (picked.length > 0) {
          clipboardNodesRef.current = picked.map((n) => ({ ...n }))
          setNotice(`已复制 ${picked.length} 个画布节点`)
        }
        return
      }
      if (mod && key === 'v' && clipboardNodesRef.current.length > 0) {
        // 剪贴板图片仍由 onPaste 处理；仅有画布节点缓存且用户按下 Ctrl+V 时走节点粘贴
        // 留给 onPaste 判断系统剪贴板是否有图片，避免冲突
        return
      }
      if (mod && key === 'g') {
        event.preventDefault()
        if (event.shiftKey) ungroupSelected()
        else groupSelected()
        return
      }
      if (!mod && key === '0') {
        event.preventDefault()
        resetZoom()
        return
      }
      if (!mod && key === 'f') {
        event.preventDefault()
        fitView()
        return
      }
      if (event.key === 'Delete' || event.key === 'Backspace') {
        event.preventDefault()
        deleteSelected()
        return
      }
      if (event.key === 'Escape') {
        setSelection(new Set())
        setSelectedEdgeId(null)
        setMenu(null)
        setExportMenuOpen(false)
        setSearchOpen(false)
      }
    }
    const onKeyUp = (event: KeyboardEvent): void => {
      if (event.code === 'Space' && spaceRef.current) {
        spaceRef.current = false
        setSpaceDown(false)
      }
    }
    const onBlur = (): void => {
      if (spaceRef.current) {
        spaceRef.current = false
        setSpaceDown(false)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('keyup', onKeyUp)
    window.addEventListener('blur', onBlur)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('keyup', onKeyUp)
      window.removeEventListener('blur', onBlur)
      // 切走或重新挂载时清掉空格平移态，避免回到画布后首击误触发平移
      spaceRef.current = false
      setSpaceDown(false)
    }
  }, [active, deleteSelected, duplicateSelected, fitView, groupSelected, redo, resetZoom, undo, ungroupSelected])
}
