import { create } from 'zustand'
import type {
  CcSwitchCandidate,
  ModelSettingsState,
  TaskSummary
} from '@shared/ipc'
import { applyThemeMode } from '../lib/theme'
import { parseTaskWindowId } from '@shared/taskWindow'
import type {
  AgentDecision,
  ConversationRef,
  ModelAnnotationRef,
  ModelProviderProfile,
  PermissionMode,
  PptProposal,
  PptWorkbenchSelection,
  RuntimeOutbound,
  WriteTodosToolData
} from '@shared/protocol'
import { ccCandidateProfileId, candidateToProfile, filterActiveRecognizedCandidates } from './ccSwitchHelpers'
export { ccCandidateProfileId, candidateToProfile, filterActiveRecognizedCandidates }
import type { ComposerMode, ThreadSlice, WorkspaceState } from './workspaceState'
export type { ComposerMode, ThreadSlice, WorkspaceState }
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
  composerText: '',
  pendingImageChannelId: null,
  pendingCanvasAsset: null,
  recentFiles: [],
  regulationStats: null,
  generalSettings: null,
  slices: {},
  liveThreadIds: [],
  permissionMode: 'default',
  thinkingEnabled: false,
  aiSchemeMode: true,
  modelSettings: null,
  ccSwitchCandidates: [],
  ccSwitchLoading: false,
  settingsModalOpen: false,
  // 右侧工作台默认收起：读用户上次的手动开关（setWorkbenchOpen 持久化），无记录则收起
  workbenchOpen: (() => {
    try {
      return window.localStorage.getItem('design-agent:workbench-open') === '1'
    } catch {
      return false
    }
  })(),
  workbenchTab: 'files',
  previewTarget: null,

  // init 横跨全部切片（读各类配置 + 订阅事件总线），保留在组合层
  init: async () => {
    if (get().initialized) return
    if (initInFlight) return initInFlight

    initInFlight = (async () => {
      const [tasks, projects, modelSettings, permissionMode, skills, mcpConnectors, recentFiles, generalSettings, regulationStats, taskSnapshots, liveThreadIds] =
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
          window.designAgent.tasks.snapshots(),
          // 旧版 preload 没有该接口（开发态渲染层先于主进程热更）：缺省按无运行任务处理
          typeof window.designAgent.agent.liveThreads === 'function'
            ? window.designAgent.agent.liveThreads()
            : Promise.resolve([])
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
        regulationStats,
        liveThreadIds
      })

      void get().refreshCcSwitchCandidates()

      // 任务独立窗口（?taskWindow=<id>）：优先选中它指定的任务，避免先闪一下别的任务
      const taskWindowId = typeof window !== 'undefined' ? parseTaskWindowId(window.location.search) : null
      const initialTaskId =
        taskWindowId && tasks.some((t) => t.id === taskWindowId) ? taskWindowId : tasks[0]?.id
      if (initialTaskId) {
        await get().selectTask(initialTaskId)
      }
    })().finally(() => {
      initInFlight = null
    })

    return initInFlight
  },
  }) as WorkspaceState
}

export const useWorkspaceStore = create<WorkspaceState>()(composeStore)
