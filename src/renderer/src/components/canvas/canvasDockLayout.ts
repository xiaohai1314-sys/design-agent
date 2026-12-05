/**
 * 底部悬浮工具坞的窄窗收纳计算（纯函数）：
 * 视口变窄时，次要项按「备注 → 导入交付物」的顺序收进坞内的「更多」菜单，
 * 保证坞不挤压换行、不溢出屏幕。宽度口径为画布视口（坞的定位宿主）宽度。
 */
export interface DockOverflowState {
  /** 「导入交付物」是否直接显示在坞上（false = 收进「更多」） */
  showImport: boolean
  /** 「备注」是否直接显示在坞上（false = 收进「更多」） */
  showNote: boolean
  /** 是否需要显示「更多」按钮（有任一项被收纳时为 true） */
  showMore: boolean
}

/** 全量展开所需的最小视口宽度（坞本体约 690px + 两侧留白） */
export const DOCK_FULL_MIN_WIDTH = 744
/** 收起「备注」后所需的最小视口宽度（再窄则「导入交付物」也收纳） */
export const DOCK_NO_NOTE_MIN_WIDTH = 688

export function resolveDockOverflow(viewportWidth: number): DockOverflowState {
  // 未测得宽度（首帧）按全量展开，避免先收纳再弹出的闪烁
  if (!viewportWidth || viewportWidth >= DOCK_FULL_MIN_WIDTH) {
    return { showImport: true, showNote: true, showMore: false }
  }
  if (viewportWidth >= DOCK_NO_NOTE_MIN_WIDTH) {
    return { showImport: true, showNote: false, showMore: true }
  }
  return { showImport: false, showNote: false, showMore: true }
}

/**
 * 工具坞与右下角小地图的避让计算（纯函数）：
 * 坞居中停靠，中等宽度视口下坞右缘会伸进小地图左缘，且两者同处底部纵向区间，
 * 故按实测的视口宽与坞宽高判定水平重叠；重叠时小地图（连同其上方视图组）
 * 整体上移「坞高 + 间隔」，坞的位置与层级不动。
 * 几何常量与 CanvasParts 的 CanvasMinimap（mapW/mapH、right-3/bottom-3）保持一致。
 */
/** 小地图宽度（CanvasMinimap 的 mapW） */
export const MINIMAP_WIDTH = 168
/** 小地图高度（CanvasMinimap 的 mapH） */
export const MINIMAP_HEIGHT = 108
/** 小地图距视口右/底边的距离（right-3 / bottom-3） */
export const MINIMAP_EDGE = 12
/** 视图组与小地图之间的纵向间隔（视图组 bottom = EDGE + HEIGHT + GAP = 132） */
export const VIEW_GROUP_GAP = 12
/** 坞右缘与小地图左缘之间要求的最小水平净空 */
export const DOCK_MINIMAP_CLEARANCE = 8
/** 避让上移时，小地图底边与坞顶边之间保留的纵向间隔 */
export const DOCK_LIFT_GAP = 16
/** 坞高未测得时的兜底值（胶囊实测约 40px） */
export const DOCK_FALLBACK_HEIGHT = 40

export interface MinimapLiftInput {
  /** 画布视口（坞的定位宿主）实测宽度 */
  viewportWidth: number
  /** 工具坞胶囊实测宽度（随收纳形态变化） */
  dockWidth: number
  /** 工具坞胶囊实测高度 */
  dockHeight: number
}

export interface MinimapLiftState {
  /** 坞右缘是否侵入小地图左缘（含净空要求） */
  overlaps: boolean
  /** 小地图与视图组需要上移的像素数（不重叠为 0） */
  lift: number
}

export function resolveMinimapLift(input: MinimapLiftInput): MinimapLiftState {
  const { viewportWidth, dockWidth, dockHeight } = input
  // 任一宽度未测得（首帧）不避让，避免先移再回的闪烁
  if (!viewportWidth || !dockWidth) return { overlaps: false, lift: 0 }
  // 坞居中停靠：右缘 =（视口宽 + 坞宽）/ 2；小地图左缘 = 视口宽 − 右距 − 图宽
  const dockRight = (viewportWidth + dockWidth) / 2
  const minimapLeft = viewportWidth - MINIMAP_EDGE - MINIMAP_WIDTH
  const overlaps = dockRight + DOCK_MINIMAP_CLEARANCE > minimapLeft
  if (!overlaps) return { overlaps: false, lift: 0 }
  const h = dockHeight > 0 ? dockHeight : DOCK_FALLBACK_HEIGHT
  return { overlaps: true, lift: h + DOCK_LIFT_GAP }
}
