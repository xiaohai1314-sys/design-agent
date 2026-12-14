import React, { useCallback } from 'react'
import type { CanvasEdge, CanvasNode, CanvasView } from './canvasModel'

export interface HistorySnapshot {
  nodes: CanvasNode[]
  edges: CanvasEdge[]
}

interface CanvasBoardHistoryParams {
  nodesRef: { current: CanvasNode[] }
  edgesRef: { current: CanvasEdge[] }
  viewRef: { current: CanvasView }
  pastRef: { current: HistorySnapshot[] }
  futureRef: { current: HistorySnapshot[] }
  setNodes: React.Dispatch<React.SetStateAction<CanvasNode[]>>
  setEdges: React.Dispatch<React.SetStateAction<CanvasEdge[]>>
  setView: React.Dispatch<React.SetStateAction<CanvasView>>
  setSelection: React.Dispatch<React.SetStateAction<Set<string>>>
  setSelectedEdgeId: React.Dispatch<React.SetStateAction<string | null>>
  setHistoryCounts: React.Dispatch<React.SetStateAction<{ past: number; future: number }>>
}

export function useCanvasBoardHistory({
  nodesRef,
  edgesRef,
  viewRef,
  pastRef,
  futureRef,
  setNodes,
  setEdges,
  setView,
  setSelection,
  setSelectedEdgeId,
  setHistoryCounts
}: CanvasBoardHistoryParams) {
  const applyGraph = useCallback((nextNodes: CanvasNode[], nextEdges?: CanvasEdge[]) => {
    nodesRef.current = nextNodes
    setNodes(nextNodes)
    if (nextEdges !== undefined) {
      edgesRef.current = nextEdges
      setEdges(nextEdges)
    }
  }, [])

  const applyView = useCallback((next: CanvasView) => {
    viewRef.current = next
    setView(next)
  }, [])

  const pushHistory = useCallback(() => {
    pastRef.current.push({
      nodes: nodesRef.current.map((n) => ({ ...n })),
      edges: edgesRef.current.map((e) => ({ ...e }))
    })
    if (pastRef.current.length > 50) pastRef.current.shift()
    futureRef.current = []
    setHistoryCounts({ past: pastRef.current.length, future: 0 })
  }, [])

  const undo = useCallback(() => {
    const prev = pastRef.current.pop()
    if (!prev) return
    futureRef.current.push({
      nodes: nodesRef.current.map((n) => ({ ...n })),
      edges: edgesRef.current.map((e) => ({ ...e }))
    })
    applyGraph(prev.nodes, prev.edges)
    setSelection(new Set())
    setSelectedEdgeId(null)
    setHistoryCounts({ past: pastRef.current.length, future: futureRef.current.length })
  }, [applyGraph])

  const redo = useCallback(() => {
    const next = futureRef.current.pop()
    if (!next) return
    pastRef.current.push({
      nodes: nodesRef.current.map((n) => ({ ...n })),
      edges: edgesRef.current.map((e) => ({ ...e }))
    })
    applyGraph(next.nodes, next.edges)
    setSelection(new Set())
    setSelectedEdgeId(null)
    setHistoryCounts({ past: pastRef.current.length, future: futureRef.current.length })
  }, [applyGraph])

  return { applyGraph, applyView, pushHistory, undo, redo }
}
