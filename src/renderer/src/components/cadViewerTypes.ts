import type { CadSnapPoint } from '@shared/ipc'

export interface CadBoxAnnotation {
  id: string
  x0: number
  y0: number
  x1: number
  y1: number
  note: string
}

export interface DynamicSnapPoint {
  x: number
  y: number
  kind: CadSnapPoint['kind'] | 'intersection' | 'perpendicular'
  layer: string
}

export type CadToolMode = 'pan' | 'measure' | 'area' | 'annotate' | 'inspect'
