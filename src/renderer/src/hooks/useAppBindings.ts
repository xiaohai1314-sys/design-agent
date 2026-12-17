import { useMemo } from 'react'
import { useShallow } from 'zustand/react/shallow'
import type { Deliverable, TodoItem } from '@shared/protocol'
import { useWorkspaceStore } from '../store/useWorkspaceStore'

const EMPTY_TODOS: TodoItem[] = []
const EMPTY_DELIVERABLES: Deliverable[] = []
const EMPTY_DELIVERABLE_GROUPS: Deliverable[][] = []

/**
 * App 的 store 绑定：用 useShallow 只订阅低频字段。
 * slices / turns 这类每个 token 都变的字段不在这里订阅——
 * 活动轮的 turns 由 ChatView 自己订阅，运行态/待办等低频派生值单独选。
 */
export function useAppBindings() {
  const bindings = useWorkspaceStore(
    useShallow((s) => ({
      initialized: s.initialized,
      init: s.init,
      tasks: s.tasks,
      projects: s.projects,
      skills: s.skills,
      mcpConnectors: s.mcpConnectors,
      draftAnnotations: s.draftAnnotations,
      draftConversationRefs: s.draftConversationRefs,
      pptSelection: s.pptSelection,
      pendingPptProposals: s.pendingPptProposals,
      activeProjectId: s.activeProjectId,
      activeTaskId: s.activeTaskId,
      openTabIds: s.openTabIds,
      activeView: s.activeView,
      composerMode: s.composerMode,
      recentFiles: s.recentFiles,
      regulationStats: s.regulationStats,
      generalSettings: s.generalSettings,
      permissionMode: s.permissionMode,
      thinkingEnabled: s.thinkingEnabled,
      aiSchemeMode: s.aiSchemeMode,
      modelSettings: s.modelSettings,
      ccSwitchCandidates: s.ccSwitchCandidates,
      ccSwitchLoading: s.ccSwitchLoading,
      settingsModalOpen: s.settingsModalOpen,
      workbenchOpen: s.workbenchOpen,
      workbenchTab: s.workbenchTab,
      previewTarget: s.previewTarget,
      selectTask: s.selectTask,
      createNewTask: s.createNewTask,
      renameTask: s.renameTask,
      deleteTask: s.deleteTask,
      createProject: s.createProject,
      renameProject: s.renameProject,
      deleteProject: s.deleteProject,
      branchTask: s.branchTask,
      taskSnapshots: s.taskSnapshots,
      setActiveProjectId: s.setActiveProjectId,
      closeTab: s.closeTab,
      setActiveView: s.setActiveView,
      setComposerMode: s.setComposerMode,
      refreshRecentFiles: s.refreshRecentFiles,
      refreshRegulationStats: s.refreshRegulationStats,
      saveGeneralSettings: s.saveGeneralSettings,
      setThemeMode: s.setThemeMode,
      refreshMcpConnectors: s.refreshMcpConnectors,
      toggleMcpConnector: s.toggleMcpConnector,
      attachAnnotationRef: s.attachAnnotationRef,
      removeAnnotationRef: s.removeAnnotationRef,
      clearDraftAnnotations: s.clearDraftAnnotations,
      attachConversationRef: s.attachConversationRef,
      removeConversationRef: s.removeConversationRef,
      clearDraftConversationRefs: s.clearDraftConversationRefs,
      setPptSelection: s.setPptSelection,
      resolvePptProposal: s.resolvePptProposal,
      sendMessage: s.sendMessage,
      resolveInterrupt: s.resolveInterrupt,
      submitUserAnswer: s.submitUserAnswer,
      submitImageEditAnswer: s.submitImageEditAnswer,
      submitPlanReviewAnswer: s.submitPlanReviewAnswer,
      stopTask: s.stopTask,
      setPermissionMode: s.setPermissionMode,
      setThinkingEnabled: s.setThinkingEnabled,
      setAiSchemeMode: s.setAiSchemeMode,
      setSettingsModalOpen: s.setSettingsModalOpen,
      saveModelSettings: s.saveModelSettings,
      setActiveProfileId: s.setActiveProfileId,
      refreshCcSwitchCandidates: s.refreshCcSwitchCandidates,
      importAndActivateCandidate: s.importAndActivateCandidate,
      setWorkbenchOpen: s.setWorkbenchOpen,
      setWorkbenchTab: s.setWorkbenchTab,
      refreshSkills: s.refreshSkills,
      openFilePreview: s.openFilePreview
    }))
  )

  const activeMeta = useWorkspaceStore(
    useShallow((s) => {
      const sl = s.activeTaskId ? s.slices[s.activeTaskId] : undefined
      return {
        running: sl?.running ?? false,
        pendingInterrupt: sl?.pendingInterrupt ?? null,
        pendingAskUser: sl?.pendingAskUser ?? null,
        pendingImageEdit: sl?.pendingImageEdit ?? null,
        pendingPlanReview: sl?.pendingPlanReview ?? null,
        latestTodos: sl?.latestTodos ?? EMPTY_TODOS,
        turnCount: sl?.turns.length ?? 0
      }
    })
  )

  const runningTaskIds = useWorkspaceStore(
    useShallow((s) => Object.keys(s.slices).filter((id) => s.slices[id]?.running))
  )
  // 渲染层重载后 slices 里的 running 会丢，主进程回读的 liveThreadIds 仍准确
  const liveThreadIds = useWorkspaceStore((s) => s.liveThreadIds)

  // 每个助手轮的交付物数组引用在 token 流式更新时保持不变，因此可 shallow 比较、不随 token 重渲染
  const assistantDeliverables = useWorkspaceStore(
    useShallow((s) => {
      const sl = s.activeTaskId ? s.slices[s.activeTaskId] : undefined
      if (!sl) return EMPTY_DELIVERABLE_GROUPS
      return sl.turns
        .filter((t) => t.role === 'assistant')
        .map((t) => t.deliverables ?? EMPTY_DELIVERABLES)
    })
  )

  const deliverables = useMemo(() => {
    const all: Array<Deliverable & { turnNumber: number }> = []
    let turnNo = 0
    for (const group of assistantDeliverables) {
      turnNo += 1
      for (const d of group) all.push({ ...d, turnNumber: turnNo })
    }
    const seen = new Set<string>()
    return all
      .reverse()
      .filter((d) => {
        if (seen.has(d.path)) return false
        seen.add(d.path)
        return true
      })
  }, [assistantDeliverables])

  return {
    ...bindings,
    ...activeMeta,
    runningTaskIds: [...new Set([...runningTaskIds, ...liveThreadIds])],
    deliverables
  }
}
