/**
 * 视频相关共享类型（功能三）：单独成文件，避免 protocol.ts 超过 800 行冻结线；
 * ImageGenChannel.video 字段以行内 import 类型引用本文件的 ImageVideoProtocol。
 */

/**
 * 渠道的视频任务协议：异步「提交 → 轮询 → 取回文件」型接口的显式配置，
 * 沿用本仓「协议显式配置」哲学——各家字段名不一，全部可配，不猜。
 * 相对路径基于渠道 baseUrl（与生图同一归一化口径）；pollPath 里的 {taskId} 会被替换。
 * 字段路径用点号（如 data.id、result.video_url）。默认值见 runtime/tools/videoChannelExec.ts。
 */
export type VideoVendorPreset =
  | 'custom'
  | 'kling'
  | 'seedance'
  | 'runway'
  | 'veo'
  | 'sora'
  | 'wan'
  | 'vidu'

export interface ImageVideoProtocol {
  /** 是否启用该渠道的视频任务（未启用不进视频降级链） */
  enabled?: boolean
  /** 主流厂商预设：自动填端点/字段/鉴权口径；下面显式字段仍可覆盖 */
  preset?: VideoVendorPreset
  /** 视频模型名（缺省回落渠道的 model） */
  model?: string
  /** 提交端点（默认 /videos） */
  submitPath?: string
  /** 轮询端点模板（默认 /videos/{taskId}） */
  pollPath?: string
  /** 提交响应里任务 id 的字段路径（默认 id） */
  taskIdField?: string
  /** 轮询响应里状态字段路径（默认 status） */
  statusField?: string
  /** 轮询成功时视频文件 URL 的字段路径（默认 video_url） */
  resultField?: string
  /** 提交请求体里首帧图字段名（默认 image）；传 data URL */
  firstFrameField?: string
  /** 尾帧图字段名（部分厂商支持；传 data URL） */
  lastFrameField?: string
  /** 请求体里时长字段名（如 duration / duration_seconds） */
  durationField?: string
  /** 请求体里画幅比例字段名（如 ratio / aspect_ratio） */
  ratioField?: string
  /** 请求体里分辨率字段名（如 resolution / size） */
  resolutionField?: string
  /** 请求体里随机种子字段名（仅支持 seed 的厂商配置；未配置则忽略该参数） */
  seedField?: string
  /** 请求体里运镜字段名（目前按可灵 camera_control 口径生成；未配置则忽略） */
  cameraField?: string
}

export interface GenerateVideoToolData {
  kind: 'generate_video'
  prompt: string
  videoPath: string
  /** 一次续查恢复多个任务时的全部成片；videoPath 恒等于首条，兼容旧消费方 */
  videos?: Array<{ videoPath: string; channelName?: string; model?: string }>
  /** 首帧图路径（图生视频时记录） */
  firstFramePath?: string
  /** 实际命中的渠道名 / 视频模型名 */
  channelName?: string
  model?: string
}

/** 长任务中间进度（视频轮询）：不落 transcript，只驱动运行中的工具卡 */
export interface VideoToolProgress {
  kind: 'video'
  taskId: string
  phase: 'submitted' | 'polling'
  status?: string
  pollCount: number
}

/** 对应的运行时事件（RuntimeOutbound 变体；单独定义以守住 protocol.ts 行数冻结线） */
export interface VideoToolProgressEvent {
  type: 'tool-progress'
  requestId: string
  threadId: string
  /** 对应 'tool' 事件里的工具调用 id */
  id: string
  progress: VideoToolProgress
}
