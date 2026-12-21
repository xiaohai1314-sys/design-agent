import type {
  AgentAttachment,
  ApiProtocol,
  AnthropicAuthStyle,
  ComposerMode,
  ConversationRef,
  Deliverable,
  ImageGenConfig,
  InspirationConfig,
  ModelAnnotationRef,
  ModelProviderProfile,
  PersistedPendingInteraction,
  PptWorkbenchSelection,
  RegulationConfig,
  RegulationScope,
  SceneParam,
  TodoItem,
  VisionConfig,
  WebSearchConfig
} from './protocol'
import type { SelectedMcpConnector } from './mcp'

/** 会话/任务/模型等与智能体运行直接相关的共享类型。由 ipc.ts 统一转出。 */
export interface TaskSummary {
  id: string
  title: string
  projectId: string | null
  rootDir: string
  transcriptPath?: string
  createdAt: number
  updatedAt: number
}

export interface ToolCallRecord {
  id: string
  name: string
  message: string
  delta?: string
  args?: Record<string, unknown>
  status: 'running' | 'success' | 'error'
  toolData?: unknown
  /** 长任务运行中的中间进度（来自 tool-progress 事件，不持久化） */
  progress?: import('./videoTypes').VideoToolProgress
  subagentEvents?: Array<{
    type: 'token' | 'reasoning' | 'tool' | 'tool-result' | 'status'
    delta?: string
    name?: string
    message?: string
    ok?: boolean
    /** 后台异步子任务的终态广播（type='status'） */
    status?: 'running' | 'completed' | 'failed' | 'cancelled'
    description?: string
    error?: string
  }>
}

export type PersistedTurnItem =
  | {
      id: string
      role: 'user'
      text: string
      attachments?: AgentAttachment[]
      annotations?: ModelAnnotationRef[]
      conversationRefs?: ConversationRef[]
      mcp?: SelectedMcpConnector[]
      sceneParam?: SceneParam
      createdAt: number
    }
  | {
      id: string
      role: 'assistant'
      requestId: string
      reasoning: string
      content: string
      toolCalls: ToolCallRecord[]
      todos: TodoItem[]
      deliverables: Deliverable[]
      status: 'streaming' | 'completed' | 'aborted' | 'error'
      errorMessage?: string
      suggestions?: string[]
      pendingInteraction?: PersistedPendingInteraction
      usage?: import('./protocol').TurnUsageStats
      createdAt: number
      finishedAt?: number
    }

export interface CcSwitchCandidate {
  uid: string
  source: 'ccswitch-db' | 'claude-live' | 'codex-live'
  appType: string
  name: string
  protocol: ApiProtocol
  baseUrl: string
  apiKey: string
  /** 是否存在可用 Key（回传界面时 apiKey 会被置空，只保留这个布尔标记） */
  hasKey?: boolean
  maskedKey: string
  model: string
  isCurrent: boolean
  isHealthy: boolean | null
  lastError?: string
  useResponsesApi?: boolean
  authStyle?: AnthropicAuthStyle
  contextWindowTokens?: number
  /** 是否为同一节点下展开的附加路由/目录子模型（弹窗默认折叠） */
  isVariant?: boolean
}

export interface ModelSettingsState {
  activeProfileId: string
  profiles: ModelProviderProfile[]
  imageGen: ImageGenConfig
  regulation: RegulationConfig
  /** 通用文档知识库（PDF / Word / Excel / Markdown / TXT），与规范库分开 */
  documents?: RegulationConfig
  inspiration: InspirationConfig
  webSearch?: WebSearchConfig
  /** 独立视觉模型；未配置时审图退回主模型（仅当主模型支持视觉） */
  vision?: VisionConfig
}

/** 手动压缩上下文的结果（运行时既有压缩机制的强制触发） */
export interface ForceCompactResult {
  ok: boolean
  compacted: boolean
  archivePath?: string
  /** 未压缩/失败的原因（历史太短、任务运行中、无历史等），如实回给界面展示 */
  reason?: string
}

/** 旁问请求：问题 + 旁问自身短历史 + 主会话只读上下文摘要（渲染层拼装） */
export interface SideAskPayload {
  threadId: string
  question: string
  history: Array<{ role: 'user' | 'assistant'; text: string }>
  contextDigest?: string
}

/** 画布 AI 节点直连出图请求（不经自然语言 Agent） */
export interface DirectImagePayload {
  /** 任务 ID：用于定位工作区 rootDir */
  threadId: string
  prompt: string
  imageName?: string
  size?: string
  batch?: number
  seed?: number
  negativePrompt?: string
  imageChannelId?: string
  /** 参考图（画布上游图片节点）：有值时走图生图，按渠道 maxRefImages 裁剪 */
  refPaths?: string[]
  /** 生成模式：image=普通生图（缺省）；其余为画布生成节点模式（第二批 + 可选项 6） */
  mode?: import('./imageTaskPresets').GenerateMode
  upscaleFactor?: number
  upscaleSharpen?: boolean
  stylePreset?: string
  angles?: string[]
  storyboardShots?: number
  storyboardCollage?: boolean
  /** 叠加混合：混合模式与不透明度（0-100） */
  blendMode?: string
  blendOpacity?: number
  /** 通道迁移：迁移模式与强度（0-100） */
  channelMode?: string
  channelStrength?: number
  /** 平面填色配色预设 id */
  planPalette?: string
  /** 家具三视图：两步高一致模式（先出正视图，再把 [原图, 正视图] 并行送给侧视与俯视） */
  threeViewConsistent?: boolean
  /** 默认权限模式下渲染端已取得用户确认；完全访问模式下忽略 */
  approved?: boolean
}

/** 画布直连出图分步进度（主进程广播到所有窗口；按 threadId 归属到任务） */
export interface DirectImageProgressEvent {
  threadId: string
  progress: import('./protocol').DirectImageProgress
}

export interface DirectImageResult {
  ok: boolean
  paths?: string[]
  channelName?: string
  model?: string
  /** 实际送出的参考图张数（小于 requestedRefCount 即发生能力降级） */
  usedRefCount?: number
  requestedRefCount?: number
  /** 模式执行补充说明（高清放大尺寸、分镜拼图结果、渠道降级等） */
  note?: string
  error?: string
  /** 默认权限模式且未确认：需渲染端先弹审批 */
  needsApproval?: boolean
}

export interface SideAskResult {
  ok: boolean
  text?: string
  error?: string
}

export interface SendMessagePayload {
  threadId: string
  text: string
  rootDir?: string
  projectId?: string | null
  attachments?: AgentAttachment[]
  annotations?: ModelAnnotationRef[]
  conversationRefs?: ConversationRef[]
  pptSelection?: PptWorkbenchSelection
  sceneParam?: SceneParam
  /** 输入区当前模式：运行时据此裁剪工具集（缺省 general 不裁剪） */
  composerMode?: ComposerMode
  /** 查规范入口：retrieve 时运行时直接检索并返回条文，不调用模型 */
  regulationScope?: RegulationScope
  /** 单次生图渠道覆盖（模板/一键同款选中）：只影响本轮，不改全局主渠道 */
  imageChannelId?: string
  mcp?: SelectedMcpConnector[]
  thinking?: boolean
  profileId?: string
  profile?: 'ai-scheme-v1' | 'default'
}

export interface EyedropperCapturePayload {
  /** 屏幕截图的 data URL（物理像素） */
  dataUrl: string
  display: {
    id: number
    width: number
    height: number
    scaleFactor: number
    bounds: { x: number; y: number; width: number; height: number }
  }
  /** 触发取色时的光标位置（相对该显示器左上角，逻辑像素） */
  cursor: { x: number; y: number }
}
