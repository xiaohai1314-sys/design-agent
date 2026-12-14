import type {
  AppGeneralSettings,
  AppThemeMode,
  CcSwitchCandidate,
  McpConnectorInfo,
  ModelSettingsState,
  PersistedTurnItem,
  ProjectSummary,
  RecentFileEntry,
  RegulationStatsResult,
  SkillInfo,
  TaskSummary
} from '@shared/ipc'
import type { TaskSnapshot } from '@shared/taskSnapshot'
import type {
  AgentAttachment,
  AgentDecision,
  AgentToolAction,
  AskAnswer,
  AskQuestion,
  AuthorizationRequestContext,
  ComposerMode,
  ConversationRef,
  ImageEditAnswer,
  PerspectiveCalibrationAnswer,
  ModelAnnotationRef,
  PlanReviewAnswer,
  PermissionMode,
  PptProposal,
  PptWorkbenchSelection,
  RegulationScope,
  SceneParam,
  RuntimeOutbound,
  TodoItem
} from '@shared/protocol'

export interface PendingInterruptState {
  requestId: string
  actions: AgentToolAction[]
  authorization: AuthorizationRequestContext
  message: string
  delta?: string
}

export interface PendingAskUserState {
  requestId: string
  id?: string
  questions: AskQuestion[]
  interaction?: 'host-readiness'
}

export interface PendingImageEditState {
  requestId: string
  id: string
  hint: string
  imagePath: string
}

export interface PendingPerspectiveCalibrationState {
  requestId: string
  id: string
  hint: string
  imagePath: string
}

export interface PendingPlanReviewState {
  requestId: string
  id: string
  hint: string
  planPath: string
  prepPath: string
}

export type { ComposerMode }

export interface ThreadSlice {
  turns: PersistedTurnItem[]
  running: boolean
  pendingInterrupt: PendingInterruptState | null
  pendingAskUser: PendingAskUserState | null
  pendingImageEdit: PendingImageEditState | null
  pendingPerspectiveCalibration: PendingPerspectiveCalibrationState | null
  pendingPlanReview: PendingPlanReviewState | null
  latestTodos: TodoItem[]
}

export interface PreviewTarget {
  path: string
  title: string
  compareBeforePath?: string
  compareMode?: boolean
}


export interface WorkspaceState {
  initialized: boolean
  tasks: TaskSummary[]
  /** 任务终态快照（taskId → 快照）：列表/摘要即时展示，终态事件时就地更新 */
  taskSnapshots: Record<string, TaskSnapshot>
  projects: ProjectSummary[]
  skills: SkillInfo[]
  mcpConnectors: McpConnectorInfo[]
  draftAnnotations: ModelAnnotationRef[]
  draftConversationRefs: ConversationRef[]
  pptSelection: PptWorkbenchSelection | null
  pendingPptProposals: Record<string, PptProposal>
  activeProjectId: string | null
  activeTaskId: string | null
  openTabIds: string[]
  activeView: 'chat' | 'toolbox' | 'library' | 'regulation-library' | 'calibration' | 'canvas' | 'projects'
  composerMode: ComposerMode
  /**
   * 输入框草稿：放在 store 而不是 App 的 useState 里，避免每次按键都重渲染 App
   * 及其下整段聊天记录（长对话里 Markdown 全量重解析会把输入拖到几百毫秒）。
   */
  composerText: string
  /** 单次生图渠道覆盖（模板/一键同款选中）：仅下一次发送生效，不改全局主渠道 */
  pendingImageChannelId: string | null
  /** 校准台等外部页面送入画布的资产：CanvasBoard 消费后自动落成节点并清空 */
  pendingCanvasAsset: { path: string; name: string; kind: 'image' | 'file' } | null
  recentFiles: RecentFileEntry[]
  regulationStats: RegulationStatsResult | null
  generalSettings: AppGeneralSettings | null
  slices: Record<string, ThreadSlice>
  /**
   * 主进程确认仍在运行的会话 id（init 时回读、终态事件时移除）。
   * 渲染层重载会丢失 slices 里的 running 标记，靠它恢复「运行中」，避免误判空闲后被运行时拒绝。
   */
  liveThreadIds: string[]
  permissionMode: PermissionMode
  thinkingEnabled: boolean
  aiSchemeMode: boolean
  modelSettings: ModelSettingsState | null
  ccSwitchCandidates: CcSwitchCandidate[]
  ccSwitchLoading: boolean
  settingsModalOpen: boolean
  workbenchOpen: boolean
  workbenchTab: 'files' | 'deliverables' | 'preview' | 'skills' | 'memory' | 'review'
  previewTarget: PreviewTarget | null

  init: () => Promise<void>
  selectTask: (taskId: string | null) => Promise<void>
  createNewTask: (options?: {
    title?: string
    projectId?: string | null
    rootDir?: string
    /** 首页默认入口保留当前 composerMode；其他入口一律归位 general */
    preserveComposerMode?: boolean
  }) => Promise<TaskSummary>
  /** 追问分支：从源任务某轮回答分叉出新任务（继承上下文），失败返回 null */
  branchTask: (sourceTaskId: string, turnId: string) => Promise<TaskSummary | null>
  /** btw 侧问加入主对话：只追加一条用户回合（主进程已持久化），不新起回合、不排队 */
  appendSteerTurn: (threadId: string, turn: Extract<PersistedTurnItem, { role: 'user' }>) => void
  renameTask: (taskId: string, title: string) => Promise<void>
  deleteTask: (taskId: string) => Promise<void>
  createProject: (name: string, folderPath: string) => Promise<ProjectSummary>
  renameProject: (projectId: string, name: string) => Promise<void>
  deleteProject: (projectId: string) => Promise<void>
  setActiveProjectId: (projectId: string | null) => void
  closeTab: (taskId: string) => void
  setActiveView: (view: 'chat' | 'toolbox' | 'library' | 'regulation-library' | 'calibration' | 'canvas' | 'projects') => void
  setComposerMode: (mode: ComposerMode) => void
  /** 输入框草稿：支持 React 式函数更新，调用点无需区分直接值/updater */
  setComposerText: (next: string | ((prev: string) => string)) => void
  setPendingImageChannelId: (id: string | null) => void
  setPendingCanvasAsset: (
    asset: { path: string; name: string; kind: 'image' | 'file' } | null
  ) => void
  refreshRecentFiles: () => Promise<void>
  refreshRegulationStats: () => Promise<void>
  saveGeneralSettings: (next: AppGeneralSettings) => Promise<void>
  setThemeMode: (mode: AppThemeMode) => Promise<void>

  refreshMcpConnectors: (force?: boolean) => Promise<void>
  toggleMcpConnector: (name: string, enabled: boolean) => Promise<void>

  attachAnnotationRef: (ref: ModelAnnotationRef) => void
  removeAnnotationRef: (path: string) => void
  clearDraftAnnotations: () => void

  attachConversationRef: (ref: ConversationRef) => void
  removeConversationRef: (path: string) => void
  clearDraftConversationRefs: () => void

  setPptSelection: (sel: PptWorkbenchSelection | null) => void
  resolvePptProposal: (
    pptPath: string,
    accept: boolean
  ) => Promise<{ ok?: boolean; canUndo?: boolean; revision?: number; error?: string } | void>

  sendMessage: (params: {
    text: string
    attachments?: AgentAttachment[]
    annotations?: ModelAnnotationRef[]
    conversationRefs?: ConversationRef[]
    sceneParam?: SceneParam
    /** 查规范入口：retrieve 时运行时直接检索并返回条文，不调用模型 */
    regulationScope?: RegulationScope
    /** 单次生图渠道覆盖（画布节点用；缺省走输入区 pendingImageChannelId） */
    imageChannelId?: string
  }) => Promise<{ ok: boolean; error?: string }>
  resolveInterrupt: (threadId: string, decision: AgentDecision) => Promise<void>
  submitUserAnswer: (threadId: string, answers: AskAnswer[]) => Promise<void>
  submitImageEditAnswer: (threadId: string, id: string, answer: ImageEditAnswer) => Promise<void>
  submitPerspectiveCalibrationAnswer: (
    threadId: string,
    id: string,
    answer: PerspectiveCalibrationAnswer
  ) => Promise<void>
  submitPlanReviewAnswer: (threadId: string, id: string, answer: PlanReviewAnswer) => Promise<void>
  stopTask: (threadId: string) => Promise<void>

  setPermissionMode: (mode: PermissionMode) => Promise<void>
  setThinkingEnabled: (on: boolean) => void
  setAiSchemeMode: (on: boolean) => void
  setSettingsModalOpen: (open: boolean) => void
  saveModelSettings: (next: ModelSettingsState) => Promise<void>
  setActiveProfileId: (profileId: string) => Promise<void>
  refreshCcSwitchCandidates: () => Promise<void>
  importAndActivateCandidate: (candidate: CcSwitchCandidate) => Promise<void>

  setWorkbenchOpen: (open: boolean) => void
  setWorkbenchTab: (tab: 'files' | 'deliverables' | 'preview' | 'skills' | 'memory' | 'review') => void
  /** 重新扫描技能目录（模型自建技能、远端热更新后无需重启即可看到） */
  refreshSkills: () => Promise<void>
  openFilePreview: (
    path: string,
    title: string,
    options?: { compareBeforePath?: string; compareMode?: boolean }
  ) => void
  handleRuntimeEvent: (event: RuntimeOutbound) => void
}
