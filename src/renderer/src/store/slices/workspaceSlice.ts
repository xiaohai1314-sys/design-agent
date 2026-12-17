import type { WorkspaceState } from '../workspaceState'
import type { StateSliceCreator } from '../sliceTypes'
import { applyThemeMode } from '../../lib/theme'
import { emptySlice, extractLatestTodos, extractPendingFromTurns } from '../workspaceHelpers'
import type { AppThemeMode, TaskSummary } from '@shared/ipc'

// 工作区导航切片：任务/项目 CRUD、页签、视图与工作台预览
// 请求序号保存在当前 store 内，切换或关闭后迟到的记录不能改变活动会话。
export const createWorkspaceSlice: StateSliceCreator = (set, get) => {
  let selection = 0
  let pendingSelection: string | null = null
  return {
    selectTask: async (taskId) => {
      const request = ++selection
      pendingSelection = taskId
      if (!taskId) {
        set({ activeTaskId: null })
        return
      }
      const transcript = await window.designAgent.tasks.readTranscript(taskId)
      if (request !== selection) return
      pendingSelection = null
      set((state) => {
        const prev = state.slices[taskId] ?? emptySlice()
        const restoredPending = prev.running ? null : extractPendingFromTurns(transcript)
        const hasRestoredPending = Boolean(
          restoredPending &&
            (restoredPending.pendingInterrupt ||
              restoredPending.pendingAskUser ||
              restoredPending.pendingImageEdit ||
              restoredPending.pendingPerspectiveCalibration ||
              restoredPending.pendingPlanReview)
        )
        const openTabIds = state.openTabIds.includes(taskId)
          ? state.openTabIds
          : [...state.openTabIds, taskId]
        return {
          activeTaskId: taskId,
          activeView: 'chat',
          openTabIds,
          // 切到任务时一律重置输入模式：regulation 只在首页显式进入规范对话时生效，
          // 首页（activeTaskId===null）切入历史任务、跨任务切换都不携带上一次的模式
          composerMode: 'general',
          slices: {
            ...state.slices,
            [taskId]: {
              ...prev,
              turns: transcript,
              // 主进程仍认为该会话在跑（渲染层重载后 slices.running 会丢）：一并恢复运行态
              running: prev.running || hasRestoredPending || state.liveThreadIds.includes(taskId),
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
      ++selection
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
        },
        // 新建任务入口（工具箱/画布运行）不携带上一次的专用模式；首页默认入口显式要求保留
        ...(options?.preserveComposerMode ? {} : { composerMode: 'general' as const })
      }))
      return created
    },
    /** 追问分支：从源任务某轮回答分叉出新任务（继承对话上下文），并切换过去 */
    branchTask: async (sourceTaskId, turnId) => {
      ++selection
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
      if (pendingSelection === taskId) ++selection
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
      if (currentActive === taskId && nextActive) {
        // 只有删除的是当前活跃任务时才切换；删后台无关任务不应重置当前会话的 composerMode
        await get().selectTask(nextActive)
      } else if (currentActive === taskId && !nextActive) {
        // 删掉最后一个任务：切回首页并归位输入模式
        set({ composerMode: 'general' })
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
      if (pendingSelection === taskId) ++selection
      set((state) => {
        const nextTabs = state.openTabIds.filter((id) => id !== taskId)
        const nextActive =
          state.activeTaskId === taskId ? (nextTabs[nextTabs.length - 1] ?? null) : state.activeTaskId
        return {
          openTabIds: nextTabs,
          activeTaskId: nextActive,
          // 关闭当前页签（落到另一任务或空）都归位输入模式，避免 regulation 跨任务污染
          ...(state.activeTaskId === taskId ? { composerMode: 'general' as const } : {})
        }
      })
    },

    setActiveView: (view) => set({ activeView: view }),
    setComposerMode: (mode) => set({ composerMode: mode }),
    setPendingImageChannelId: (id) => set({ pendingImageChannelId: id }),
    setPendingCanvasAsset: (asset) => set({ pendingCanvasAsset: asset }),

    // 手动开关持久化：用户关掉的右侧框，下次启动不再自动弹出（知末「打开状态由显式交互决定」）。
    // openFilePreview / ppt_proposal 等事件驱动路径直接 set，不经这里，行为不变。
    setWorkbenchOpen: (open) => {
      try {
        window.localStorage.setItem('design-agent:workbench-open', open ? '1' : '0')
      } catch {
        // storage 不可用时退化为仅会话内生效
      }
      set({ workbenchOpen: open })
    },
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
  }
}
