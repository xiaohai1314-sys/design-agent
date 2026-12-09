import { useCallback, type MutableRefObject } from 'react'
import { getNodesBoundingBox, type CanvasNode, type CanvasView } from './canvasModel'
import { computeFitView } from './canvasFit'
import { computeFocusView } from './canvasSearch'

/**
 * 视口级操作：适应内容 / 搜索定位 / 缩放 / 重置缩放。
 * 从 CanvasBoard.tsx 抽出，控制其 1700 行冻结线（ADR #13）。
 */
export function useCanvasViewOps(params: {
  viewportRef: MutableRefObject<HTMLDivElement | null>
  viewRef: MutableRefObject<CanvasView>
  nodesRef: MutableRefObject<CanvasNode[]>
  viewportSize: { w: number; h: number }
  applyView: (v: CanvasView) => void
  setSelection: (v: Set<string>) => void
  setSearchOpen: (v: boolean) => void
  flashTimerRef: MutableRefObject<number>
  setFlashNodeId: (v: string | null) => void
  setNotice: (v: string | null) => void
}) {
  const {
    viewportRef,
    viewRef,
    nodesRef,
    viewportSize,
    applyView,
    setSelection,
    setSearchOpen,
    flashTimerRef,
    setFlashNodeId,
    setNotice
  } = params

  const fitView = useCallback(() => {
    const rect = viewportRef.current?.getBoundingClientRect()
    const bounds = getNodesBoundingBox(nodesRef.current)
    if (!rect || !bounds) {
      if (nodesRef.current.length === 0) setNotice('画布为空，没有可适应的内容')
      return
    }
    applyView(computeFitView(bounds, { w: rect.width, h: rect.height }))
  }, [applyView])

  /** 搜索定位：节点平移到视口中心（保持缩放）+ 选中 + 闪烁高亮 */
  const locateNode = useCallback(
    (node: CanvasNode) => {
      const rect = viewportRef.current?.getBoundingClientRect()
      const size = rect ? { w: rect.width, h: rect.height } : viewportSize
      applyView(computeFocusView(node, size, viewRef.current.scale))
      setSelection(new Set([node.id]))
      setSearchOpen(false)
      window.clearTimeout(flashTimerRef.current)
      setFlashNodeId(node.id)
      flashTimerRef.current = window.setTimeout(() => setFlashNodeId(null), 1800)
    },
    [applyView, viewportSize]
  )

  const zoomBy = useCallback(
    (factor: number) => {
      const rect = viewportRef.current?.getBoundingClientRect()
      const v = viewRef.current
      const cx = rect ? rect.width / 2 : 400
      const cy = rect ? rect.height / 2 : 300
      const nextScale = Math.min(4, Math.max(0.1, v.scale * factor))
      const wx = (cx - v.x) / v.scale
      const wy = (cy - v.y) / v.scale
      applyView({ scale: nextScale, x: cx - wx * nextScale, y: cy - wy * nextScale })
    },
    [applyView]
  )

  const resetZoom = useCallback(() => {
    const rect = viewportRef.current?.getBoundingClientRect()
    const v = viewRef.current
    const cx = rect ? rect.width / 2 : 400
    const cy = rect ? rect.height / 2 : 300
    const wx = (cx - v.x) / v.scale
    const wy = (cy - v.y) / v.scale
    applyView({ scale: 1, x: cx - wx, y: cy - wy })
  }, [applyView])

  return { fitView, locateNode, zoomBy, resetZoom }
}
