/**
 * 建模真实度提升相关的共享类型：单独成文件，避免 protocol.ts 超过 800 行冻结线；
 * ImageGenChannel.depth / .meshGen 字段以行内 import 类型引用本文件的协议类型。
 */

/** check_modeling_gate 的结构化闸门结果 */
export interface ModelingGateToolData {
  kind: 'modeling_gate'
  readyToDeliver: boolean
  blockers: string[]
  warnings: string[]
  [key: string]: unknown
}

/** 建模工具的统一结构化数据（UI 卡片按 kind 分支展示） */
/** ask_perspective_calibration 的产出记录：把用户标定的线与已知长度交回给模型 */
export interface AskPerspectiveCalibrationToolData {
  kind: 'ask_perspective_calibration'
  hint: string
  imagePath: string
  result: 'confirmed' | 'cancelled'
  lines?: {
    x1: { a: { x: number; y: number }; b: { x: number; y: number } }
    x2: { a: { x: number; y: number }; b: { x: number; y: number } }
    y1: { a: { x: number; y: number }; b: { x: number; y: number } }
    y2: { a: { x: number; y: number }; b: { x: number; y: number } }
    known: { a: { x: number; y: number }; b: { x: number; y: number } }
    verticalSegments?: Array<{
      a: { x: number; y: number }
      b: { x: number; y: number }
    }>
  }
  knownMm?: number
  imageWidth?: number
  imageHeight?: number
}

export type ModelingToolData =
  | AskPerspectiveCalibrationToolData
  | ImageCompareToolData
  | EstimateDepthToolData
  | GenerateMeshDraftToolData
  | ModelingGateToolData
  | PerspectiveCalibrationToolData
  | DimensionCorrectionToolData

/** calibrate_perspective 工具的产出记录：透视定标结果写回依据包 */
export interface PerspectiveCalibrationToolData {
  kind: 'perspective_calibration'
  evidencePath: string
  /** 一点透视盒体估计路径的字段 */
  scaleFrontMmPerPx?: number
  scaleBackMmPerPx?: number
  estHeightMm?: number
  estDepthMm?: number
  /** 两点透视闭式定标路径的字段 */
  mode?: 'closed-form' | 'fallback-focal'
  f35Mm?: number
  scaleMmPerPx?: number
  assumptions?: string[]
}

/** plan_dimension_correction 工具的产出记录 */
export interface DimensionCorrectionToolData {
  kind: 'dimension_correction'
  correctionCount: number
  uncorrectableCount: number
  nextStep: string
  reason: string
}

/** compose_image_compare 工具的产出记录（建模真实度第 1 项：验收闭环叠图/并排） */
export interface ImageCompareToolData {
  kind: 'image_compare'
  mode: 'overlay' | 'side-by-side'
  basePath: string
  topPath: string
  outPath: string
  /** 参考图 vs 渲染图边缘 IoU（图片解码失败时不写入） */
  edgeIoU?: number
  /** 边缘平均像素距离（图片解码失败时不写入） */
  meanEdgeDistancePx?: number
}

/**
 * 渠道的深度估计协议（建模真实度第 3 项）：单图 → 深度图的同步服务接口，
 * 沿用「协议显式配置」哲学——端点与字段名全部可配，不猜各家格式。
 * 相对路径基于渠道 baseUrl（与生图同一归一化口径）。执行见
 * runtime/tools/depthChannelExec.ts：POST { model, <imageField>: dataURL }，
 * 结果按 resultField 点号路径取（图片 URL 或 base64），响应本身是图片时直接用。
 */
export interface DepthEstimationProtocol {
  /** 是否启用该渠道的深度估计（未启用不进深度降级链，estimate_depth 工具也不会因它注册） */
  enabled?: boolean
  /** 深度模型名（缺省回落渠道的 model） */
  model?: string
  /** 提交端点（默认 /depth） */
  submitPath?: string
  /** 请求体里原图字段名（默认 image）；传 data URL */
  imageField?: string
  /** 响应里深度图字段的点号路径（默认 depth_image）；取不到时若响应本身是图片则直接用响应体 */
  resultField?: string
  /**
   * 异步轮询端点模板（含 {taskId}）。与 taskIdField 同时配置才启用异步模式：
   * 提交只返回任务 id，需轮询到完成后再取深度图。留空 = 同步模式（默认）。
   */
  pollPath?: string
  /** 提交响应里任务 id 的点号路径（异步模式必填，如 data.task_id） */
  taskIdField?: string
  /** 轮询响应里状态字段的点号路径（默认 status） */
  statusField?: string
  /** 轮询间隔毫秒（默认 3000，最小 500） */
  pollIntervalMs?: number
}

/** estimate_depth 工具的产出记录（建模真实度第 3 项） */
export interface EstimateDepthToolData {
  kind: 'estimate_depth'
  sourcePath: string
  depthPath: string
  /** 实际命中的渠道名 / 深度模型名 */
  channelName?: string
  model?: string
}

/**
 * 渠道的图生 3D（网格毛坯）协议（建模真实度第 4 项）：异步任务接口，
 * 与视频协议同一范式——提交 → 轮询 → 取回文件，端点与字段名全部可配。
 * 相对路径基于渠道 baseUrl。执行见 runtime/tools/meshChannelExec.ts。
 * 毛坯定位是「参考层」：导入宿主后锁定，只作重建参照，永不直接交付。
 */
export type MeshVendorPreset = 'custom' | 'tripo' | 'meshy' | 'hunyuan3d'

export interface MeshGenProtocol {
  /** 是否启用该渠道的图生 3D（未启用不进毛坯降级链，generate_mesh_draft 工具也不会因它注册） */
  enabled?: boolean
  /** 主流图生 3D 厂商预设：custom / tripo / meshy / hunyuan3d */
  preset?: MeshVendorPreset
  /** 轮询 HTTP 方法：默认 GET，混元 3D 等走 POST */
  pollMethod?: 'GET' | 'POST'
  /** 图生 3D 模型名（缺省回落渠道的 model） */
  model?: string
  /** 提交端点（默认 /mesh-generations） */
  submitPath?: string
  /** 轮询端点模板，{taskId} 占位（默认 /mesh-generations/{taskId}） */
  pollPath?: string
  /** 提交响应里任务 id 字段的点号路径（默认 id） */
  taskIdField?: string
  /** 轮询响应里状态字段的点号路径（默认 status） */
  statusField?: string
  /** 轮询响应里网格文件 URL 字段的点号路径（默认 model_url） */
  resultField?: string
  /** 请求体里原图字段名（默认 image）；传 data URL */
  imageField?: string
}

/** generate_mesh_draft 工具的产出记录（建模真实度第 4 项）；referenceOnly 恒 true */
export interface GenerateMeshDraftToolData {
  kind: 'generate_mesh_draft'
  sourcePath?: string
  meshPath: string
  /** 毛坯只作参考层，永不直接交付（技能流程：照毛坯重建干净模型再断言验收） */
  referenceOnly: true
  channelName?: string
  model?: string
}
