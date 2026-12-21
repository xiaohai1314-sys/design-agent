import type { SelectedMcpConnector } from './mcp'
import type { TurnUsageStats } from './protocolUsage'
import type {
  AgentAttachment,
  AgentToolAction,
  AskQuestion,
  AuthorizationRequestContext,
  AgentDecision,
  AskAnswer,
  ConversationRef,
  Deliverable,
  InputFile,
  ModelAnnotationRef,
  PermissionMode,
  SceneParam
} from './protocolAgentTypes'
import type { ImageEditAnswer, PlanReviewAnswer } from './protocolToolData'
import type { McpQuarantineEntry, RuntimeMcpServerSpec } from './protocolMcpTypes'
import type { WebSearchConfig } from './protocolWebSearch'
export type {
  AgentAttachment,
  AgentDecision,
  AgentToolAction,
  AskAnswer,
  AskImageEditToolData,
  AskQuestion,
  AskUserToolData,
  AttachmentRole,
  AuthorizationRequestContext,
  ConversationRef,
  Deliverable,
  DeliverableKind,
  InputFile,
  ModelAnnotationRef,
  PermissionMode,
  SceneParam
} from './protocolAgentTypes'
export type {
  GenerateImageToolData,
  ImageEditAnswer,
  PlanReviewAnswer,
  PlanReviewToolData,
  RegulationClauseContextResult,
  RegulationClauseVerificationData,
  RegulationToolData,
  TodoItem,
  WriteTodosToolData
} from './protocolToolData'
export type { McpHostState, McpQuarantineEntry, RuntimeMcpServerSpec } from './protocolMcpTypes'
export type {
  InspirationConfig,
  InspirationHit,
  InspirationIndexRecord,
  InspirationRebuildProgress,
  InspirationRebuildResult,
  InspirationToolData
} from './protocolInspiration'
export type { WebSearchConfig, WebSearchResultItem, WebSearchToolData } from './protocolWebSearch'
export type { ClipModelDownloadProgress, ClipModelFileStatus, ClipModelStatus } from './protocolClip'
export type { UpdateState, UpdateStatus } from './protocolUpdates'

import type { SubagentStreamEvent } from './subagentTypes'
export type { AsyncSubagentToolData, SubagentStreamEvent } from './subagentTypes'

export type { RegulationBookResult, RegulationBookStructureItem, RegulationChunk, RegulationCompareMatch, RegulationCompareSuccessor, RegulationCompareResult, RegulationEvidenceClause, RegulationEvidenceData } from './protocolRegulation'

export type ApiProtocol = 'openai' | 'anthropic'
export type AnthropicAuthStyle = 'auto' | 'bearer' | 'x-api-key'

export interface ModelProviderProfile {
  id: string
  label: string
  protocol: ApiProtocol
  authStyle?: AnthropicAuthStyle
  baseUrl: string
  apiKey: string
  /** 由 CC Switch 导入时记录候选 uid：真实 Key 只在主进程按 uid 解析，不落到界面 */
  ccUid?: string
  model: string
  subagentModel?: string
  supportsThinking?: boolean
  /**
   * 能否看图：true / false 为用户指定或「测试看图」实测的结果；未设置时才按模型名猜测。
   * 自己加载的模型名字千奇百怪，猜不准时在设置里手动指定或点一次测试即可。
   */
  supportsVision?: boolean
  /** 能否直接出图：同上，未设置时按模型名猜测 */
  supportsImageGen?: boolean
  enablePromptCache?: boolean
  useResponsesApi?: boolean
  contextWindowTokens?: number
  maxOutputTokens?: number
}

import type { ImageGenConfig, VisionConfig } from './protocolImage'
import type { PerspectiveCalibrationAnswer } from './protocolCalibration'
import type { PptOperation, PptReference, PptWorkbenchSelection } from './protocolPpt'

export type {
  PptAlign,
  PptOperation,
  PptOperationKind,
  PptReference,
  PptWorkbenchSelection
} from './protocolPpt'

export type {
  CalibLine,
  CalibLinePoint,
  PerspectiveCalibrationAnswer,
  PerspectiveCalibrationPayload
} from './protocolCalibration'

export type {
  ImageChannelProtocol,
  ImageChannelRole,
  ImageGenChannel,
  ImageGenConfig,
  VisionConfig,
  ImageChannelTestLevel,
  ImageChannelTestResult
} from './protocolImage'

export interface RegulationConfig {
  folderPath: string
  /** 严格证据模式：正文出现 <source> 引用但未登记证据时，强制补一轮（默认关闭） */
  strictEvidence?: boolean
}

export interface PptProposal {
  proposalId: string
  pptPath: string
  summary: string
  operations: PptOperation[]
  /** 生成提案时用户选中的引用范围；接受提案时据此复核操作是否越界（空数组=未限制） */
  scopeReferences: PptReference[]
  status: 'pending' | 'accepted' | 'rejected'
  createdAt: number
}

export interface PptWorkbenchToolData {
  kind: 'ppt_workbench'
  action: 'read' | 'suggest' | 'snapshot'
  summary?: string
  slideCount?: number
  operationCount?: number
}

export interface SelectedModel {
  provider: string
  model: string
  label: string
}

export type AgentErrorKind = 'execution-failed' | 'permission-rejected' | 'preflight' | 'runtime-crashed'

export type PersistedPendingInteraction =
  | {
      kind: 'interrupt'
      requestId: string
      actions: AgentToolAction[]
      authorization: AuthorizationRequestContext
      message: string
      delta?: string
    }
  | {
      kind: 'ask_user'
      requestId: string
      id?: string
      questions: AskQuestion[]
      interaction?: 'host-readiness'
    }
  | {
      kind: 'ask_image_edit'
      requestId: string
      id: string
      hint: string
      imagePath: string
    }
  | {
      kind: 'ask_perspective_calibration'
      requestId: string
      id: string
      hint: string
      imagePath: string
    }
  | {
      kind: 'ask_plan_review'
      requestId: string
      id: string
      hint: string
      planPath: string
      prepPath: string
    }

export type ComposerMode = 'general' | 'image' | 'modeling' | 'report' | 'regulation'

/** 查规范输入区的三个入口：综合=证据链作答，规范检索=纯索引检索，AI问答=普通聊天 */
export type RegulationScope = 'comprehensive' | 'retrieve' | 'qa'

export type RuntimeInbound =
  | {
      type: 'chat'
      requestId: string
      threadId: string
      text: string
      rootDir: string
      projectId: string | null
      filelist?: InputFile[]
      sceneParam?: SceneParam
      /** 输入区当前模式：用于按模式裁剪工具集（缺省 general = 不裁剪） */
      composerMode?: ComposerMode
      /** 查规范入口：retrieve 时运行时直接检索并返回条文，不调用模型 */
      regulationScope?: RegulationScope
      /** 单次生图渠道覆盖：只影响本轮出图渠道排序，不改全局主渠道 */
      imageChannelId?: string
      mcp?: SelectedMcpConnector[]
      mcpServers?: RuntimeMcpServerSpec[]
      annotations?: ModelAnnotationRef[]
      conversationRefs?: ConversationRef[]
      pptSelection?: PptWorkbenchSelection
      transcriptPath?: string
      thinking?: boolean
      permissionMode?: PermissionMode
      modelProfile: ModelProviderProfile
      imageGenConfig?: ImageGenConfig
      visionConfig?: VisionConfig
      regulationFolder?: string
      /** 严格证据模式：正文有 <source> 引用却未登记证据时，强制补一轮 */
      regulationStrict?: boolean
      /** 语义模型目录（主进程按用户数据目录解析） */
      textEmbedModelDir?: string
      /** 规范语义侧车索引目录（主进程按规范库目录解析） */
      regSemanticDir?: string
      documentFolder?: string
      inspirationFolder?: string
      clipModelDir?: string
      webSearchConfig?: WebSearchConfig
      profile?: 'ai-scheme-v1' | 'default'
    }
  | {
      type: 'resume_suspended_turn'
      requestId: string
      threadId: string
      rootDir: string
      projectId: string | null
      transcriptPath: string
      mcpServers?: RuntimeMcpServerSpec[]
      thinking?: boolean
      permissionMode?: PermissionMode
      modelProfile: ModelProviderProfile
      imageGenConfig?: ImageGenConfig
      visionConfig?: VisionConfig
      regulationFolder?: string
      /** 严格证据模式：正文有 <source> 引用却未登记证据时，强制补一轮 */
      regulationStrict?: boolean
      /** 语义模型目录（主进程按用户数据目录解析） */
      textEmbedModelDir?: string
      /** 规范语义侧车索引目录（主进程按规范库目录解析） */
      regSemanticDir?: string
      documentFolder?: string
      inspirationFolder?: string
      clipModelDir?: string
      webSearchConfig?: WebSearchConfig
      profile?: 'ai-scheme-v1' | 'default'
      resolution:
        | { kind: 'interrupt'; decision: AgentDecision }
        | { kind: 'ask_user'; answers: AskAnswer[] }
        | { kind: 'ask_image_edit'; id: string; answer: ImageEditAnswer }
        | {
            kind: 'ask_perspective_calibration'
            id: string
            answer: PerspectiveCalibrationAnswer
          }
        | { kind: 'ask_plan_review'; id: string; answer: PlanReviewAnswer }
    }
  | { type: 'resume'; requestId: string; threadId: string; decision: AgentDecision }
  | {
      /** btw 侧问加入主对话：运行中的回合在下一步看到这条用户消息，不新起回合、不排队 */
      type: 'steer'
      requestId: string
      threadId: string
      text: string
    }
  | { type: 'set_permission_mode'; permissionMode: PermissionMode }
  | { type: 'forget_thread'; threadId: string } | { type: 'force_compact'; requestId: string; threadId: string; rootDir: string; transcriptPath?: string; modelProfile: ModelProviderProfile } | { type: 'side_question'; requestId: string; threadId: string; question: string; history: Array<{ role: 'user' | 'assistant'; text: string }>; contextDigest?: string; modelProfile: ModelProviderProfile }
  | { type: 'shutdown' }
  | { type: 'user_answer'; requestId: string; threadId: string; answers: AskAnswer[] }
  | {
      type: 'image_edit_answer'
      requestId: string
      threadId: string
      id: string
      answer: ImageEditAnswer
    }
  | {
      type: 'perspective_calibration_answer'
      requestId: string
      threadId: string
      id: string
      answer: PerspectiveCalibrationAnswer
    }
  | {
      type: 'plan_review_answer'
      requestId: string
      threadId: string
      id: string
      answer: PlanReviewAnswer
    }
  | { type: 'abort'; requestId: string; threadId: string }
  /** 取消本轮内某个后台异步子任务（用户在前端卡片点「取消」） */
  | { type: 'cancel_async_task'; threadId: string; taskId: string }
  | { type: 'mcp_check'; requestId: string; server: RuntimeMcpServerSpec }
  /** 查询运行时侧 MCP 熔断状态 */
  | { type: 'mcp_quarantine_get'; requestId: string }
  /** 解除熔断：给定 name 只解该连接器，缺省清空全部 */
  | { type: 'mcp_quarantine_reset'; requestId: string; name?: string }
  /** 画布 AI 节点直连出图：不经自然语言 Agent，直接走生图公共函数（降级链 + 落盘） */
  | {
      type: 'direct_image'
      requestId: string
      rootDir: string
      prompt: string
      imageName?: string
      size?: string
      batch?: number
      seed?: number
      negativePrompt?: string
      /** 参考图绝对路径（主进程已按读路径授权校验）；非空时按图生图执行 */
      refPaths?: string[]
      /** 生成模式：image=普通生图（缺省）；其余为第二批画布生成节点 */
      mode?: import('./imageTaskPresets').GenerateMode
      /** 高清放大倍率（2 / 4）与是否锐化增强 */
      upscaleFactor?: number
      upscaleSharpen?: boolean
      /** 风格迁移预设 id（灯光/风格） */
      stylePreset?: string
      /** 多角度机位 id 列表（见 @shared/imageTaskPresets ANGLE_PRESETS） */
      angles?: string[]
      /** 分镜格数（1-6）与是否自动拼图 */
      storyboardShots?: number
      storyboardCollage?: boolean
      /** 叠加混合：混合模式与不透明度（0-100） */
      blendMode?: string
      blendOpacity?: number
      /** 通道迁移：迁移模式与强度（0-100） */
      channelMode?: string
      channelStrength?: number
      /** 平面填色配色预设 id（见 @shared/imageTaskPresets PLAN_PALETTES） */
      planPalette?: string
      /** 家具三视图：两步高一致模式（先出正视图，再把 [原图, 正视图] 并行送给侧视与俯视） */
      threeViewConsistent?: boolean
      preferredImageChannelId?: string
      imageGenConfig?: ImageGenConfig
      modelProfile?: ModelProviderProfile
    }
  | { type: 'direct_image_cancel'; requestId: string }
  | {
      type: 'distill_project'
      requestId: string
      projectId: string
      conversationId: string
      transcriptPath: string
      modelProfile: ModelProviderProfile
    }

/**
 * 直连出图批量模式的分步进度（家具三视图 / 多角度 / 分镜拼图 / 图层分解）：
 * 运行时在每个步骤开始与完成时推送，画布占位卡据此显示当前进度。
 */
export interface DirectImageProgress {
  /** 当前步骤在批次中的序号（1-based） */
  index: number
  /** 批次总步骤数 */
  total: number
  /** 已完成步骤数（含并行模式下先完成的步骤） */
  completed: number
  /** 步骤名称（如 正视图 / 侧视图 / 俯视图 / 拼版） */
  label: string
  /** start = 开始生成该步骤；done = 该步骤已完成；error = 该步骤失败（其余步骤继续） */
  state: 'start' | 'done' | 'error'
}

export type RuntimeOutbound =
  | { type: 'ready' }
  | { type: 'mcp_check_done'; requestId: string; ok: boolean; toolCount?: number; reason?: string }
  /** 熔断状态变化或查询回执；requestId 仅查询/重置时有，主动推送时缺省 */
  | { type: 'mcp_quarantine'; requestId?: string; entries: McpQuarantineEntry[] }
  /** 直连出图批量模式的分步进度（仅批量模式会推送，最终结果仍以 direct_image_done 为准） */
  | { type: 'direct_image_progress'; requestId: string; progress: DirectImageProgress }
  | {
      type: 'direct_image_done'
      requestId: string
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
    }
  | { type: 'distill_done'; requestId: string; projectId: string; ok: boolean; updated: boolean } | { type: 'force_compact_done'; requestId: string; threadId: string; ok: boolean; compacted: boolean; archivePath?: string; reason?: string } | { type: 'side_answer'; requestId: string; threadId: string; ok: boolean; text?: string; error?: string } | { type: 'outbound_request'; url: string; method: string }
  | { type: 'newchat'; requestId: string; threadId: string; title: string }
  /** 某窗口发起的新一轮用户消息：广播给其它窗口，让多窗口（含任务独立窗口）保持同一会话视图 */
  | {
      type: 'user_turn'
      requestId: string
      threadId: string
      text: string
      attachments?: AgentAttachment[]
      annotations?: ModelAnnotationRef[]
      conversationRefs?: ConversationRef[]
      mcp?: SelectedMcpConnector[]
      sceneParam?: SceneParam
      createdAt: number
    }
  /** btw 侧问加入主对话（其它窗口发起）：只追加一条用户消息，不新起助手回合 */
  | { type: 'steer_turn'; requestId: string; threadId: string; text: string; createdAt: number }
  | { type: 'token'; requestId: string; threadId: string; delta: string }
  | { type: 'reasoning'; requestId: string; threadId: string; delta: string }
  | {
      type: 'tool'
      requestId: string
      threadId: string
      id?: string
      name: string
      args?: Record<string, unknown>
      message: string
      delta?: string
    }
  | {
      type: 'tool-result'
      requestId: string
      threadId: string
      id?: string
      name: string
      ok: boolean
      toolData: unknown
      delta?: string
    }
  /** 长任务的中间进度（视频轮询）：不落 transcript，只驱动运行中的工具卡；定义在 videoTypes 守住本文件行数冻结线 */
  | import('./videoTypes').VideoToolProgressEvent
  | import('./jobs').RuntimeJobEvent
  | {
      type: 'subagent'
      requestId: string
      threadId: string
      parentToolCallId: string
      event: SubagentStreamEvent
    }
  | {
      type: 'interrupt'
      requestId: string
      threadId: string
      actions: AgentToolAction[]
      authorization: AuthorizationRequestContext
      message: string
      delta?: string
    }
  | {
      type: 'ask_image_edit'
      requestId: string
      threadId: string
      id: string
      hint: string
      imagePath: string
    }
  | {
      type: 'ask_perspective_calibration'
      requestId: string
      threadId: string
      id: string
      hint: string
      imagePath: string
    }
  | {
      type: 'ask_plan_review'
      requestId: string
      threadId: string
      id: string
      hint: string
      planPath: string
      prepPath: string
    }
  | {
      type: 'ask_user'
      requestId: string
      threadId: string
      id?: string
      questions: AskQuestion[]
      interaction?: 'host-readiness'
    }
  | { type: 'ppt_proposal'; requestId: string; threadId: string; proposal: PptProposal }
  | { type: 'usage'; requestId: string; threadId: string; usage: TurnUsageStats }
  | {
      type: 'done'
      requestId: string
      threadId: string
      turnId?: string
      deliverables: Deliverable[]
      usage?: TurnUsageStats
    }
  | { type: 'suggestions'; requestId: string; threadId: string; turnId: string; items: string[] }
  | {
      type: 'aborted'
      requestId: string
      threadId: string
      turnId?: string
      deliverables: Deliverable[]
      usage?: TurnUsageStats
    }
  | {
      type: 'error'
      requestId: string
      threadId: string
      turnId?: string
      kind: AgentErrorKind
      message: string
      userMessage?: string
      deliverables?: Deliverable[]
      usage?: TurnUsageStats
    }

export type { TurnUsageStats } from './protocolUsage'
