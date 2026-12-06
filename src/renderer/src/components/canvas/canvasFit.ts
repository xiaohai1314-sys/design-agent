import type { CanvasView } from './canvasModel'

/**
 * 计算让节点包围盒完整落在视口内的视图（等比缩放 + 居中）。
 * 自动适配与「适应画布」按钮共用，避免两处公式漂移。
 */
export function computeFitView(
  bounds: { minX: number; minY: number; width: number; height: number },
  viewport: { w: number; h: number },
  options: { pad?: number; topPad?: number; maxScale?: number; minScale?: number } = {}
): CanvasView {
  const pad = options.pad ?? 72
  const topPad = options.topPad ?? 48
  const maxScale = options.maxScale ?? 1.1
  const minScale = options.minScale ?? 0.1
  const scale = Math.max(
    minScale,
    Math.min(
      (viewport.w - pad * 2) / Math.max(1, bounds.width),
      (viewport.h - pad * 2 - 56) / Math.max(1, bounds.height),
      maxScale
    )
  )
  return {
    scale,
    x: (viewport.w - bounds.width * scale) / 2 - bounds.minX * scale,
    y: (viewport.h - topPad - bounds.height * scale) / 2 - bounds.minY * scale
  }
}
