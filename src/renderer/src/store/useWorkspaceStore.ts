import { create } from 'zustand'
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
import { applyThemeMode } from '../lib/theme'
import type {
  AgentAttachment,
  AgentDecision,
  AgentToolAction,
  AskAnswer,
  AskQuestion,
  AuthorizationRequestContext,
  ConversationRef,
  ImageEditAnswer,
  PlanReviewAnswer,
  ModelAnnotationRef,
  ModelProviderProfile,
  PermissionMode,
  PptProposal,
  PptWorkbenchSelection,
  RuntimeOutbound,
  SceneParam,
  TodoItem,
  WriteTodosToolData
} from '@shared/protocol'
import { inheritInterruptedTodos, settleCompletedTodos } from '@shared/todoUtils'
import { ccCandidateProfileId, candidateToProfile, filterActiveRecognizedCandidates } from './ccSwitchHelpers'
export { ccCandidateProfileId, candidateToProfile, filterActiveRecognizedCandidates }
import { createAgentSlice } from './slices/agentSlice'
import { createComposerSlice } from './slices/composerSlice'
import { createModelsSlice } from './slices/modelsSlice'
import { createSettingsSlice } from './slices/settingsSlice'
import { createWorkspaceSlice } from './slices/workspaceSlice'

/**
 * M3：token / reasoning 事件按 ~30ms 合并后再交给 store，避免每个 token 都复制对话数组、触发整段 Markdown 重新渲染。
 * 其他事件到达前会先把积压的文字刷出去，保证事件顺序不变。
 */
function subscribeAgentEventsBatched(handle: (ev: RuntimeOutbound) => void): () => void {
  let pending: RuntimeOutbound[] = []
  let timer: ReturnType<typeof setTimeout> | null = null
  const flush = (): void => {
    if (timer) {
      clearTimeout(timer)
      timer = null
    }
    const batch = pending
    pending = []
    for (const ev of batch) handle(ev)
  }
  const off = window.designAgent.agent.onEvent((ev) => {
    if (ev.type === 'token' || ev.type === 'reasoning') {
      const last = pending[pending.length - 1]
      if (
        last &&
        (last.type === 'token' || last.type === 'reasoning') &&
        last.type === ev.type &&
        last.threadId === ev.threadId &&
        last.requestId === ev.requestId
      ) {
        pending[pending.length - 1] = { ...last, delta: last.delta + ev.delta } as RuntimeOutbound
      } else {
        pending.push(ev)
      }
      if (!timer) timer = setTimeout(flush, 32)
      return
    }
    flush()
    handle(ev)
  })
  return () => {
    flush()
    off()
  }
}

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

export interface PendingPlanReviewState {
  requestId: string
  id: string
  hint: string
  planPath: string
  prepPath: string
}

export type ComposerMode = 'general' | 'image' | 'modeling' | 'report' | 'regulation'

export interface ThreadSlice {
  turns: PersistedTurnItem[]
  running: boolean
  pendingInterrupt: PendingInterruptState | null
  pendingAskUser: PendingAskUserState | null
  pendingImageEdit: PendingImageEditState | null
  pendingPlanReview: PendingPlanReviewState | null
  latestTodos: TodoItem[]
}

interface PreviewTarget {
  path: string
  title: string
  compareBeforePath?: string
  compareMode?: boolean
}

interface WorkspaceState {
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
  activeView: 'chat' | 'toolbox' | 'library' | 'calibration' | 'canvas' | 'projects'
  composerMode: ComposerMode
  recentFiles: RecentFileEntry[]
  regulationStats: RegulationStatsResult | null
  generalSettings: AppGeneralSettings | null
  slices: Record<string, ThreadSlice>
  permissionMode: PermissionMode
  thinkingEnabled: boolean
  aiSchemeMode: boolean
  modelSettings: ModelSettingsState | null
  ccSwitchCandidates: CcSwitchCandidate[]
  ccSwitchLoading: boolean
  settingsModalOpen: boolean
  workbenchOpen: boolean
  workbenchTab: 'files' | 'deliverables' | 'preview' | 'skills' | 'memory'
  previewTarget: PreviewTarget | null

  init: () => Promise<void>
  selectTask: (taskId: string | null) => Promise<void>
  createNewTask: (options?: {
    title?: string
    projectId?: string | null
    rootDir?: string
  }) => Promise<TaskSummary>
  /** 追问分支：从源任务某轮回答分叉出新任务（继承上下文），失败返回 null */
  branchTask: (sourceTaskId: string, turnId: string) => Promise<TaskSummary | null>
  renameTask: (taskId: string, title: string) => Promise<void>
  deleteTask: (taskId: string) => Promise<void>
  createProject: (name: string, folderPath: string) => Promise<ProjectSummary>
  renameProject: (projectId: string, name: string) => Promise<void>
  deleteProject: (projectId: string) => Promise<void>
  setActiveProjectId: (projectId: string | null) => void
  closeTab: (taskId: string) => void
  setActiveView: (view: 'chat' | 'toolbox' | 'library' | 'calibration' | 'canvas' | 'projects') => void
  setComposerMode: (mode: ComposerMode) => void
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
  resolvePptProposal: (pptPath: string, accept: boolean) => Promise<void>

  sendMessage: (params: {
    text: string
    attachments?: AgentAttachment[]
    annotations?: ModelAnnotationRef[]
    conversationRefs?: ConversationRef[]
    sceneParam?: SceneParam
  }) => Promise<{ ok: boolean; error?: string }>
  resolveInterrupt: (threadId: string, decision: AgentDecision) => Promise<void>
  submitUserAnswer: (threadId: string, answers: AskAnswer[]) => Promise<void>
  submitImageEditAnswer: (threadId: string, id: string, answer: ImageEditAnswer) => Promise<void>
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
  setWorkbenchTab: (tab: 'files' | 'deliverables' | 'preview' | 'skills' | 'memory') => void
  /** 重新扫描技能目录（模型自建技能、远端热更新后无需重启即可看到） */
  refreshSkills: () => Promise<void>
  openFilePreview: (
    path: string,
    title: string,
    options?: { compareBeforePath?: string; compareMode?: boolean }
  ) => void
  handleRuntimeEvent: (event: RuntimeOutbound) => void
}

function emptySlice(): ThreadSlice {
  return {
    turns: [],
    running: false,
    pendingInterrupt: null,
    pendingAskUser: null,
    pendingImageEdit: null,
    pendingPlanReview: null,
    latestTodos: []
  }
}

function extractLatestTodos(turns: PersistedTurnItem[]): TodoItem[] {
  for (let i = turns.length - 1; i >= 0; i--) {
    const t = turns[i]
    if (t.role === 'assistant') {
      if (!t.todos || t.todos.length === 0) return []
      return t.status === 'completed' ? settleCompletedTodos(t.todos) : t.todos
    }
  }
  return []
}

function extractPendingFromTurns(
  turns: PersistedTurnItem[]
): Pick<ThreadSlice, 'pendingInterrupt' | 'pendingAskUser' | 'pendingImageEdit' | 'pendingPlanReview'> {
  const lastAssistant = [...turns].reverse().find((t) => t.role === 'assistant')
  if (!lastAssistant || lastAssistant.role !== 'assistant' || !lastAssistant.pendingInteraction) {
    return { pendingInterrupt: null, pendingAskUser: null, pendingImageEdit: null, pendingPlanReview: null }
  }
  const pending = lastAssistant.pendingInteraction
  if (pending.kind === 'interrupt') {
    return {
      pendingInterrupt: {
        requestId: pending.requestId,
        actions: pending.actions,
        authorization: pending.authorization,
        message: pending.message,
        delta: pending.delta
      },
      pendingAskUser: null,
      pendingImageEdit: null,
      pendingPlanReview: null
    }
  }
  if (pending.kind === 'ask_user') {
    return {
      pendingInterrupt: null,
      pendingAskUser: {
        requestId: pending.requestId,
        id: pending.id,
        questions: pending.questions,
        interaction: pending.interaction
      },
      pendingImageEdit: null,
      pendingPlanReview: null
    }
  }
  if (pending.kind === 'ask_plan_review') {
    return {
      pendingInterrupt: null,
      pendingAskUser: null,
      pendingImageEdit: null,
      pendingPlanReview: {
        requestId: pending.requestId,
        id: pending.id,
        hint: pending.hint,
        planPath: pending.planPath,
        prepPath: pending.prepPath
      }
    }
  }
  return {
    pendingInterrupt: null,
    pendingAskUser: null,
    pendingImageEdit: {
      requestId: pending.requestId,
      id: pending.id,
      hint: pending.hint,
      imagePath: pending.imagePath
    },
    pendingPlanReview: null
  }
}

let initInFlight: Promise<void> | null = null
let offAgentEvents: (() => void) | null = null
let offNotificationOpen: (() => void) | null = null

function composeStore(set: (partial: Partial<WorkspaceState> | ((state: WorkspaceState) => Partial<WorkspaceState>)) => void, get: () => WorkspaceState): WorkspaceState {
  return ({

  ...createAgentSlice(set, get),
  ...createComposerSlice(set, get),
  ...createModelsSlice(set, get),
  ...createSettingsSlice(set, get),
  ...createWorkspaceSlice(set, get),

  // 初始状态字段（切片只声明方法；字段统一在此给出初值）
  initialized: false,
  tasks: [],
  taskSnapshots: {},
  projects: [],
  skills: [],
  mcpConnectors: [],
  draftAnnotations: [],
  draftConversationRefs: [],
  pptSelection: null,
  pendingPptProposals: {},
  activeProjectId: null,
  activeTaskId: null,
  openTabIds: [],
  activeView: 'chat',
  composerMode: 'general',
  recentFiles: [],
  regulationStats: null,
  generalSettings: null,
  slices: {},
  permissionMode: 'default',
  thinkingEnabled: false,
  aiSchemeMode: true,
  modelSettings: null,
  ccSwitchCandidates: [],
  ccSwitchLoading: false,
  settingsModalOpen: false,
  workbenchOpen: true,
  workbenchTab: 'files',
  previewTarget: null,

  // init 横跨全部切片（读各类配置 + 订阅事件总线），保留在组合层
  init: async () => {
    if (get().initialized) return
    if (initInFlight) return initInFlight

    initInFlight = (async () => {
      const [tasks, projects, modelSettings, permissionMode, skills, mcpConnectors, recentFiles, generalSettings, regulationStats, taskSnapshots] =
        await Promise.all([
          window.designAgent.tasks.list(),
          window.designAgent.projects.list(),
          window.designAgent.models.getSettings(),
          window.designAgent.agent.getPermissionMode(),
          window.designAgent.skills.list(),
          window.designAgent.mcp.listConnectors(),
          window.designAgent.recentFiles.list(),
          window.designAgent.settings.getGeneral(),
          window.designAgent.regulations.stats(),
          window.designAgent.tasks.snapshots()
        ])

      offAgentEvents?.()
      offAgentEvents = subscribeAgentEventsBatched((ev) => {
        get().handleRuntimeEvent(ev)
      })
      offNotificationOpen?.()
      offNotificationOpen = window.designAgent.taskNotifications.onOpenRequested((tid) => {
        void get().selectTask(tid)
      })

      applyThemeMode(generalSettings.themeMode ?? 'light')

      set({
        initialized: true,
        tasks,
        taskSnapshots,
        projects,
        modelSettings,
        permissionMode,
        skills,
        mcpConnectors,
        recentFiles,
        generalSettings,
        regulationStats
      })

      void get().refreshCcSwitchCandidates()

      if (tasks.length > 0) {
        await get().selectTask(tasks[0].id)
      }
    })().finally(() => {
      initInFlight = null
    })

    return initInFlight
  },
  }) as WorkspaceState
}

export const useWorkspaceStore = create<WorkspaceState>()(composeStore)
