import type { SelectedMcpConnector } from './mcp'
import type { FileCategory } from './fileCategory'

export interface AgentToolAction {
  name: string
  args: Record<string, unknown>
  description?: string
  toolCallId?: string
}

export interface AuthorizationRequestContext {
  authRequestId: string
  toolCallId?: string
  messageId: string
  turnNum: number
}

export type AgentDecision =
  | { type: 'approve'; scope?: 'once' | 'all' }
  | { type: 'reject'; message?: string }

export type PermissionMode = 'default' | 'auto'

export type AttachmentRole = 'project_material' | 'ppt_template'

export interface AgentAttachment {
  role?: AttachmentRole
  path: string
  name: string
  kind: 'image' | 'file'
  size?: number
}

export interface InputFile {
  role?: AttachmentRole
  path?: string
  type?: string
  name?: string
  size?: number
}

export interface SceneParam {
  toolTitle?: string
  /** 任务目录 featureCode（如 B4.4）；目录提交时由 compose 写入，供生图渠道按任务路由使用 */
  featureCode?: string
  paramValues?: Record<string, string>
  /** 目录声明的推荐技能，运行时拼进 <scene> 让模型优先加载，不必从全部技能里盲选 */
  skills?: string[]
  /** 推荐先读的子模板（相对技能根），命中时省掉一次技能内部再路由 */
  templates?: string[]
  /** 按本轮已连接的建模 MCP 追加对应技能：B3.5–B3.12 这类"看用户装了什么"的任务用 */
  skillsByHost?: boolean
  /** 只有对应 MCP 连接器真的连上时才追加的技能（如 photoshop），没连就不提，免得模型白读一遍 */
  skillsIfConnected?: string[]
}

export interface ModelAnnotationRef {
  title: string
  path: string
  count: number
  text: string
}

/** 对齐原版 conversationRef.ts：用户消息引用的历史对话胶囊 */
export interface ConversationRef {
  title: string
  path: string
}

export type DeliverableKind = FileCategory

export interface Deliverable {
  path: string
  title: string
  kind: DeliverableKind
  size?: number
}

export interface AskQuestion {
  question: string
  type: 'single_select' | 'multi_select'
  options: string[]
}

export interface AskAnswer {
  question: string
  selected: string[]
  text?: string
}

export interface AskUserToolData {
  kind: 'ask_user'
  questions: AskQuestion[]
  answers: AskAnswer[]
}

export interface AskImageEditToolData {
  kind: 'ask_image_edit'
  hint: string
  sourcePath: string
  editedPath?: string
  /** 原分辨率独立透明 mask（透明区=待编辑区），供 edit_image_with_ref 的 mask_image_path 使用 */
  maskPath?: string
  result: 'confirmed' | 'cancelled'
}

import type { SubagentStreamEvent } from './subagentTypes'
export type { AsyncSubagentToolData, SubagentStreamEvent } from './subagentTypes'

export interface GenerateImageToolData {
  kind: 'generate_image'
  prompt: string
  imagePath: string
  /** 一次调用产出多张（batch>1）时的全部成图路径；imagePath 恒等于首张，兼容旧消费方 */
  imagePaths?: string[]
  referenceImagePath?: string
  /** 实际出图的渠道名（多渠道降级链中命中的渠道） */
  channelName?: string
  /** 实际出图的模型名 */
  model?: string
  /** 实际命中的渠道 id（「再来一张」据此恢复单次渠道） */
  channelId?: string
  /** 出图参数（「再来一张」据此恢复画幅/种子/负向词/重绘强度） */
  size?: string
  seed?: number
  negativePrompt?: string
  strength?: number
}

export interface RegulationChunk {
  cite: string
  standardName: string
  standardNo: string
  clauseId: string
  pageNo?: number
  /** 条文所在 PDF 的本机路径（语料里给了 path 且文件存在时才有，用于跳页看原文版面） */
  sourcePdf?: string
  text: string
  explanation?: string
  validityStatus: string
  supersededBy?: string
  warningText?: string
  isMandatory?: boolean
  sourceFile?: string
}

export interface RegulationToolData {
  kind: 'regulation_chunks'
  queriesUsed: string[]
  total: number
  retrievedChunks: RegulationChunk[]
}

/** 二次条文核验：按 cite 回查正文 / 效力 / 替代关系，可选带该页版面图 */
export interface RegulationClauseVerificationData {
  kind: 'regulation_clause_verification'
  verified: Array<RegulationChunk & { found: true; pageImage?: string }>
  missing: string[]
}

/** 规范原文阅读：按 cite 定位条文，返回同标准的前后各 N 条 */
export interface RegulationClauseContextResult {
  ok: boolean
  cite: string
  standardNo: string
  standardName: string
  clauseId: string
  current: RegulationChunk | null
  before: RegulationChunk[]
  after: RegulationChunk[]
  error?: string
}

export type RegulationCompareMatch = 'same-clause' | 'keyword' | 'none'

export interface RegulationCompareSuccessor {
  standardNo: string
  standardName: string
  /** 继任标准里疑似对应的条文；match=none 时为空 */
  clauses: RegulationChunk[]
  match: RegulationCompareMatch
}

/** 新旧条文对照：旧条给继任候选，新条给被它替代的旧条 */
export interface RegulationCompareResult {
  ok: boolean
  cite: string
  current: RegulationChunk | null
  successor?: RegulationCompareSuccessor
  superseded?: RegulationChunk[]
  note?: string
  error?: string
}

export interface TodoItem {
  content: string
  status: 'pending' | 'in_progress' | 'completed'
}

export interface WriteTodosToolData {
  kind: 'write_todos'
  todos: TodoItem[]
}

export type ImageEditAnswer =
  | { action: 'confirm'; imagePath: string; maskPath?: string }
  | { action: 'cancel' }

/**
 * 平面人工审核的回复：确认时带回编辑后的整份 plan.json；reextract 表示按新的图层用途重新识别
 * （layers：用途 → 图层名列表，用途取 wall / door / window / column / room / axis / stair / railing）。
 */
export type PlanReviewAnswer =
  | { action: 'confirm'; plan: Record<string, unknown> }
  | { action: 'cancel' }
  | { action: 'reextract'; layers: Record<string, string[]> }

export interface PlanReviewToolData {
  kind: 'review_plan'
  planPath: string
  result: 'confirmed' | 'cancelled' | 'reextract'
  revisions?: string[]
}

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
import type { PptOperation, PptWorkbenchSelection } from './protocolPpt'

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
  /** 规范库语料更新清单地址（https）；留空则不启用在线检查 */
  corpusManifestUrl?: string
  /** 严格证据模式：正文出现 <source> 引用但未登记证据时，强制补一轮（默认关闭） */
  strictEvidence?: boolean
}

/** 灵感/素材库配置：folderPath 指向含 inspiration-index.json 的本地目录（与 RegulationConfig 同构） */
export interface InspirationConfig {
  folderPath: string
  /** 本地向量模型目录；缺失时退化为纯关键词 */
  clipModelDir?: string
  /** CLIP 模型下载镜像：huggingface / hf-mirror / custom */
  clipMirror?: 'huggingface' | 'hf-mirror' | 'custom'
  clipMirrorUrl?: string
}

/** 本地向量模型文件清单中的一项（状态查询用） */
export interface ClipModelFileStatus {
  name: string
  present: boolean
  sizeBytes?: number
}

/** 本地向量模型状态（设置页「本地向量模型」区块） */
export interface ClipModelStatus {
  /** missing = 关键文件不全；downloading = 正在下载；ready = 可加载 */
  state: 'missing' | 'downloading' | 'ready'
  modelDir: string
  files: ClipModelFileStatus[]
  /** 已就绪/已下载文件的总字节数 */
  sizeBytes: number
  /** state=downloading 时的进度 */
  download?: { file: string; downloadedBytes: number; totalBytes: number }
}

/** 向量模型下载进度事件（主进程 → 渲染进程） */
export interface ClipModelDownloadProgress {
  file: string
  downloadedBytes: number
  totalBytes: number
  /** 全部文件合计进度 0~1 */
  overallRatio: number
}

/**
 * 自动更新的当前状态。main 进程是唯一真源，界面只渲染它推送过来的快照。
 * disabled：开发模式或未打包，检查更新没有意义
 */
export type UpdateStatus =
  | 'disabled'
  | 'idle'
  | 'checking'
  | 'available'
  | 'downloading'
  | 'downloaded'
  | 'up-to-date'
  | 'error'

export interface UpdateState {
  status: UpdateStatus
  /** 当前运行的版本 */
  currentVersion: string
  /** 新版本号（available / downloading / downloaded 时有） */
  version?: string
  releaseNotes?: string
  /** 下载进度 0-100 */
  percent?: number
  bytesPerSecond?: number
  transferred?: number
  total?: number
  error?: string
}

/** 应用内重建灵感索引的结果（设置页「重建索引」按钮） */
export interface InspirationRebuildResult {
  ok: boolean
  folder: string
  recordCount: number
  recipeCount: number
  assetCount: number
  /** 成功算出文本/图像向量的记录数 */
  textVectorCount: number
  imageVectorCount: number
  /** 是否算了向量（模型未下载时为 false，索引仅含关键词元数据） */
  vectorsComputed: boolean
  /** 逐文件错误（已截断，完整计数见 errorCount） */
  errors: { path: string; error: string }[]
  errorCount: number
  elapsedMs: number
  error?: string
}

/** 重建索引进度事件（主进程 → 渲染进程） */
export interface InspirationRebuildProgress {
  phase: 'scan' | 'text-vectors' | 'image-vectors' | 'vectors' | 'write'
  done: number
  total: number
}

export interface WebSearchConfig {
  enabled: boolean
  provider: 'duckduckgo' | 'tavily' | 'bocha'
  apiKey?: string
}

export interface WebSearchResultItem {
  title: string
  url: string
  snippet: string
}

export interface WebSearchToolData {
  kind: 'web_search'
  query: string
  provider: string
  results: WebSearchResultItem[]
}

/**
 * 灵感/素材库统一索引记录（inspiration-index.json 内 records 的元素）。
 * localPath 相对索引文件所在目录，素材文件本体不搬动、只在索引里引用。
 */
export interface InspirationIndexRecord {
  id: string
  /** recipe = 建筑参考图 + 生图配方；asset = 3D 模型 / 贴图 / HDRI 素材 */
  kind: 'recipe' | 'asset'
  title: string
  tags: string[]
  /** 配方风格：photo / render 等（仅 recipe） */
  style?: string
  /** 建筑类型：villa_house / cityscape / highrise / traditional / futuristic / commercial / public / rural / other_arch（仅 recipe） */
  buildingType?: string
  /** 生图提示词原文（仅 recipe） */
  prompt?: string
  /** 相对灵感库目录的本地文件路径（参考图或素材文件，可为目录如贴图集） */
  localPath?: string
  /** 贴图通道 → 相对 localPath 的文件路径（如 { diffuse: "1K/xxx_albedo.jpg", normal: "1K/xxx_normal.jpg" }）；仅贴图类 asset */
  channels?: Record<string, string>
  /** 贴图可用分辨率（像素边长，如 [1024, 2048, 4096]）；仅贴图类 asset */
  resolutions?: number[]
  /** 远程来源页 / 原图 URL */
  sourceUrl?: string
  /** 来源说明（如素材出处、配方库名称） */
  source: string
  /** 文本向量（base64 Float32Array，512 维，Chinese-CLIP）；索引 v2 起可选，缺失时该条只走关键词打分 */
  textVector?: string
  /** 图像向量（base64 Float32Array，512 维）；配方参考图/贴图预览图才有 */
  imageVector?: string
}

export interface InspirationHit {
  id: string
  kind: 'recipe' | 'asset'
  title: string
  score: number
  style?: string
  buildingType?: string
  prompt?: string
  /** 解析后的本机绝对路径（文件不存在时不下发，改走 sourceUrl） */
  filePath?: string
  /** 贴图通道 → 绝对路径（与 filePath 同级拼出）；仅贴图类 asset */
  channels?: Record<string, string>
  /** 贴图可用分辨率（像素边长）；仅贴图类 asset */
  resolutions?: number[]
  sourceUrl?: string
  source: string
  tags: string[]
}

export interface InspirationToolData {
  kind: 'search_inspiration'
  query: string
  /** 本地命中总数（截断前） */
  total: number
  localHits: InspirationHit[]
  /** 本次是否用上了向量（语义/以图搜图）混合打分；模型未下载或索引无向量时为 false */
  vectorUsed?: boolean
  /** 用户同意后是否走了联网检索 */
  webFallbackUsed: boolean
  webProvider?: string
  webResults?: WebSearchResultItem[]
}

export interface PptProposal {
  proposalId: string
  pptPath: string
  summary: string
  operations: PptOperation[]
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

export interface McpHostState {
  state: 'ready' | 'plugin-missing' | 'host-not-running' | 'handshake-failed'
  hostRunning?: boolean
  pluginInstalled?: boolean
  reason?: string
}

export interface RuntimeMcpServerSpec {
  name: string
  label: string
  description: string
  command: string
  args: string[]
  env?: Record<string, string>
  hostState?: McpHostState
}

/** 运行时侧 MCP 熔断状态（同一连接器连续握手失败后暂停重连） */
export interface McpQuarantineEntry {
  name: string
  /** 熔断到期时间戳（ms） */
  until: number
  /** 查询时刻的剩余毫秒数 */
  remainingMs: number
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

export type RuntimeOutbound =
  | { type: 'ready' }
  | { type: 'mcp_check_done'; requestId: string; ok: boolean; toolCount?: number; reason?: string }
  /** 熔断状态变化或查询回执；requestId 仅查询/重置时有，主动推送时缺省 */
  | { type: 'mcp_quarantine'; requestId?: string; entries: McpQuarantineEntry[] }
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
      error?: string
    }
  | { type: 'distill_done'; requestId: string; projectId: string; ok: boolean; updated: boolean } | { type: 'force_compact_done'; requestId: string; threadId: string; ok: boolean; compacted: boolean; archivePath?: string; reason?: string } | { type: 'side_answer'; requestId: string; threadId: string; ok: boolean; text?: string; error?: string } | { type: 'outbound_request'; url: string; method: string }
  | { type: 'newchat'; requestId: string; threadId: string; title: string }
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

export interface TurnUsageStats {
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheCreationTokens: number
  totalTokens: number
  modelCalls: number
  /** 最后一次模型调用的 inputTokens：上下文用量显示用它（整轮累计会把多调用轮次虚高成 100%） */
  lastInputTokens?: number
  model?: string
}
