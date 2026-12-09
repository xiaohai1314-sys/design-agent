import type {
  AgentAttachment,
  AgentDecision,
  AnthropicAuthStyle,
  ApiProtocol,
  AskAnswer,
  ConversationRef,
  Deliverable,
  ImageEditAnswer,
  PerspectiveCalibrationAnswer,
  PlanReviewAnswer,
  ImageChannelTestLevel,
  ImageChannelTestResult,
  ImageGenChannel,
  ImageGenConfig,
  ClipModelDownloadProgress,
  ClipModelStatus,
  InspirationConfig,
  InspirationHit,
  InspirationRebuildProgress,
  InspirationRebuildResult,
  ComposerMode,
  ModelAnnotationRef,
  ModelProviderProfile,
  McpQuarantineEntry,
  PermissionMode,
  PersistedPendingInteraction,
  PptProposal,
  PptOperation,
  PptWorkbenchSelection,
  RegulationConfig,
  RegulationClauseContextResult,
  RegulationCompareResult,
  RegulationScope,
  VisionConfig,
  RuntimeOutbound,
  SceneParam,
  TodoItem,
  UpdateState,
  WebSearchConfig,
  WebSearchResultItem
} from './protocol'
import type { UpdateInstallResult } from './updatePolicy'
import type { ReviewFeedbackPayload, ReviewFeedbackStats } from './reviewFeedback'
import type { OutboundRecord } from './outboundLog'
import type { SelectedMcpConnector } from './mcp'
import type { ProjectProfile } from './projectProfile'
import type { JobRecord } from './jobs'
export type { FileSnapshotEntry } from './fileSnapshots'
import type { FileSnapshotEntry } from './fileSnapshots'

export const IPC_CHANNELS = {
  AgentSend: 'agent:send',
  AgentResume: 'agent:resume',
  AgentUserAnswer: 'agent:user-answer',
  AgentImageEditAnswer: 'agent:image-edit-answer',
  AgentPerspectiveCalibrationAnswer: 'agent:perspective-calibration-answer',
  AgentPlanReviewAnswer: 'agent:plan-review-answer',
  AgentAbort: 'agent:abort',
  AgentCancelAsyncTask: 'agent:cancel-async-task',
  AgentForceCompact: 'agent:force-compact',
  AgentSideAsk: 'agent:side-ask',
  AgentDirectImage: 'agent:direct-image',
  AgentCancelDirectImage: 'agent:cancel-direct-image',
  AgentGetPermissionMode: 'agent:get-permission-mode',
  AgentSetPermissionMode: 'agent:set-permission-mode',
  AgentPickFiles: 'agent:pick-files',
  AgentPickFolder: 'agent:pick-folder',
  AgentAuthorizeDroppedFile: 'agent:authorize-dropped-file',
  AgentSaveAnnotatedImage: 'agent:save-annotated-image',
  AgentWriteTempImage: 'agent:write-temp-image',
  AgentEvent: 'agent:event',

  WindowMinimize: 'window:minimize',
  WindowMaximizeToggle: 'window:maximize-toggle',
  WindowClose: 'window:close',
  WindowIsMaximized: 'window:is-maximized',
  WindowMaximizeChanged: 'window:maximize-changed',

  TasksList: 'tasks:list',
  TasksCreate: 'tasks:create',
  TasksBranch: 'tasks:branch',
  TasksSnapshots: 'tasks:snapshots',
  TasksRename: 'tasks:rename',
  TasksDelete: 'tasks:delete',
  TasksReadTranscript: 'tasks:read-transcript',
  TaskNotificationsOpenRequested: 'task-notifications:open-requested',

  ProjectsList: 'projects:list',
  ProjectsCreate: 'projects:create',
  ProjectsRename: 'projects:rename',
  ProjectsDelete: 'projects:delete',
  ProjectsReadMemory: 'projects:read-memory',
  ProjectsReadCharter: 'projects:read-charter',
  ProjectsSaveCharter: 'projects:save-charter',
  ProjectsReadMeta: 'projects:read-meta',
  ProjectsUpdateMeta: 'projects:update-meta',
  ProjectsReadProfile: 'projects:read-profile',
  ProjectsSaveProfile: 'projects:save-profile',
  ProjectsRecentDeliverables: 'projects:recent-deliverables',

  SettingsGetGeneral: 'settings:get-general',
  SettingsSaveGeneral: 'settings:save-general',
  RecentFilesList: 'recent-files:list',
  RecentFilesRemove: 'recent-files:remove',

  ModelsGetSettings: 'models:get-settings',
  ModelsSaveSettings: 'models:save-settings',
  ModelsDiscoverCcSwitch: 'models:discover-cc-switch',
  ModelsFetchModelList: 'models:fetch-model-list',
  ModelsTestConnection: 'models:test-connection',
  ModelsTestVision: 'models:test-vision',
  ModelsTestImageChannel: 'models:test-image-channel',
  WebSearchTest: 'web-search:test',
  ModelsGetClipModelStatus: 'models:get-clip-model-status',
  ModelsDownloadClipModel: 'models:download-clip-model',
  ModelsCancelClipModel: 'models:cancel-clip-model',
  ModelsClipModelDownloadProgress: 'models:clip-model-download-progress',
  ModelsRebuildInspirationIndex: 'models:rebuild-inspiration-index',
  ModelsInspirationRebuildProgress: 'models:inspiration-rebuild-progress',
  ModelsSearchInspiration: 'models:search-inspiration',

  UpdatesGetState: 'updates:get-state',
  UpdatesCheck: 'updates:check',
  UpdatesDownload: 'updates:download',
  UpdatesInstall: 'updates:install',
  UpdatesChanged: 'updates:changed',

  JobsList: 'jobs:list',
  JobsCancel: 'jobs:cancel',
  JobsChanged: 'jobs:changed',

  ReviewsSubmitFeedback: 'reviews:submit-feedback',
  ReviewsFeedbackStats: 'reviews:feedback-stats',

  BackupExport: 'backup:export',
  BackupImport: 'backup:import',

  NetListOutbound: 'net:list-outbound',
  NetClearOutbound: 'net:clear-outbound',

  McpListConnectors: 'mcp:list-connectors',
  McpSetEnabled: 'mcp:set-enabled',
  McpCheckConnection: 'mcp:check-connection',
  McpInstallPlugin: 'mcp:install-plugin',
  McpCheckUpdates: 'mcp:check-updates',
  McpQuarantineGet: 'mcp:quarantine-get',
  McpQuarantineReset: 'mcp:quarantine-reset',

  CadPreviewPrepare: 'cad-preview:prepare',
  ModelPreviewPrepare: 'model-preview:prepare',

  CalibrationPickFiles: 'calibration:pick-files',
  CalibrationInspect: 'calibration:inspect',
  CalibrationLayerPreview: 'calibration:layer-preview',
  CalibrationLayerVectors: 'calibration:layer-vectors',
  CalibrationListTemplates: 'calibration:list-templates',
  CalibrationSaveTemplate: 'calibration:save-template',
  CalibrationDeleteTemplate: 'calibration:delete-template',
  CalibrationBuild: 'calibration:build',
  CalibrationApplyDecisions: 'calibration:apply-decisions',
  CalibrationReviseFloor: 'calibration:revise-floor',
  CalibrationReextractFloor: 'calibration:reextract-floor',
  CalibrationExportDxf: 'calibration:export-dxf',
  CalibrationExportGlb: 'calibration:export-glb',
  CalibrationCancel: 'calibration:cancel',
  CalibrationProgress: 'calibration:progress',

  FilesListWorkspace: 'files:list-workspace',
  FilesListLibrary: 'files:list-library',
  FilesAddLibraryFolder: 'files:add-library-folder',
  FilesRemoveLibraryFolder: 'files:remove-library-folder',
  FilesReadPreview: 'files:read-preview',
  FilesReadThumb: 'files:read-thumb',
  FilesReadBytes: 'files:read-bytes',
  FilesSaveText: 'files:save-text',
  FilesSaveAs: 'files:save-as',
  FilesListSnapshots: 'files:list-snapshots',
  FilesRestoreSnapshot: 'files:restore-snapshot',
  ClipboardWriteImage: 'clipboard:write-image',
  PptWorkbenchApplyProposal: 'ppt-workbench:apply-proposal',
  PptWorkbenchApplyEdits: 'ppt-workbench:apply-edits',
  PptWorkbenchUndo: 'ppt-workbench:undo',
  PptWorkbenchRedo: 'ppt-workbench:redo',
  ShellOpenPath: 'shell:open-path',
  ShellShowItemInFolder: 'shell:show-item-in-folder',
  SkillsList: 'skills:list',
  SkillsSyncState: 'skills:sync-state',
  SkillsSyncNow: 'skills:sync-now',
  DiagnosticsRecent: 'diagnostics:recent',
  LogsExport: 'logs:export',
  RegulationStats: 'regulations:stats',
  RegulationListDocs: 'regulations:list-docs',
  RegulationClauseContext: 'regulations:clause-context',
  RegulationCompare: 'regulations:compare',
  RegulationCorpusStatus: 'regulations:corpus-status',
  RegulationCorpusCheck: 'regulations:corpus-check',
  RegulationCorpusUpdate: 'regulations:corpus-update',
  RegulationSemanticStatus: 'regulations:semantic-status',
  RegulationSemanticDownload: 'regulations:semantic-download',
  RegulationSemanticBuild: 'regulations:semantic-build',
  DocumentsIndexSummary: 'documents:index-summary',
  MemoryGetGlobalPreferences: 'memory:get-global-preferences',
  MemorySaveGlobalPreferences: 'memory:save-global-preferences',
  PricingGetLibrary: 'pricing:get-library',
  PricingImportLibrary: 'pricing:import-library',
  PricingUpdateMeta: 'pricing:update-meta',
  PricingGetItems: 'pricing:get-items',
  PricingSaveItems: 'pricing:save-items',
  PricingDownloadTemplate: 'pricing:download-template',
  PricingOpenFolder: 'pricing:open-folder',
  EyedropperCapture: 'eyedropper:capture',
  EyedropperOpen: 'eyedropper:open',
  EyedropperPick: 'eyedropper:pick',
  EyedropperCancel: 'eyedropper:cancel',
  EyedropperShortcutStatus: 'eyedropper:shortcut-status',
  CanvasExportPng: 'canvas:export-png',
  CanvasSavePngData: 'canvas:save-png-data',
  CanvasLoad: 'canvas:load',
  CanvasSave: 'canvas:save',
  CanvasImportAsset: 'canvas:import-asset',
  CanvasExportPackage: 'canvas:export-package',
  CanvasImportPackage: 'canvas:import-package'
} as const

export interface ProjectSummary {
  id: string
  name: string
  folderPath: string
  createdAt: number
  updatedAt: number
}

export interface ProjectMeta {
  domain?: string
  projectType?: string
  region?: string
  area?: string
  budget?: string
  brief?: string
}

export interface RecentFileEntry {
  path: string
  name: string
  kind: 'image' | 'file'
  size?: number
  lastUsedAt: number
}

export interface LocalLibraryEntry {
  path: string
  name: string
  group: 'image' | 'cad3d' | 'doc'
  sourceLabel: 'AI 交付成果' | '近期使用文件' | '工作区成果'
  size: number
  updatedAt: number
}

export interface LocalLibrarySnapshot {
  items: LocalLibraryEntry[]
  folders: string[]
  defaultWorkspaceRoot: string
}

export type AppThemeMode = 'light' | 'dark' | 'system'

export interface AppGeneralSettings {
  closeToTray: boolean
  desktopNotifications: boolean
  themeMode: AppThemeMode
  /** 全局取色器（Alt+F2）系统级快捷键是否启用；默认 true */
  eyedropperShortcutEnabled: boolean
}

export interface EyedropperShortcutState {
  accelerator: string
  enabled: boolean
  registered: boolean
  error: string | null
}

export interface RegulationStatsResult {
  folderPath: string
  fileCount: number
  chunkCount: number
  sampleFiles: string[]
  /** 规范库里最新的文件修改时间（ISO），用于提示用户资料是否可能过期 */
  updatedAt?: string
}

/** 规范库已入库清单（来自 reg-indexer 的 reg_documents） */
export interface RegulationDocumentRow {
  filePath: string
  title: string
  standardCode: string
  status: string
  statusLabel: string
  pageCount: number
  indexStatus: string
  fileSize: number
  fileMtime: number
  /** 索引报告里的说明（如扫描件无文本层、需外部转可搜索 PDF） */
  warningText?: string
}

export interface RegulationDocumentListResult {
  documents: RegulationDocumentRow[]
  error?: string
}

/** 文档知识库索引摘要（每文件 chunk 数与失败原因，不含正文） */
export interface DocumentIndexSummaryEntry {
  file: string
  path: string
  chunks: number
  size: number
  mtimeMs: number
  error?: string
  truncated?: string
}

export interface DocumentIndexSummary {
  folder: string
  builtAt: string
  files: DocumentIndexSummaryEntry[]
  truncated?: string
}

/** 规范库当前生效的语料来源：自定义目录 / 托管语料 / 内置示例 */
export type RegulationCorpusSource = 'custom' | 'managed' | 'bundled'

/** 规范库语料版本与覆盖范围（设置页展示） */
export interface RegulationCorpusStatus {
  folderPath: string
  source: RegulationCorpusSource
  /** 托管语料的版本号（形如 2026.11.30.1）；内置或自定义目录时为空 */
  corpusVersion?: string
  /** 语料打包时间（ISO） */
  corpusUpdatedAt?: string
  region?: { province?: string; scope?: string[] }
  fileCount: number
  chunkCount: number
  /** 目录内文件的最新修改时间（ISO） */
  updatedAt?: string
  /** 已配置的更新清单地址 */
  manifestUrl?: string
  lastCheckedAt?: string
}

/** 检查语料更新（只拉清单，不下载文件） */
export interface RegulationCorpusCheckResult {
  ok: boolean
  manifestUrl: string
  localVersion?: string
  remoteVersion?: string
  hasUpdate: boolean
  notes?: string
  remoteUpdatedAt?: string
  error?: string
}

/** 下载并安装语料更新 */
export interface RegulationCorpusUpdateResult {
  ok: boolean
  version?: string
  updatedFiles: number
  removedFiles: number
  error?: string
}

/** 规范语义索引（混合检索）状态：模型下载、侧车索引与构建进度 */
export interface RegulationSemanticStatus {
  modelReady: boolean
  modelDir: string
  downloading: { file: string; downloadedBytes: number; totalBytes: number } | null
  building: { phase: string; done: number; total: number } | null
  index: { ready: boolean; count: number; builtAt?: string; model?: string }
  error?: string
}

export interface RegulationSemanticBuildResult {
  ok: boolean
  count: number
  embedded: number
  reused: number
  error?: string
}

/** 全局造价单价库（userData/price-library.json）的状态 */
export interface PriceLibraryMetaInput {
  region?: string
  effectiveDate?: string
  note?: string
}

export interface PriceLibraryStats {
  path: string
  exists: boolean
  itemCount: number
  currency?: string
  region?: string
  effectiveDate?: string
  note?: string
  updatedAt?: string
}

/** 单价明细读取结果（设置页明细表用） */
export interface PriceLibraryItemsResult {
  exists: boolean
  items: Array<{
    category?: string
    code?: string
    name: string
    spec?: string
    basis?: string
    basisSource?: 'inferred' | 'manual'
    waste?: number
    price: number
    unit?: string
  }>
  meta: {
    currency?: string
    region?: string
    effectiveDate?: string
    note?: string
    fees?: Array<{ name: string; rate: number }>
  }
}

export interface PriceLibrarySaveResult {
  ok: boolean
  error?: string
  stats?: PriceLibraryStats
}

export interface PriceLibraryImportResult {
  ok: boolean
  canceled?: boolean
  error?: string
  stats?: PriceLibraryStats
}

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

export interface CalibrationCheck {
  severity: 'ok' | 'info' | 'warn' | 'error'
  code: string
  title: string
  detail: string
}

export interface CalibrationFrameInfo {
  index: number
  frame: string
  label: string
  kind: 'plan' | 'elevation' | 'section' | 'ignore'
  level: number | 'roof' | null
  bbox: [number, number, number, number]
  size_mm: [number, number]
  entities: number
  texts: number
  layers: Record<string, number>
  thumb: string | null
}

/**
 * 校准长任务的分步进度事件（主进程 → 渲染进程广播）。
 * 校准由多段 Python 脚本串行组成（逐层提取 → 审核底图 → 整楼合并 → 体检），
 * 每段开始时推一条，前端据此显示当前阶段与整体进度，而不是只转圈。
 */
export interface CalibrationProgressEvent {
  /** 哪个入口在跑：build / revise-floor / reextract-floor / apply-decisions / export-dxf / export-glb */
  action: string
  /** 机器可读阶段：extract / review-prep / building-merge / diagnose / export / apply */
  stage: string
  /** 给用户看的一句话（如「正在提取第 2/3 层：L2」） */
  label: string
  index?: number
  total?: number
  at: number
}

export interface CalibrationInspectResult {
  file: string
  name: string
  units: string
  scale_to_mm: number
  tangent_warning: string | null
  checks: CalibrationCheck[]
  frames: CalibrationFrameInfo[]
}

export interface CalibrationLayerPreviewResult {
  file: string
  frame: string
  image: string
  extent: [number, number, number, number]
  size_px: [number, number]
  layers: Array<{ name: string; count: number; role: string; vectorCount: number; totalVectors?: number }>
  layer_vectors: Record<string, Array<[number, number, number, number]>>
  layer_vector_totals?: Record<string, number>
}

export interface CalibrationLayerVectorsResult {
  layer: string
  total: number
  segments: Array<[number, number, number, number]>
}

export interface CalibrationExportGlbResult {
  path: string
  bytes: number
  vertices: number
  triangles: number
  meshes: number
  bounds_m: [number, number, number]
}

export interface CalibrationLayerTemplate {
  id: string
  name: string
  builtin?: boolean
  description?: string
  roles: Record<string, string>
  updatedAt: number
}

export interface CalibrationFloorSummary {
  level: number
  name: string
  elevation: number
  height: number
  plan_path?: string
  align_offset: [number, number]
  wall_count: number
  opening_count: number
  room_count: number
  low_conf_rooms: number
  warnings_count: number
  has_site: boolean
  wall_segments: Array<[number, number, number, number]>
}

export interface CalibrationConflictItem {
  id: string
  severity: 'warn' | 'info'
  category: 'storey_height' | 'window_sill' | 'opening_code' | 'parapet' | 'alignment' | 'site_grade'
  level: number | null
  target?: string | null
  title: string
  detail: string
  plan_value?: string | null
  elev_value?: string | null
  current_choice: 'plan' | 'elev' | 'custom'
}

export interface CalibrationBuildingReport {
  path: string
  schema: string
  building_type?: string
  floors: CalibrationFloorSummary[]
  facade: {
    ground_elevation?: number | null
    parapet_height?: number | null
    cornice_count: number
    base_zone?: Record<string, unknown> | null
  }
  conflicts: CalibrationConflictItem[]
  /** apply-decisions 时同步各层独立 plan.json 失败等需要人看一眼的问题 */
  warnings?: string[]
}

export interface CalibrationExportDxfResult {
  path: string
  floors: Array<{ level: number | string; tag: string; name?: string }>
  counts: Record<string, number>
  layers: string[]
}

export interface CalibrationBuildPayload {
  rootDir?: string
  planEntries: Array<{ file: string; frame: string; level: number | 'roof'; label: string }>
  elevEntries: Array<{ file: string; frame: string; kind: 'elevation' | 'section' }>
  layerRoles: Record<string, string>
  defaultHeight?: number
  buildingType?: string
}

export interface CalibrationBuildResult {
  ok: boolean
  outputPath: string
  isBuilding: boolean
  floorPlans: Array<{
    level: number
    name: string
    planPath: string
    prepPath: string
    /** 审核底图 PNG 路径（来自 review.json 的 image 字段，非 review.json 本身） */
    backdropPath: string | null
  }>
  report: CalibrationBuildingReport
  log: string
}

export interface CalibrationDecisionPayload {
  floor_heights?: Record<string, number>
  floor_offsets?: Record<string, [number, number]>
  parapet_height?: number | null
  ground_elevation?: number | null
  opening_overrides?: Array<{
    level: number
    id?: string
    only_calibrated?: boolean
    width?: number
    height?: number
    sill?: number
  }>
}

export interface SkillInfo {
  name: string
  description: string
  path: string
  /**
   * 技能契约（A+ 隔离）：SKILL.md frontmatter 可声明 `allowed-tools`（逗号分隔，
   * 该技能工作流依赖的内置/MCP 工具名）与 `min-runtime`（契约版本，现恒为 1）。
   * 未声明则视为无契约约束（legacy 技能，缺省可用）。
   */
  contract?: {
    /** 声明的依赖工具名（规范化小写） */
    allowedTools: string[]
    /** 契约版本（当前恒为 1；将来 runtime 工具语义大改时升版拒绝旧技能） */
    minRuntime: number
  }
  /** 契约校验失败：声明的工具在当前 runtime 不存在（该技能不进 system prompt，模型不会调用必然失败的技能） */
  contractBroken?: { missingTools: string[] }
}

/** 远端技能热更新的状态快照（主进程唯一持有，界面只读） */
export interface SkillSyncStateInfo {
  status: 'idle' | 'disabled' | 'syncing' | 'updated' | 'up-to-date' | 'error'
  manifestUrl?: string
  version?: string
  lastCheckedAt?: string
  updatedFiles: string[]
  updatedSkills: string[]
  skippedFiles: number
  error?: string
}

/** 运行时落盘的结构化错误诊断（.design-agent/diagnostics） */
export interface DiagnosticEntry {
  schema?: string
  at: string
  kind: string
  code: string
  title: string
  hint: string
  tool?: string
  args?: Record<string, unknown>
  message: string
}

/** 一键导出用户现场日志包（appLogger.exportLogsBundle） */
export interface LogsExportResult {
  ok: boolean
  exportPath?: string
  fileCount?: number
  error?: string
}

export interface WorkspaceEntry {
  name: string
  path: string
  isDirectory: boolean
  size: number
  updatedAt: number
}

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

export interface McpConnectorInfo {
  name: string
  label: string
  requirement: string
  description: string
  enabled: boolean
  available: boolean
  hostInstalled: boolean
  hostPath?: string
  /** 从安装路径解析出的宿主版本（如 2024 / 8 / 4.2），解析不出时为空 */
  hostVersion?: string
  /** 宿主版本低于连接器支持的最低版本时为 true */
  hostOutdated?: boolean
  hostMinVersion?: string
  hostRunning: boolean
  canInstallPlugin: boolean
  pluginInstalled?: boolean
  /** 宿主插件应放置的目录（有值时可在界面上一键打开） */
  pluginTargetDir?: string
  /** 内置连接器包版本（.design-agent-mcp.json） */
  packageVersion?: string
  statusText: string
}

export interface McpUpdateEntry {
  name: string
  label: string
  current?: string
  latest: string
  notes?: string
}

export interface McpUpdateCheckResult {
  /** 是否配置了更新源（DESIGN_AGENT_MCP_INDEX_URL） */
  configured: boolean
  indexUrl?: string
  checkedAt?: string
  updates: McpUpdateEntry[]
  error?: string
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
  /** 默认权限模式下渲染端已取得用户确认；完全访问模式下忽略 */
  approved?: boolean
}

export interface DirectImageResult {
  ok: boolean
  paths?: string[]
  channelName?: string
  model?: string
  /** 实际送出的参考图张数（小于 requestedRefCount 即发生能力降级） */
  usedRefCount?: number
  requestedRefCount?: number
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

export interface DesignAgentBridgeApi {
  app?: {
    getPathForFile: (file: File) => Promise<string>
  }
  window: {
    minimize: () => void
    toggleMaximize: () => void
    close: () => void
    isMaximized: () => Promise<boolean>
    onMaximizeChanged: (listener: (maximized: boolean) => void) => () => void
  }
  taskNotifications: {
    onOpenRequested: (listener: (threadId: string) => void) => () => void
  }
  settings: {
    getGeneral: () => Promise<AppGeneralSettings>
    saveGeneral: (next: AppGeneralSettings) => Promise<AppGeneralSettings>
  }
  recentFiles: {
    list: () => Promise<RecentFileEntry[]>
    remove: (path: string) => Promise<RecentFileEntry[]>
  }
  agent: {
    send: (payload: SendMessagePayload) => Promise<{ ok: boolean; requestId?: string; error?: string }>
    resume: (payload: { threadId: string; decision: AgentDecision }) => Promise<void>
    userAnswer: (payload: { threadId: string; answers: AskAnswer[] }) => Promise<void>
    imageEditAnswer: (payload: { threadId: string; id: string; answer: ImageEditAnswer }) => Promise<void>
    perspectiveCalibrationAnswer: (payload: {
      threadId: string
      id: string
      answer: PerspectiveCalibrationAnswer
    }) => Promise<void>
    planReviewAnswer: (payload: { threadId: string; id: string; answer: PlanReviewAnswer }) => Promise<void>
    saveAnnotatedImage: (payload: {
      sourcePath: string
      dataUrl: string
      maskDataUrl?: string
      rootDir?: string
    }) => Promise<{ imagePath: string; maskPath?: string }>
    writeTempImage: (payload: { base64: string; name?: string; rootDir?: string }) => Promise<AgentAttachment>
    stop: (threadId: string) => Promise<void>
    /** 取消本轮内某个后台异步子任务（前端卡片上的「取消」按钮） */
    cancelAsyncTask: (payload: { threadId: string; taskId: string }) => Promise<void>
    forceCompact: (threadId: string) => Promise<ForceCompactResult>
    sideAsk: (payload: SideAskPayload) => Promise<SideAskResult>
    /** 画布 AI 节点直连出图；审批跟随当前权限模式 */
    directImage: (payload: DirectImagePayload) => Promise<DirectImageResult>
    /** 取消该任务进行中的直连出图（占位卡「停止」按钮） */
    cancelDirectImage: (payload: { threadId: string }) => Promise<void>
    getPermissionMode: () => Promise<PermissionMode>
    setPermissionMode: (mode: PermissionMode) => Promise<PermissionMode>
    pickFiles: () => Promise<AgentAttachment[]>
    pickFolder: (purpose?: 'project' | 'library' | 'model-settings') => Promise<string | null>
    onEvent: (listener: (event: RuntimeOutbound) => void) => () => void
  }
  tasks: {
    list: () => Promise<TaskSummary[]>
    create: (payload: { title?: string; projectId?: string | null; rootDir?: string }) => Promise<TaskSummary>
    /** 追问分支：新建任务并继承源任务到 turnId 为止的对话上下文（源任务不变） */
    branch: (sourceTaskId: string, turnId: string) => Promise<TaskSummary | null>
    /** 终态快照：taskId → 快照（仅含有快照的任务）；用于列表摘要与重开加速 */
    snapshots: () => Promise<Record<string, import('./taskSnapshot').TaskSnapshot>>
    rename: (threadId: string, title: string) => Promise<TaskSummary[]>
    delete: (threadId: string) => Promise<void>
    readTranscript: (threadId: string) => Promise<PersistedTurnItem[]>
  }
  projects: {
    list: () => Promise<ProjectSummary[]>
    create: (payload: { name: string; folderPath: string }) => Promise<ProjectSummary>
    rename: (projectId: string, name: string) => Promise<ProjectSummary[]>
    delete: (projectId: string) => Promise<void>
    readMemory: (projectId: string) => Promise<{ memory: string; decisions: string }>
    readCharter: (rootDir: string) => Promise<string>
    saveCharter: (rootDir: string, content: string) => Promise<void>
    readMeta: (projectId: string) => Promise<ProjectMeta>
    updateMeta: (projectId: string, meta: ProjectMeta) => Promise<ProjectMeta>
    /** 读取完整项目档案 project.json（不存在时返回空档案） */
    readProfile: (projectId: string) => Promise<ProjectProfile>
    saveProfile: (projectId: string, profile: ProjectProfile) => Promise<ProjectProfile>
    /** 项目列表页：该项目下全部任务的最近 AI 交付物（按时间倒序） */
    recentDeliverables: (projectId: string) => Promise<LocalLibraryEntry[]>
  }
  models: {
    getSettings: () => Promise<ModelSettingsState>
    saveSettings: (settings: ModelSettingsState) => Promise<ModelSettingsState>
    discoverCcSwitch: () => Promise<{ candidates: CcSwitchCandidate[]; error?: string }>
    testConnection: (
      profile: ModelProviderProfile
    ) => Promise<{
      ok: boolean
      latencyMs: number
      detail?: string
      error?: string
      resolvedBaseUrl?: string
      resolvedUseResponsesApi?: boolean
      resolvedAuthStyle?: AnthropicAuthStyle
    }>
    /** 发一张测试小图，实测这个模型配置能不能看图 */
    testVision: (profile: ModelProviderProfile) => Promise<{
      ok: boolean
      latencyMs: number
      detail?: string
      error?: string
      visionSupported?: boolean
      resolvedBaseUrl?: string
      resolvedUseResponsesApi?: boolean
      resolvedAuthStyle?: AnthropicAuthStyle
    }>
    testImageChannel: (
      channel: ImageGenChannel,
      level: ImageChannelTestLevel
    ) => Promise<ImageChannelTestResult>
    /** 从中转站/API 渠道拉取可用模型列表（自动尝试 /v1/models 与 /models） */
    fetchModelList: (payload: {
      id?: string
      ccUid?: string
      baseUrl: string
      apiKey: string
      protocol?: ApiProtocol
      authStyle?: AnthropicAuthStyle
      source?: 'llm' | 'image'
    }) => Promise<{
      ok: boolean
      models: string[]
      latencyMs: number
      error?: string
    }>
    /** 查询本地向量模型（Chinese-CLIP）状态：缺失/下载中/就绪 */
    getClipModelStatus: (modelDir: string) => Promise<ClipModelStatus>
    /** 下载向量模型到指定目录（首次使用时）；支持镜像配置与进度推送 */
    downloadClipModel: (
      payload:
        | string
        | { modelDir: string; mirror?: 'huggingface' | 'hf-mirror' | 'custom'; customUrl?: string }
    ) => Promise<ClipModelStatus>
    cancelClipModelDownload: () => Promise<{ cancelled: boolean }>
    onClipModelDownloadProgress: (cb: (p: ClipModelDownloadProgress) => void) => () => void
    /** 扫描灵感库目录并重建 inspiration-index.json（端口径与种子生成器一致） */
    rebuildInspirationIndex: (payload: {
      folder: string
      clipModelDir?: string
    }) => Promise<InspirationRebuildResult>
    onInspirationRebuildProgress: (cb: (p: InspirationRebuildProgress) => void) => () => void
    /** 本地灵感/素材库检索（关键词 + 可选 CLIP 语义向量 / 以图搜图） */
    searchInspiration: (payload: {
      query: string
      /** 以图搜图：参考图路径（需已授权读取） */
      imagePath?: string
      kind?: 'recipe' | 'asset'
      limit?: number
    }) => Promise<{
      ok: boolean
      folder?: string
      indexTotal: number
      total: number
      vectorUsed: boolean
      imageUsed: boolean
      hits: InspirationHit[]
      error?: string
    }>
  }
  webSearch: {
    /** 用已保存或草稿配置跑一次真实检索（设置页「测试搜索」） */
    test: (payload: {
      query?: string
      config?: WebSearchConfig
    }) => Promise<{
      ok: boolean
      provider?: string
      results?: WebSearchResultItem[]
      error?: string
    }>
  }
  updates: {
    /** 当前状态快照；界面挂载时先取一次，之后靠 onChanged 跟进 */
    getState: () => Promise<UpdateState>
    /** 手动检查更新（启动时也会自动检查一次，那条失败不弹错） */
    check: () => Promise<UpdateState>
    /** 用户确认后才开始下载，安装包很大，不在后台偷偷拉 */
    download: () => Promise<UpdateState>
    /** 退出并安装已下载的更新；有后台任务时先返回 active-jobs，确认后带 force 再调 */
    install: (options?: { force?: boolean }) => Promise<UpdateInstallResult>
    onChanged: (cb: (state: UpdateState) => void) => () => void
  }
  /** 外发请求清单：仅主机 + 路径 + 方法，不含查询串与请求体 */
  net: {
    listOutbound: () => Promise<OutboundRecord[]>
    clearOutbound: () => Promise<{ ok: boolean }>
  }
  /** 项目数据备份：打包 / 恢复工作区与本地会话数据 */
  backup: {
    exportAll: () => Promise<{
      ok: boolean
      canceled?: boolean
      files?: number
      bytes?: number
      skipped?: number
      path?: string
      error?: string
    }>
    restore: () => Promise<{
      ok: boolean
      canceled?: boolean
      workspaces?: number
      appData?: boolean
      warnings?: string[]
      path?: string
      error?: string
    }>
  }
  /** 审图闸门反馈：用户对「未通过」判定的确认 / 误杀标记，用于统计误杀率 */
  reviews: {
    submitFeedback: (payload: ReviewFeedbackPayload) => Promise<{ ok: boolean }>
    feedbackStats: () => Promise<ReviewFeedbackStats>
  }
  /** 统一任务账本：长任务列表、取消与变更广播（JobDock 使用） */
  jobs: {
    list: () => Promise<JobRecord[]>
    /** 取消一个声明了 cancellable 的任务；返回是否真正发出取消 */
    cancel: (id: string) => Promise<{ ok: boolean }>
    onChanged: (cb: (jobs: JobRecord[]) => void) => () => void
  }
  mcp: {
    listConnectors: (force?: boolean) => Promise<McpConnectorInfo[]>
    setEnabled: (payload: { name: string; enabled: boolean }) => Promise<McpConnectorInfo[]>
    checkConnection: (name: string) => Promise<{ ok: boolean; toolCount?: number; reason?: string }>
    installPlugin: (name: string) => Promise<{ ok: boolean; message: string }>
    /** 只读检查连接器包是否有新版本（不下载、不覆盖） */
    checkUpdates: () => Promise<McpUpdateCheckResult>
    /** 查询运行时侧 MCP 熔断（连续连接失败后暂停重连） */
    getQuarantine: () => Promise<McpQuarantineEntry[]>
    /** 解除熔断；缺省 name 时清空全部 */
    resetQuarantine: (name?: string) => Promise<McpQuarantineEntry[]>
  }
  cadPreview: {
    prepare: (filePath: string) => Promise<CadPreviewResult>
  }
  calibration: {
    pickFiles: () => Promise<Array<{ path: string; name: string }>>
    inspect: (payload: { filePath: string; rootDir?: string }) => Promise<CalibrationInspectResult>
    layerPreview: (payload: { filePath: string; frame?: string; rootDir?: string }) => Promise<CalibrationLayerPreviewResult>
    layerVectors: (payload: { filePath: string; frame?: string; layer: string; rootDir?: string }) => Promise<CalibrationLayerVectorsResult>
    listTemplates: () => Promise<CalibrationLayerTemplate[]>
    saveTemplate: (template: { id?: string; name: string; description?: string; roles: Record<string, string> }) => Promise<CalibrationLayerTemplate[]>
    deleteTemplate: (id: string) => Promise<CalibrationLayerTemplate[]>
    build: (payload: CalibrationBuildPayload) => Promise<CalibrationBuildResult>
    applyDecisions: (payload: {
      outputPath: string
      decisions: CalibrationDecisionPayload
    }) => Promise<CalibrationBuildingReport>
    reviseFloor: (payload: {
      planPath: string
      buildingPath?: string
      level?: number
      editedPlan: Record<string, unknown>
    }) => Promise<{
      ok: boolean
      prepPath: string
      backdropPath: string | null
      summary: string
      report?: CalibrationBuildingReport
      warnings?: string[]
    }>
    reextractFloor: (payload: {
      planPath: string
      buildingPath?: string
      level?: number
      layers: Record<string, string[]>
    }) => Promise<{
      ok: boolean
      prepPath: string
      backdropPath: string | null
      summary: string
      report?: CalibrationBuildingReport
      warnings?: string[]
    }>
    exportDxf: (payload: { outputPath: string; levels?: string }) => Promise<CalibrationExportDxfResult>
    exportGlb: (payload: { sourcePath: string }) => Promise<CalibrationExportGlbResult>
    /** 取消正在运行的校准 Python 任务；返回被终止的进程数 */
    cancel: () => Promise<{ ok: boolean; cancelled: number }>
    /** 订阅校准长任务的分步进度（主进程广播） */
    onProgress: (listener: (ev: CalibrationProgressEvent) => void) => () => void
  }
  modelPreview: {
    prepare: (filePath: string) => Promise<ModelPreviewResult>
  }
  files: {
    listWorkspace: (dirPath: string, rootDir: string) => Promise<WorkspaceEntry[]>
    listLibrary: () => Promise<LocalLibrarySnapshot>
    addLibraryFolder: (folderPath: string) => Promise<LocalLibrarySnapshot>
    removeLibraryFolder: (folderPath: string) => Promise<LocalLibrarySnapshot>
    readPreview: (filePath: string) => Promise<{
      kind: 'text' | 'image' | 'binary'
      content?: string
      mime?: string
      size: number
    }>
    readThumb: (
      filePath: string
    ) => Promise<{
      ok: boolean
      dataUrl?: string
      width?: number
      height?: number
      /** 文件 mtime：渲染端缓存据此失效（文件被覆盖/回滚后不再永显旧图） */
      mtimeMs?: number
      error?: string
    }>
    readBytes: (filePath: string) => Promise<{ ok: boolean; base64?: string; size?: number; error?: string }>
    saveText: (filePath: string, content: string, rootDir?: string) => Promise<{ ok: boolean; error?: string }>
    saveAs: (filePath: string) => Promise<{ ok: boolean; savedPath?: string; canceled?: boolean; error?: string }>
    listSnapshots: (filePath: string, rootDir?: string) => Promise<FileSnapshotEntry[]>
    restoreSnapshot: (
      filePath: string,
      snapshotId: string,
      rootDir?: string
    ) => Promise<{ ok: boolean; error?: string; restoredFrom?: FileSnapshotEntry }>
  }
  clipboard: {
    writeImage: (filePath: string) => Promise<{ ok: boolean; error?: string }>
  }
  pptWorkbench: {
    applyProposal: (proposal: PptProposal) => Promise<{
      ok: boolean
      appliedCount: number
      canUndo?: boolean
      /** 接受提案同样走 PptEditService：返回递增后的修订号，渲染端必须同步 */
      revision?: number
      error?: string
    }>
    /** 手动编辑：写回一组操作，返回是否还能继续撤销；带 operationId 幂等重放、expectedRevision 乐观锁 */
    applyEdits: (payload: {
      pptPath: string
      operations: PptOperation[]
      /** 本次编辑的幂等键：重放同 id 同内容直接返回缓存结果，不重复应用 */
      operationId?: string
      /** 调用方持有的修订号：与当前不符时拒绝（stale），防止两处同时改 */
      expectedRevision?: number
    }) => Promise<{ ok: boolean; appliedCount: number; canUndo: boolean; canRedo?: boolean; revision?: number; error?: string }>
    /** 撤销上一版（内存栈为空时尝试恢复磁盘快照）；revision 为撤销后的当前修订号 */
    undo: (pptPath: string) => Promise<{ ok: boolean; canUndo: boolean; canRedo?: boolean; revision?: number; error?: string }>
    /** 重做被撤销的一版（任何新编辑会清空重做栈） */
    redo: (pptPath: string) => Promise<{ ok: boolean; canUndo: boolean; canRedo?: boolean; revision?: number; error?: string }>
  }
  skills: {
    list: () => Promise<SkillInfo[]>
    /** 远端技能热更新状态（未配置同步源时为 disabled） */
    syncState: () => Promise<SkillSyncStateInfo>
    /** 立即检查并拉取技能更新 */
    syncNow: () => Promise<SkillSyncStateInfo>
  }
  diagnostics: {
    /** 读取某工作区最近的结构化错误诊断（不传 rootDir 时用默认工作区） */
    recent: (rootDir?: string) => Promise<{ rootDir: string; entries: DiagnosticEntry[] }>
    /** 一键导出日志包（主进程 logs + 内存缓冲 + 各任务 diagnostics），完成后自动在文件管理器定位 */
    exportBundle: () => Promise<LogsExportResult>
  }
  regulations: {
    stats: () => Promise<RegulationStatsResult>
    /** 已入库规范清单（标题/编号/页数/索引状态） */
    listDocs: () => Promise<RegulationDocumentListResult>
    /** 按 cite 读取条文原文与同标准的前后条文（本地 JSON 语料） */
    clauseContext: (cite: string) => Promise<RegulationClauseContextResult>
    /** 新旧条文对照：旧条给继任候选，新条给被它替代的旧条 */
    compare: (cite: string) => Promise<RegulationCompareResult>
    /** 当前生效的语料版本、来源与覆盖范围 */
    corpusStatus: () => Promise<RegulationCorpusStatus>
    /** 拉取远端清单并与本地版本比较；manifestUrl 为空时使用设置里的地址 */
    corpusCheck: (manifestUrl?: string) => Promise<RegulationCorpusCheckResult>
    /** 下载并安装语料更新 */
    corpusUpdate: (manifestUrl?: string) => Promise<RegulationCorpusUpdateResult>
    /** 语义模型下载状态与侧车索引状态 */
    semanticStatus: () => Promise<RegulationSemanticStatus>
    /** 下载/补齐语义模型（约 24MB，国内可走 hf-mirror） */
    semanticDownload: (mirror?: boolean) => Promise<{ ok: boolean; error?: string }>
    /** 构建/增量更新语义索引（只嵌入新增或变更的页面） */
    semanticBuild: () => Promise<RegulationSemanticBuildResult>
  }
  documents: {
    /** 文档知识库索引摘要（每文件 chunk 数、失败/截断原因） */
    indexSummary: () => Promise<DocumentIndexSummary>
  }
  memory: {
    /** 全局偏好（跨项目）文件内容；文件不存在时返回空字符串 */
    getGlobalPreferences: () => Promise<{ path: string; content: string }>
    saveGlobalPreferences: (content: string) => Promise<{ ok: boolean }>
  }
  pricing: {
    getLibrary: () => Promise<PriceLibraryStats>
    /** 选择一个 JSON / Excel (.xlsx) 单价表导入为全局单价库（可附带地区与生效日期） */
    importLibrary: (meta?: PriceLibraryMetaInput) => Promise<PriceLibraryImportResult>
    /** 更新已导入单价库的地区 / 生效日期（不重新导入明细） */
    updateMeta: (meta: { region?: string; effectiveDate?: string }) => Promise<{
      ok: boolean
      error?: string
      stats?: PriceLibraryStats
    }>
    openFolder: () => Promise<void>
    /** 读取完整单价明细（明细表编辑用） */
    getItems: () => Promise<PriceLibraryItemsResult>
    /** 写回明细（口径标记为 manual 的条目不会被重新推断覆盖） */
    saveItems: (items: PriceLibraryItemsResult['items']) => Promise<PriceLibrarySaveResult>
    /** 另存单价表模板（xlsx，含口径说明页） */
    downloadTemplate: () => Promise<{ ok: boolean; path?: string; canceled?: boolean; error?: string }>
  }
  shell: {
    openPath: (targetPath: string) => Promise<string>
    showItemInFolder: (targetPath: string) => Promise<void>
  }
  eyedropper: {
    open: () => Promise<void>
    capture: () => Promise<EyedropperCapturePayload | null>
    pick: (hex: string) => Promise<{ ok: boolean }>
    cancel: () => Promise<void>
    getShortcutState: () => Promise<EyedropperShortcutState>
  }
  canvas: {
    exportPng: (payload: {
      rect: { x: number; y: number; width: number; height: number }
      suggestedName?: string
    }) => Promise<{ ok: boolean; savedPath?: string; canceled?: boolean; error?: string }>
    savePngData: (payload: {
      dataUrl: string
      suggestedName?: string
    }) => Promise<{ ok: boolean; savedPath?: string; canceled?: boolean; error?: string }>
    load: (payload: {
      scope: 'task' | 'global'
      rootDir?: string
    }) => Promise<{ ok: boolean; raw?: string; storagePath?: string; error?: string }>
    save: (payload: {
      scope: 'task' | 'global'
      rootDir?: string
      raw: string
    }) => Promise<{ ok: boolean; storagePath?: string; error?: string }>
    importAsset: (payload: {
      sourcePath: string
      scope: 'task' | 'global'
      rootDir?: string
    }) => Promise<{ ok: boolean; path?: string; copied?: boolean; error?: string }>
    exportPackage: (payload: {
      raw: string
      manifest: string
      assets: Array<{ sourcePath: string; packagePath: string }>
      suggestedName?: string
    }) => Promise<{
      ok: boolean
      savedPath?: string
      canceled?: boolean
      error?: string
      missingFiles?: string[]
    }>
    importPackage: (payload: {
      scope: 'task' | 'global'
      rootDir?: string
    }) => Promise<{
      ok: boolean
      boardRaw?: string
      pathMap?: Record<string, string>
      canceled?: boolean
      error?: string
    }>
  }
}
