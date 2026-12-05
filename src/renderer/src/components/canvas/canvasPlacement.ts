import { getNodesBoundingBox, type CanvasNode } from './canvasModel'

/**
 * 新建节点落点：从视口中心附近寻找与现有节点不重叠的位置。
 * 先试中心，再按同心圈螺旋展开；命中空位返回左上角坐标。
 */
export function findFreeNodePlacement(
  nodes: readonly CanvasNode[],
  size: { w: number; h: number },
  center: { x: number; y: number },
  gap = 32
): { x: number; y: number } {
  const stepX = size.w + gap
  const stepY = size.h + gap
  const collides = (x: number, y: number): boolean =>
    nodes.some(
      (n) =>
        x < n.x + n.w + gap &&
        x + size.w + gap > n.x &&
        y < n.y + n.h + gap &&
        y + size.h + gap > n.y
    )
  const originX = Math.round(center.x - size.w / 2)
  const originY = Math.round(center.y - size.h / 2)
  if (!collides(originX, originY)) return { x: originX, y: originY }
  for (let ring = 1; ring <= 40; ring++) {
    const candidates: Array<{ x: number; y: number }> = []
    for (let k = -ring; k <= ring; k++) {
      candidates.push(
        { x: originX + k * stepX, y: originY - ring * stepY },
        { x: originX + k * stepX, y: originY + ring * stepY },
        { x: originX - ring * stepX, y: originY + k * stepY },
        { x: originX + ring * stepX, y: originY + k * stepY }
      )
    }
    for (const c of candidates) if (!collides(c.x, c.y)) return c
  }
  const bounds = getNodesBoundingBox([...nodes])
  return { x: bounds ? bounds.minX : originX, y: bounds ? bounds.maxY + gap : originY }
}
