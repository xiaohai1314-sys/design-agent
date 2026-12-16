/**
 * 生图渠道配置与连通性测试类型（从 protocol.ts 拆出，控制单文件行数预算，ADR #13）。
 * protocol.ts 通过 `export type *` 回填，对外引用路径保持 `@shared/protocol` 不变。
 */
import type { ApiProtocol } from './protocol'

/** 生图协议偏好：auto 按模型名猜测（gemini 类走 /chat/completions 优先，其余走 /images/* 优先）；
 * chat-first 强制 /chat/completions 优先；images-first 强制 /images/generations|edits 优先 */
export type ImageChannelProtocol = 'auto' | 'chat-first' | 'images-first' | 'ark' | 'controlnet'

/** 生图渠道擅长方向，供按任务路由排序（未声明时按配置顺序兜底） */
export type ImageChannelRole = 'generate' | 'edit' | 'structure'

export interface ImageGenChannel {
  id: string
  name: string
  enabled: boolean
  baseUrl: string
  apiKey: string
  /** 从 CC Switch 候选一键填入时记录 uid，真实 Key 由主进程解析 */
  ccUid?: string
  model: string
  editModel?: string
  protocol: ImageChannelProtocol
  defaultSize?: string
  roles?: ImageChannelRole[]
  /** 单次请求最多可传的参考图数量；未设置按协议默认（Ark 10 张，OpenAI 兼容层 1 张） */
  maxRefImages?: number
  /** 视频任务协议配置（功能三，类型在 videoTypes.ts）；未配置/未启用时该渠道不参与视频生成 */
  video?: import('./videoTypes').ImageVideoProtocol
  /** 深度估计协议配置（建模真实度第 3 项，类型在 modelingTypes.ts）；未启用时反推管线明示跳过深度 */
  depth?: import('./modelingTypes').DepthEstimationProtocol
  /** 图生 3D 毛坯协议配置（建模真实度第 4 项，类型在 modelingTypes.ts）；未启用时毛坯功能明示不可用 */
  meshGen?: import('./modelingTypes').MeshGenProtocol
  /** 自定义 ComfyUI workflow（API JSON，protocol=controlnet 生效；占位符 {{prompt}}/{{negative_prompt}}/{{image}}/{{checkpoint}}/{{controlnet_model}}/{{width}}/{{height}}/{{seed}}） */
  comfyWorkflow?: string
  /** ComfyUI 控制图预处理：auto=按文件名（canny 才插 Canny 节点）；none=不处理；canny/depth/lineart=强制插对应预处理器（depth/lineart 需安装 comfyui_controlnet_aux 自定义节点包） */
  comfyPreprocess?: 'auto' | 'none' | 'canny' | 'depth' | 'lineart'
}

export interface ImageGenConfig {
  enabled: boolean
  baseUrl: string
  apiKey: string
  /** 从 CC Switch 候选一键填入时记录 uid，真实 Key 由主进程解析 */
  ccUid?: string
  model: string
  editModel?: string
  defaultSize?: string
  /** 多渠道列表（按顺序即降级链顺序）。channels[0] 与上方平铺字段互为镜像（主渠道），
   * 旧版单槽配置在 store 加载时自动迁移为一条渠道，见 @shared/imageChannels。 */
  channels?: ImageGenChannel[]
  /** 自动审图闸门：hard=必须审图通过；soft=仅提示；未设置时拦截明确失败的图片 */
  reviewGate?: 'hard' | 'soft'
  /** 出片后用视觉模型检查首/中/尾三帧（黑屏、畸变、主体缺失）；默认关闭，开启后每支视频多 3 次视觉调用 */
  videoQc?: boolean
}

/**
 * 独立视觉模型：审图、看参考图、读 CAD 出图时使用。
 * 「能生图」和「能看图」是两回事——生图渠道多为 FLUX / Kolors 这类只出不看的模型，
 * 主对话模型也常常是纯文本的（如 DeepSeek）。未配置时退回主模型，但只在主模型确实支持视觉时才启用。
 */
export interface VisionConfig {
  enabled: boolean
  protocol: ApiProtocol
  baseUrl: string
  apiKey: string
  model: string
  /** 「测试连接」实测结果：false 时不再拿它审图 / 转述；未测过为 undefined */
  supportsVision?: boolean
}

/** 生图渠道连通性测试级别：probe = 轻量探活；generate = 真实出图；video/mesh = 协议配置与可达性探测 */
export type ImageChannelTestLevel = 'probe' | 'generate' | 'video' | 'mesh' | 'depth'

export interface ImageChannelTestResult {
  ok: boolean
  level: ImageChannelTestLevel
  latencyMs: number
  /** 成功时的补充说明（如命中模型、返回图片大小） */
  detail?: string
  /** 硬失败原因（网络/DNS/超时/鉴权 401 等，可判定为渠道不可用） */
  error?: string
  /**
   * 软提示：探活未能完成确认，但不代表出图不可用——典型如中转未开放 /models 接口，
   * 或模型列表不完整未列出目标模型。与 error 互斥语义：有 warning 时不应直接判定渠道坏死。
   */
  warning?: string
}
