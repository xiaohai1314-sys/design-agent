/** CAD 预览与模型预览结果的共享类型。由 ipc.ts 统一转出。 */
export interface CadLayerInfo {
  name: string
  color: string
  visible: boolean
  entityCount: number
}

export type CadPolylineEntity = {
  kind: 'polyline'
  layer: string
  color?: string
  closed: boolean
  dashed?: boolean
  pts: Array<[number, number]>
}

export type CadCircleEntity = {
  kind: 'circle'
  layer: string
  color?: string
  cx: number
  cy: number
  r: number
}

export type CadArcEntity = {
  kind: 'arc'
  layer: string
  color?: string
  cx: number
  cy: number
  r: number
  startAngle: number
  endAngle: number
}

export type CadTextEntity = {
  kind: 'text'
  layer: string
  color?: string
  x: number
  y: number
  height: number
  rotation: number
  text: string
}

export type CadEntity = CadPolylineEntity | CadCircleEntity | CadArcEntity | CadTextEntity

export interface CadSnapPoint {
  x: number
  y: number
  kind: 'endpoint' | 'midpoint' | 'center'
  layer: string
}

export interface CadFrame {
  /** 识别依据：图框所在图层名或块名 */
  name: string
  minX: number
  minY: number
  maxX: number
  maxY: number
}

export interface CadPreviewResult {
  ok: boolean
  error?: string
  layers?: CadLayerInfo[]
  entities?: CadEntity[]
  snapPoints?: CadSnapPoint[]
  bbox?: { minX: number; minY: number; maxX: number; maxY: number }
  unitLabel?: string
  /** 文件头是否显式声明了 $INSUNITS（缺省时不能拿默认毫米去缩放外部参照） */
  unitSpecified?: boolean
  entityTotal?: number
  /** 图元超过 65000 展开上限时为 true：前端据此提示「图元过多已截断」而不是静默丢图 */
  truncated?: boolean
  /** 按图框图层/块名识别到的图幅，用于快速跳转 */
  frames?: CadFrame[]
  /** 文件内声明为外部参照（XREF）的块名 */
  xrefs?: string[]
  /** 已成功加载并合并进图面的外部参照块名 */
  xrefsLoaded?: string[]
  /** 声明了外部参照但文件缺失 / 非 DXF / 越界而未加载的块名 */
  xrefsMissing?: string[]
  /** INSERT 引用但文件中没有定义的块名（外部参照或缺失块） */
  unresolvedBlocks?: string[]
}

export interface ModelPreviewResult {
  ok: boolean
  error?: string
  /** 转换后的 GLB 路径：渲染端优先用 agent-preview:// 直载，避免大文件 Base64 峰值内存 */
  glbPath?: string
  glbBase64?: string
  detail?: string
}
