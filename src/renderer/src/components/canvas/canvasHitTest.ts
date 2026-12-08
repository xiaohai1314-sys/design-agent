/**
 * 画布命中测试（从 canvasModel 拆出，控制其 800 行预算，ADR #13）。
 */

/** 点击是否落在画布空白（非节点/浮层）：画布板与选择框共用 */
export function isCanvasBackgroundTarget(
  target: EventTarget | null,
  viewport: HTMLElement | null,
  layer: HTMLElement | null
): boolean {
  const el = target as HTMLElement | null
  if (!el) return true
  return el === viewport || el === layer || el.dataset.canvasBg === '1'
}
