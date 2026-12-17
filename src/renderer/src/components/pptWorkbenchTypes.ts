export interface Box {
  xPct: number
  yPct: number
  wPct: number
  hPct: number
}

export interface DragState {
  elementId: string
  mode: 'move' | 'resize'
  startX: number
  startY: number
  rectW: number
  rectH: number
  orig: Box
  current: Box
}
