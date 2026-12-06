import { useEffect, useRef } from 'react'
import { getNodesBoundingBox, type CanvasNode, type CanvasView } from './canvasModel'
import { computeFitView } from './canvasFit'

interface Params {
  viewportRef: React.RefObject<HTMLDivElement | null>
  nodesRef: React.MutableRefObject<CanvasNode[]>
  viewRef: React.MutableRefObject<CanvasView>
  applyView: (view: CanvasView) => void
  onSize: (size: { w: number; h: number }) => void
  /** 供载入/切任务后手动触发一次适配 */
  fitRef: React.MutableRefObject<(w: number, h: number) => void>
}

/**
 * 监听画布视口尺寸：上报给小地图，并在窗口变小或首次可见时，
 * 若节点内容已越出视口就等比缩进视口，避免小窗口下节点飘到界外。
 * 内容本来就在视口内时不动视图，保留用户自己的缩放/平移。
 */
export function useCanvasViewportFit(params: Params): void {
  const { viewportRef, nodesRef, viewRef, applyView, onSize, fitRef } = params
  const sizeRef = useRef({ w: 0, h: 0 })

  fitRef.current = (w: number, h: number): void => {
    if (w <= 0 || h <= 0) return
    const bounds = getNodesBoundingBox(nodesRef.current)
    if (!bounds) return
    const view = viewRef.current
    const scale = view.scale > 0 ? view.scale : 1
    const visLeft = -view.x / scale
    const visTop = -view.y / scale
    const fullyVisible =
      bounds.minX >= visLeft &&
      bounds.minY >= visTop &&
      bounds.maxX <= visLeft + w / scale &&
      bounds.maxY <= visTop + h / scale
    if (fullyVisible) return
    applyView(computeFitView(bounds, { w, h }))
  }

  useEffect(() => {
    const el = viewportRef.current
    if (!el) return
    const update = (): void => {
      const r = el.getBoundingClientRect()
      const w = r.width
      const h = r.height
      onSize({ w, h })
      if (w <= 0 || h <= 0) return
      const prev = sizeRef.current
      const firstMeasure = prev.w === 0 || prev.h === 0
      const shrunk = !firstMeasure && (w < prev.w - 1 || h < prev.h - 1)
      if (firstMeasure || shrunk) fitRef.current(w, h)
      sizeRef.current = { w, h }
    }
    update()
    const observer = new ResizeObserver(update)
    observer.observe(el)
    return () => observer.disconnect()
  }, [viewportRef, applyView, onSize, fitRef, nodesRef, viewRef])
}
