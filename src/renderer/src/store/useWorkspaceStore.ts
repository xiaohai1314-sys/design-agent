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

export function ccCandidateProfileId(uid: string): string {
  return `cc_${uid.replace(/[^a-zA-Z0-9_-]/g, '_')}`
}

export function candidateToProfile(
  c: CcSwitchCandidate,
  existingId?: string
): ModelProviderProfile {
  return {
    id: existingId ?? ccCandidateProfileId(c.uid),
    label: c.name,
    protocol: c.protocol,
    baseUrl: c.baseUrl,
    // S5：候选的真实 Key 不再经过渲染进程，只记 uid，保存时由主进程按 uid 解析
    apiKey: '',
    ccUid: c.uid,
    model: c.model,
    subagentModel: '',
    supportsThinking: true,
    enablePromptCache: c.protocol === 'anthropic',
    useResponsesApi: Boolean(c.useResponsesApi),
    ...(c.authStyle ? { authStyle: c.authStyle } : {}),
    ...(c.contextWindowTokens ? { contextWindowTokens: c.contextWindowTokens } : {}),
    maxOutputTokens: 16384
  }
}

function normalizeEndpointBase(url: string): string {
  return url.trim().replace(/\/+$/, '').replace(/\/v\d+$/i, '')
}

/**
 * 只保留「本机当前正在激活且健康」或「所属中转已在软件内配置过」的候选模型，
 * 并按 (baseUrl, model) 去重，避免历史失效中转堆满界面。
 */
export function filterActiveRecognizedCandidates(
  candidates: CcSwitchCandidate[],
  profiles: ModelProviderProfile[]
): CcSwitchCandidate[] {
  const configured = profiles.filter((p) => Boolean(p.ccUid) || Boolean(p.apiKey?.trim()))
  const configuredIds = new Set(configured.map((p) => p.id))
  const seenKeys = new Set(
    configured.map((p) => `${normalizeEndpointBase(p.baseUrl)}::${p.model.trim()}`)
  )
  // S5 之后候选不再带明文 Key，改用 uid 判断“是否已导入过”
  const configuredCcUids = new Set(
    configured.map((p) => p.ccUid).filter((uid): uid is string => Boolean(uid))
  )

  const out: CcSwitchCandidate[] = []
  for (const c of candidates) {
    if (!c.hasKey || !c.baseUrl?.trim() || !c.model?.trim()) continue
    if (c.isHealthy === false) continue

    if (!c.isCurrent && !configuredCcUids.has(c.uid)) continue

    if (configuredIds.has(ccCandidateProfileId(c.uid))) continue
    const dedupKey = `${normalizeEndpointBase(c.baseUrl)}::${c.model.trim()}`
    if (seenKeys.has(dedupKey)) continue
    seenKeys.add(dedupKey)
    out.push(c)
  }
  return out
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

export const useWorkspaceStore = create<WorkspaceState>((set, get) => ({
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

  selectTask: async (taskId) => {
    if (!taskId) {
      set({ activeTaskId: null })
      return
    }
    const transcript = await window.designAgent.tasks.readTranscript(taskId)
    set((state) => {
      const prev = state.slices[taskId] ?? emptySlice()
      const restoredPending = prev.running ? null : extractPendingFromTurns(transcript)
      const hasRestoredPending = Boolean(
        restoredPending &&
          (restoredPending.pendingInterrupt ||
            restoredPending.pendingAskUser ||
            restoredPending.pendingImageEdit ||
            restoredPending.pendingPlanReview)
      )
      const openTabIds = state.openTabIds.includes(taskId)
        ? state.openTabIds
        : [...state.openTabIds, taskId]
      return {
        activeTaskId: taskId,
        activeView: 'chat',
        openTabIds,
        slices: {
          ...state.slices,
          [taskId]: {
            ...prev,
            turns: transcript,
            running: prev.running || hasRestoredPending,
            ...(restoredPending ?? {}),
            latestTodos:
              prev.running && prev.latestTodos.length > 0
                ? prev.latestTodos
                : extractLatestTodos(transcript)
          }
        }
      }
    })
  },

  createNewTask: async (options) => {
    const projectId = options?.projectId !== undefined ? options.projectId : get().activeProjectId
    const created = await window.designAgent.tasks.create({
      title: options?.title?.trim() || '新建设计对话',
      projectId,
      rootDir: options?.rootDir
    })
    const tasks = await window.designAgent.tasks.list()
    set((state) => ({
      tasks,
      activeTaskId: created.id,
      activeView: 'chat',
      openTabIds: state.openTabIds.includes(created.id)
        ? state.openTabIds
        : [...state.openTabIds, created.id],
      slices: {
        ...state.slices,
        [created.id]: emptySlice()
      }
    }))
    return created
  },

  /** 追问分支：从源任务某轮回答分叉出新任务（继承对话上下文），并切换过去 */
  branchTask: async (sourceTaskId, turnId) => {
    const created = await window.designAgent.tasks.branch(sourceTaskId, turnId)
    if (!created) return null
    const tasks = await window.designAgent.tasks.list()
    set((state) => ({
      tasks,
      activeTaskId: created.id,
      activeView: 'chat',
      openTabIds: state.openTabIds.includes(created.id)
        ? state.openTabIds
        : [...state.openTabIds, created.id],
      slices: {
        ...state.slices,
        [created.id]: emptySlice()
      }
    }))
    // 分叉出的任务带着继承的 transcript，走 selectTask 把轮次读进 slice
    await get().selectTask(created.id)
    return created
  },

  renameTask: async (taskId, title) => {
    const cleaned = title.trim()
    if (!cleaned) return
    const tasks = await window.designAgent.tasks.rename(taskId, cleaned)
    set({ tasks })
  },

  deleteTask: async (taskId) => {
    await window.designAgent.tasks.delete(taskId)
    const tasks = await window.designAgent.tasks.list()
    const currentActive = get().activeTaskId
    set((state) => {
      const nextSlices = { ...state.slices }
      delete nextSlices[taskId]
      const nextTabs = state.openTabIds.filter((id) => id !== taskId)
      return {
        tasks,
        openTabIds: nextTabs,
        slices: nextSlices,
        activeTaskId:
          currentActive === taskId ? (nextTabs[0] ?? tasks[0]?.id ?? null) : currentActive
      }
    })
    const nextActive = get().activeTaskId
    if (nextActive) {
      await get().selectTask(nextActive)
    }
  },

  createProject: async (name, folderPath) => {
    const created = await window.designAgent.projects.create({ name, folderPath })
    const projects = await window.designAgent.projects.list()
    set({ projects, activeProjectId: created.id })
    await get().createNewTask({ projectId: created.id, rootDir: created.folderPath })
    return created
  },

  renameProject: async (projectId, name) => {
    const cleaned = name.trim()
    if (!cleaned) return
    const projects = await window.designAgent.projects.rename(projectId, cleaned)
    set({ projects })
  },

  deleteProject: async (projectId) => {
    await window.designAgent.projects.delete(projectId)
    const projects = await window.designAgent.projects.list()
    set((state) => ({
      projects,
      activeProjectId: state.activeProjectId === projectId ? null : state.activeProjectId
    }))
  },

  setActiveProjectId: (projectId) => set({ activeProjectId: projectId }),

  closeTab: (taskId) => {
    set((state) => {
      const nextTabs = state.openTabIds.filter((id) => id !== taskId)
      const nextActive =
        state.activeTaskId === taskId ? (nextTabs[nextTabs.length - 1] ?? null) : state.activeTaskId
      return { openTabIds: nextTabs, activeTaskId: nextActive }
    })
  },

  setActiveView: (view) => set({ activeView: view }),
  setComposerMode: (mode) => set({ composerMode: mode }),

  refreshRecentFiles: async () => {
    const recentFiles = await window.designAgent.recentFiles.list()
    set({ recentFiles })
  },

  refreshRegulationStats: async () => {
    const regulationStats = await window.designAgent.regulations.stats()
    set({ regulationStats })
  },

  saveGeneralSettings: async (next) => {
    applyThemeMode(next.themeMode)
    const saved = await window.designAgent.settings.saveGeneral(next)
    set({ generalSettings: saved })
  },

  setThemeMode: async (mode) => {
    applyThemeMode(mode)
    const cur = get().generalSettings ?? {
      closeToTray: false,
      desktopNotifications: true,
      themeMode: 'light' as AppThemeMode,
      eyedropperShortcutEnabled: true
    }
    const saved = await window.designAgent.settings.saveGeneral({ ...cur, themeMode: mode })
    set({ generalSettings: saved })
  },

  refreshMcpConnectors: async (force = false) => {
    const mcpConnectors = await window.designAgent.mcp.listConnectors(force)
    set({ mcpConnectors })
  },

  toggleMcpConnector: async (name, enabled) => {
    const mcpConnectors = await window.designAgent.mcp.setEnabled({ name, enabled })
    set({ mcpConnectors })
  },

  attachAnnotationRef: (ref) => {
    set((state) => {
      const rest = state.draftAnnotations.filter((a) => a.path !== ref.path)
      return { draftAnnotations: [...rest, ref] }
    })
  },

  removeAnnotationRef: (path) => {
    set((state) => ({
      draftAnnotations: state.draftAnnotations.filter((a) => a.path !== path)
    }))
  },

  clearDraftAnnotations: () => set({ draftAnnotations: [] }),

  attachConversationRef: (ref) => {
    set((state) => {
      if (state.draftConversationRefs.some((c) => c.path === ref.path)) return state
      return { draftConversationRefs: [...state.draftConversationRefs, ref] }
    })
  },

  removeConversationRef: (path) => {
    set((state) => ({
      draftConversationRefs: state.draftConversationRefs.filter((c) => c.path !== path)
    }))
  },

  clearDraftConversationRefs: () => set({ draftConversationRefs: [] }),

  setPptSelection: (sel) => set({ pptSelection: sel }),

  resolvePptProposal: async (pptPath, accept) => {
    const key = pptPath.replace(/\\/g, '/').toLowerCase()
    const prop = get().pendingPptProposals[key]
    if (!prop) return
    if (accept) {
      const res = await window.designAgent.pptWorkbench.applyProposal(prop)
      if (!res.ok) {
        console.error('Failed to apply PPT proposal:', res.error)
        return
      }
    }
    set((state) => {
      const next = { ...state.pendingPptProposals }
      delete next[key]
      return { pendingPptProposals: next }
    })
  },

  sendMessage: async ({ text, attachments, annotations, conversationRefs, sceneParam }) => {
    let taskId = get().activeTaskId
    if (!taskId) {
      const created = await get().createNewTask()
      taskId = created.id
    }

    const activeTask = get().tasks.find((t) => t.id === taskId)
    const enabledMcp = get()
      .mcpConnectors.filter((c) => c.enabled)
      .map((c) => ({ name: c.name, label: c.label }))

    const res = await window.designAgent.agent.send({
      threadId: taskId,
      text,
      rootDir: activeTask?.rootDir,
      projectId: activeTask?.projectId ?? get().activeProjectId,
      attachments,
      annotations,
      conversationRefs,
      pptSelection: get().pptSelection ?? undefined,
      mcp: enabledMcp.length > 0 ? enabledMcp : undefined,
      sceneParam,
      thinking: get().thinkingEnabled,
      profileId: get().modelSettings?.activeProfileId,
      profile: get().aiSchemeMode ? 'ai-scheme-v1' : 'default'
    })

    if (!res.ok) {
      if (res.error?.includes('API Key')) {
        set({ settingsModalOpen: true })
      }
      return { ok: false, error: res.error }
    }

    const requestId = res.requestId!
    const now = Date.now()

    set((state) => {
      const slice = state.slices[taskId!] ?? emptySlice()
      const inheritedTodos = inheritInterruptedTodos(slice.turns)
      const nextTurns: PersistedTurnItem[] = [
        ...slice.turns,
        {
          id: `user_${requestId}`,
          role: 'user',
          text,
          attachments,
          annotations,
          conversationRefs,
          mcp: enabledMcp.length > 0 ? enabledMcp : undefined,
          sceneParam,
          createdAt: now
        },
        {
          id: `asst_${requestId}`,
          role: 'assistant',
          requestId,
          reasoning: '',
          content: '',
          toolCalls: [],
          todos: inheritedTodos,
          deliverables: [],
          status: 'streaming',
          createdAt: now + 1
        }
      ]
      return {
        slices: {
          ...state.slices,
          [taskId!]: {
            ...slice,
            turns: nextTurns,
            running: true,
            pendingInterrupt: null,
            pendingAskUser: null,
            pendingImageEdit: null,
            pendingPlanReview: null,
            latestTodos: inheritedTodos
          }
        }
      }
    })

    return { ok: true }
  },

  resolveInterrupt: async (threadId, decision) => {
    // 「全部允许」只对当前这一轮生效（运行时按轮处理），不改写全局权限设置，
    // 否则徽章会显示「完全访问」而下一轮仍然逐条拦截
    set((state) => {
      const slice = state.slices[threadId]
      if (!slice) return state
      return {
        slices: {
          ...state.slices,
          [threadId]: { ...slice, running: true, pendingInterrupt: null }
        }
      }
    })
    await window.designAgent.agent.resume({ threadId, decision })
  },

  submitUserAnswer: async (threadId, answers) => {
    set((state) => {
      const slice = state.slices[threadId]
      if (!slice) return state
      return {
        slices: {
          ...state.slices,
          [threadId]: { ...slice, running: true, pendingAskUser: null }
        }
      }
    })
    await window.designAgent.agent.userAnswer({ threadId, answers })
  },

  submitImageEditAnswer: async (threadId, id, answer) => {
    set((state) => {
      const slice = state.slices[threadId]
      if (!slice) return state
      return {
        slices: {
          ...state.slices,
          [threadId]: { ...slice, running: true, pendingImageEdit: null }
        }
      }
    })
    await window.designAgent.agent.imageEditAnswer({ threadId, id, answer })
  },

  submitPlanReviewAnswer: async (threadId, id, answer) => {
    set((state) => {
      const slice = state.slices[threadId]
      if (!slice) return state
      return {
        slices: {
          ...state.slices,
          [threadId]: { ...slice, running: true, pendingPlanReview: null }
        }
      }
    })
    await window.designAgent.agent.planReviewAnswer({ threadId, id, answer })
  },

  stopTask: async (threadId) => {
    await window.designAgent.agent.stop(threadId)
  },

  setPermissionMode: async (mode) => {
    const saved = await window.designAgent.agent.setPermissionMode(mode)
    set({ permissionMode: saved })
  },

  setThinkingEnabled: (on) => set({ thinkingEnabled: on }),
  setAiSchemeMode: (on) => set({ aiSchemeMode: on }),
  setSettingsModalOpen: (open) => set({ settingsModalOpen: open }),

  saveModelSettings: async (next) => {
    const saved = await window.designAgent.models.saveSettings(next)
    set({ modelSettings: saved })
  },

  setActiveProfileId: async (profileId) => {
    const cur = get().modelSettings
    if (!cur) return
    const next: ModelSettingsState = { ...cur, activeProfileId: profileId }
    const saved = await window.designAgent.models.saveSettings(next)
    set({ modelSettings: saved })
  },

  refreshCcSwitchCandidates: async () => {
    if (get().ccSwitchLoading) return
    set({ ccSwitchLoading: true })
    try {
      const res = await window.designAgent.models.discoverCcSwitch()
      const valid = (res.candidates ?? []).filter(
        (c) => Boolean(c.hasKey) && Boolean(c.baseUrl?.trim()) && Boolean(c.model?.trim())
      )
      set({ ccSwitchCandidates: valid })
    } catch {
      // 本机无 CC Switch / Claude / Codex 配置时保持空列表
    } finally {
      set({ ccSwitchLoading: false })
    }
  },

  importAndActivateCandidate: async (c) => {
    const cur = get().modelSettings
    if (!cur) return
    const generatedId = ccCandidateProfileId(c.uid)
    const normalizedBase = c.baseUrl.replace(/\/+$/, '')
    const matchIdx = cur.profiles.findIndex(
      (p) =>
        p.id === generatedId ||
        (p.label === c.name &&
          p.baseUrl.replace(/\/+$/, '') === normalizedBase &&
          p.model === c.model)
    )
    const nextProfiles = [...cur.profiles]
    let targetId: string
    if (matchIdx >= 0) {
      targetId = nextProfiles[matchIdx].id
      nextProfiles[matchIdx] = {
        ...nextProfiles[matchIdx],
        ...candidateToProfile(c, targetId)
      }
    } else {
      const created = candidateToProfile(c)
      targetId = created.id
      nextProfiles.push(created)
    }
    const saved = await window.designAgent.models.saveSettings({
      ...cur,
      activeProfileId: targetId,
      profiles: nextProfiles
    })
    set({ modelSettings: saved })
  },

  setWorkbenchOpen: (open) => set({ workbenchOpen: open }),
  setWorkbenchTab: (tab) => set({ workbenchTab: tab }),
  refreshSkills: async () => {
    const skills = await window.designAgent.skills.list()
    set({ skills })
  },
  openFilePreview: (path, title, options) => {
    set({
      workbenchOpen: true,
      workbenchTab: 'preview',
      previewTarget: {
        path,
        title,
        ...(options?.compareBeforePath ? { compareBeforePath: options.compareBeforePath } : {}),
        ...(options?.compareMode ? { compareMode: options.compareMode } : {})
      }
    })
  },

  handleRuntimeEvent: (event) => {
    if (!('threadId' in event)) return
    const { threadId } = event

    if (event.type === 'newchat') {
      void window.designAgent.tasks.list().then((tasks) => set({ tasks }))
      return
    }

    if (event.type === 'ppt_proposal') {
      const key = event.proposal.pptPath.replace(/\\/g, '/').toLowerCase()
      const name = event.proposal.pptPath.split(/[\\/]/).pop() || '演示文稿.pptx'
      set((state) => ({
        pendingPptProposals: { ...state.pendingPptProposals, [key]: event.proposal },
        workbenchOpen: true,
        workbenchTab: 'preview',
        previewTarget: { path: event.proposal.pptPath, title: name }
      }))
      return
    }

    set((state) => {
      const slice = state.slices[threadId] ?? emptySlice()
      const turns = [...slice.turns]
      const findLastAssistantIdx = (): number => {
        for (let i = turns.length - 1; i >= 0; i--) {
          const item = turns[i]
          if (
            item.role === 'assistant' &&
            ('requestId' in event ? item.requestId === event.requestId : true)
          ) {
            return i
          }
        }
        return -1
      }

      const idx = findLastAssistantIdx()
      const asst =
        idx >= 0 ? { ...(turns[idx] as Extract<PersistedTurnItem, { role: 'assistant' }>) } : null
      if (asst && idx >= 0) {
        asst.toolCalls = [...asst.toolCalls]
        turns[idx] = asst
      }

      let nextRunning = slice.running
      let nextInterrupt = slice.pendingInterrupt
      let nextAskUser = slice.pendingAskUser
      let nextImageEdit = slice.pendingImageEdit
      let nextPlanReview = slice.pendingPlanReview
      let nextTodos = slice.latestTodos

      switch (event.type) {
        case 'token':
          if (asst) asst.content += event.delta
          break
        case 'reasoning':
          if (asst) asst.reasoning += event.delta
          break
        case 'tool':
          if (asst) {
            const id = event.id ?? `tc_${asst.toolCalls.length}`
            if (!asst.toolCalls.some((t) => t.id === id)) {
              asst.toolCalls.push({
                id,
                name: event.name,
                message: event.message,
                delta: event.delta,
                args: event.args,
                status: 'running',
                subagentEvents: []
              })
            }
          }
          break
        case 'tool-result':
          if (asst) {
            const tcIdx = event.id
              ? asst.toolCalls.findIndex((t) => t.id === event.id)
              : asst.toolCalls.findIndex((t) => t.name === event.name && t.status === 'running')
            if (tcIdx >= 0) {
              asst.toolCalls[tcIdx] = {
                ...asst.toolCalls[tcIdx],
                status: event.ok ? 'success' : 'error',
                toolData: event.toolData,
                ...(event.delta ? { delta: event.delta } : {})
              }
            }
            if (
              event.toolData &&
              typeof event.toolData === 'object' &&
              (event.toolData as { kind?: string }).kind === 'write_todos'
            ) {
              const td = event.toolData as WriteTodosToolData
              asst.todos = td.todos
              nextTodos = td.todos
            }
          }
          break
        case 'subagent':
          if (asst) {
            const pIdx = asst.toolCalls.findIndex((t) => t.id === event.parentToolCallId)
            if (pIdx >= 0) {
              const prevSub = asst.toolCalls[pIdx].subagentEvents ?? []
              asst.toolCalls[pIdx] = {
                ...asst.toolCalls[pIdx],
                subagentEvents: [...prevSub, event.event]
              }
            }
          }
          break
        case 'interrupt':
          nextInterrupt = {
            requestId: event.requestId,
            actions: event.actions,
            authorization: event.authorization,
            message: event.message,
            delta: event.delta
          }
          break
        case 'ask_user':
          nextAskUser = {
            requestId: event.requestId,
            id: event.id,
            questions: event.questions,
            interaction: event.interaction
          }
          break
        case 'ask_image_edit':
          nextImageEdit = {
            requestId: event.requestId,
            id: event.id,
            hint: event.hint,
            imagePath: event.imagePath
          }
          break
        case 'ask_plan_review':
          nextPlanReview = {
            requestId: event.requestId,
            id: event.id,
            hint: event.hint,
            planPath: event.planPath,
            prepPath: event.prepPath
          }
          break
        case 'suggestions':
          if (asst) {
            asst.suggestions = event.items
          }
          break
        case 'usage':
          if (asst) {
            asst.usage = event.usage
          }
          break
        case 'done':
          if (asst) {
            asst.status = 'completed'
            asst.deliverables = event.deliverables
            asst.finishedAt = Date.now()
            if (event.usage) asst.usage = event.usage
            if (asst.todos.length > 0) {
              asst.todos = settleCompletedTodos(asst.todos)
              nextTodos = asst.todos
            } else if (nextTodos.length > 0) {
              nextTodos = settleCompletedTodos(nextTodos)
            }
          }
          void window.designAgent.recentFiles.list().then((rf) => set({ recentFiles: rf }))
          nextRunning = false
          nextInterrupt = null
          nextAskUser = null
          nextImageEdit = null
          nextPlanReview = null
          break
        case 'aborted':
          if (asst) {
            asst.status = 'aborted'
            asst.deliverables = event.deliverables
            asst.finishedAt = Date.now()
            if (event.usage) asst.usage = event.usage
          }
          nextRunning = false
          nextInterrupt = null
          nextAskUser = null
          nextImageEdit = null
          nextPlanReview = null
          break
        case 'error':
          if (asst) {
            asst.status = 'error'
            asst.errorMessage = event.userMessage || event.message
            asst.finishedAt = Date.now()
            if (event.deliverables) asst.deliverables = event.deliverables
            if (event.usage) asst.usage = event.usage
          }
          nextRunning = false
          nextInterrupt = null
          nextAskUser = null
          nextImageEdit = null
          nextPlanReview = null
          break
      }

      // 终态事件：就地更新任务快照缓存（主进程同时落盘 snapshot.json，此处保持 renderer 一致）
      const isTerminal = event.type === 'done' || event.type === 'aborted' || event.type === 'error'
      const nextSnapshots = isTerminal
        ? { ...state.taskSnapshots }
        : state.taskSnapshots
      if (isTerminal && asst) {
        const task = state.tasks.find((t) => t.id === threadId)
        nextSnapshots[threadId] = {
          version: 1,
          threadId,
          taskTitle: task?.title ?? '',
          projectId: task?.projectId ?? null,
          status: event.type === 'done' ? 'completed' : event.type,
          finishedAt: asst.finishedAt ?? Date.now(),
          turnCount: turns.filter((t) => t.role === 'assistant').length,
          lastTurn: {
            id: asst.id,
            requestId: asst.requestId,
            contentPreview: asst.content.slice(0, 2000),
            todos: asst.todos,
            deliverables: asst.deliverables ?? [],
            suggestions: asst.suggestions ?? [],
            ...(asst.usage ? { usage: asst.usage } : {})
          }
        }
      }

      return {
        ...(isTerminal ? { taskSnapshots: nextSnapshots } : {}),
        slices: {
          ...state.slices,
          [threadId]: {
            turns,
            running: nextRunning,
            pendingInterrupt: nextInterrupt,
            pendingAskUser: nextAskUser,
            pendingImageEdit: nextImageEdit,
            pendingPlanReview: nextPlanReview,
            latestTodos: nextTodos
          }
        }
      }
    })
  }
}))
