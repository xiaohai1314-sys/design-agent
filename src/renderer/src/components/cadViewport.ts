export interface CadViewTransform {
  centerX: number
  centerY: number
  scale: number
}

export function cadScreenToWorld(
  canvas: HTMLCanvasElement | null,
  view: CadViewTransform,
  sx: number,
  sy: number
): [number, number] {
  const w = canvas?.clientWidth ?? 1
  const h = canvas?.clientHeight ?? 1
  return [view.centerX + (sx - w / 2) / view.scale, view.centerY - (sy - h / 2) / view.scale]
}

export function cadWorldToScreen(
  view: CadViewTransform,
  wx: number,
  wy: number,
  w: number,
  h: number
): [number, number] {
  return [(wx - view.centerX) * view.scale + w / 2, h / 2 - (wy - view.centerY) * view.scale]
}
