import type { OpeningType, PlanDoc, Pt } from './planReviewModel'

// ---------------------------------------------------------------------------
// 平面审核共享类型与常量（PlanReviewModal / PlanSidePanel 共用，P1-2 外移）
// ---------------------------------------------------------------------------

export type Tool = 'select' | 'wall' | 'door' | 'window' | 'column' | 'room'
export type SideTab = 'props' | 'roof' | 'site' | 'issues' | 'layers'

/** 正在画的屋顶：轮廓是一串点（点回第一个点闭合），屋脊是两点 */
export interface RoofDraw {
  id: string
  kind: 'outline' | 'ridge'
  points: Pt[]
}

/** 正在画的室外场地构件：台阶/雨篷/壁柱点对角两点成矩形，坡道点折线（回车或点完成结束） */
export interface SiteDraw {
  kind: 'step' | 'ramp' | 'canopy' | 'pilaster'
  points: Pt[]
}

/** 拖动中的操作：开始时记下底稿，拖动时每帧从底稿重算，松手才进历史 */
export type Drag =
  | { kind: 'pan'; startClient: Pt; startView: View }
  | { kind: 'wall-end'; id: string; end: 'start' | 'end'; base: PlanDoc }
  | { kind: 'wall-move'; id: string; grab: Pt; base: PlanDoc }
  | { kind: 'opening'; id: string; grabT: number; base: PlanDoc }
  | { kind: 'column'; id: string; grab: Pt; base: PlanDoc }
  | { kind: 'room-seed'; id: string; base: PlanDoc }
  | { kind: 'room-vertex'; id: string; index: number; base: PlanDoc }
  | { kind: 'roof-vertex'; id: string; index: number; base: PlanDoc }
  | { kind: 'roof-ridge'; id: string; end: 0 | 1; base: PlanDoc }
  | { kind: 'site-step'; id: string; grab: Pt; base: PlanDoc }
  | { kind: 'site-ramp'; id: string; grab: Pt; base: PlanDoc }
  | { kind: 'site-canopy'; id: string; grab: Pt; base: PlanDoc }
  | { kind: 'site-trim'; id: string; grab: Pt; base: PlanDoc }

export interface View {
  x: number
  y: number
  w: number
  h: number
}

export const OPENING_COLORS: Record<OpeningType, string> = { door: '#ea580c', window: '#2563eb', passage: '#dc2626' }
export const OPENING_LABELS: Record<OpeningType, string> = { door: '门', window: '窗', passage: '过道' }
