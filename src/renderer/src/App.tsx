import React, { useEffect, useRef, useState } from 'react'
import type { SceneParam } from '@shared/protocol'
import type { CalibrationLayerTemplate, ProjectSummary } from '@shared/ipc'
import {
  filterActiveRecognizedCandidates,
  useWorkspaceStore,
  type ComposerMode
} from './store/useWorkspaceStore'
import { useAppBindings } from './hooks/useAppBindings'
import { ComposerCard } from './components/chat/ComposerCard'
import { ChatView } from './components/chat/ChatView'
import { HomeView } from './components/home/HomeView'
import { PageTabs } from './components/layout/PageTabs'
import { usePageTabs } from './hooks/usePageTabs'
import { useSidebarCollapsed } from './hooks/useSidebarCollapsed'
import { useDirectImageEditPath } from './hooks/useDirectImageEditPath'
import { useQuickChip } from './hooks/useQuickChip'
import { WindowTitleBar } from './components/layout/WindowTitleBar'
import { nextThemeMode } from './lib/theme'
import { UpdateBanner } from './components/UpdateBanner'
import { JobDock } from './components/JobDock'
import { WorkspaceSidebar } from './components/layout/WorkspaceSidebar'
import { ProjectMetaModal } from './components/modals/ProjectMetaModal'
import { CharterModal } from './components/modals/CharterModal'
import { RightWorkbench } from './components/RightWorkbench'
import { ModelSettingsModal, type SettingsTabId } from './components/ModelSettingsModal'
import { ImageEditModal } from './components/ImageEditModal'
import { PerspectiveCalibrationHost } from './components/modeling/PerspectiveCalibrationHost'
import { ErrorBoundary } from './components/ErrorBoundary'
import { DiagnosticsModal } from './components/DiagnosticsModal'
import { McpToastPortal } from './components/McpConnectorMenu'
import {
  ToolboxPanel,
  type SceneToolboxPreset
} from './components/SceneToolboxBar'
import { MODE_HEADLINE } from './components/WorkspaceModeHome'
import { LocalLibraryView } from './components/LocalLibraryView'
import { RegulationLibraryView } from './components/RegulationLibraryView'
import { ProjectListView } from './components/ProjectListView'
import { useQueuedSend } from './hooks/useQueuedSend'
import { pushRegulationHistory } from './regulationHistory'
import { useAttachmentHandlers } from './hooks/useAttachmentHandlers'
import { useFeatureActions } from './hooks/useFeatureActions'
// 重型面板按需加载：首屏只保留聊天壳，画布/校准台/平面审核进入时再拉取对应 chunk
const PlanReviewModal = React.lazy(() => import('./components/PlanReviewModal').then((m) => ({ default: m.PlanReviewModal })))
const CalibrationWorkbench = React.lazy(() => import('./components/CalibrationWorkbench').then((m) => ({ default: m.CalibrationWorkbench })))
const CanvasBoard = React.lazy(() => import('./components/canvas/CanvasBoard').then((m) => ({ default: m.CanvasBoard })))
export const App: React.FC = () => {
  const {
    initialized,
    init,
    tasks,
    projects,
    skills,
    mcpConnectors,
    draftAnnotations,
    draftConversationRefs,
    pptSelection,
    pendingPptProposals,
    activeProjectId,
    activeTaskId,
    openTabIds,
    activeView,
    composerMode,
    recentFiles,
    regulationStats,
    generalSettings,
    permissionMode,
    thinkingEnabled,
    aiSchemeMode,
    modelSettings,
    ccSwitchCandidates,
    ccSwitchLoading,
    settingsModalOpen,
    workbenchOpen,
    workbenchTab,
    previewTarget,
    selectTask,
    createNewTask,
    renameTask,
    deleteTask,
    createProject,
    renameProject,
    deleteProject,
    branchTask,
    taskSnapshots,
    setActiveProjectId,
    closeTab,
    setActiveView,
    setComposerMode,
    refreshRecentFiles,
    refreshRegulationStats,
    saveGeneralSettings,
    setThemeMode,
    refreshMcpConnectors,
    toggleMcpConnector,
    attachAnnotationRef,
    removeAnnotationRef,
    clearDraftAnnotations,
    attachConversationRef,
    removeConversationRef,
    clearDraftConversationRefs,
    setPptSelection,
    resolvePptProposal,
    sendMessage,
    resolveInterrupt,
    submitUserAnswer,
    submitImageEditAnswer,
    submitPlanReviewAnswer,
    stopTask,
    setPermissionMode,
    setThinkingEnabled,
    setAiSchemeMode,
    setSettingsModalOpen,
    saveModelSettings,
    setActiveProfileId,
    refreshCcSwitchCandidates,
    importAndActivateCandidate,
    setWorkbenchOpen,
    setWorkbenchTab,
    refreshSkills,
    openFilePreview,
    running,
    pendingInterrupt,
    pendingAskUser,
    pendingImageEdit,
    pendingPlanReview,
    latestTodos,
    turnCount,
    runningTaskIds,
    deliverables
  } = useAppBindings()

  // 草稿放 store：按键只重渲染 ComposerCard，不牵动 App 与整段聊天记录
  const setInputText = useWorkspaceStore((s) => s.setComposerText)
  const composerTextareaRef = useRef<HTMLTextAreaElement | null>(null)
  const [settingsInitialTab, setSettingsInitialTab] = useState<SettingsTabId>('llm')
  const openSettingsAt = (tab: SettingsTabId = 'llm'): void => {
    setSettingsInitialTab(tab)
    setSettingsModalOpen(true)
  }
  const [todoOpen, setTodoOpen] = useState(false)
  const [plusMenuOpen, setPlusMenuOpen] = useState(false)
  const [plusSubmenu, setPlusSubmenu] = useState<'none' | 'recent' | 'conv' | 'mcp'>('none')
  const [permMenuOpen, setPermMenuOpen] = useState(false)
  const [modelMenuOpen, setModelMenuOpen] = useState(false)
  const [regScope, setRegScope] = useState<'comprehensive' | 'retrieve' | 'qa'>('comprehensive')
  const [projectMetaTarget, setProjectMetaTarget] = useState<ProjectSummary | null>(null)
  const [dragOver, setDragOver] = useState(false)
  const [charterOpen, setCharterOpen] = useState(false)
  const [charterDraft, setCharterDraft] = useState('')
  const [isMaximized, setIsMaximized] = useState(false)
  // 编辑已发送提问：ChatView 只负责把文本回填，聚焦交给持有 textarea 的这里
  useEffect(() => {
    const onFocusComposer = (): void => {
      requestAnimationFrame(() => {
        const el = composerTextareaRef.current
        if (!el) return
        el.focus()
        const end = el.value.length
        el.setSelectionRange(end, end)
      })
    }
    window.addEventListener('design-agent:focus-composer', onFocusComposer)
    return () => window.removeEventListener('design-agent:focus-composer', onFocusComposer)
  }, [])
  const [activeScenePreset, setActiveScenePreset] = useState<SceneToolboxPreset | null>(null)
  const [sceneParamValues, setSceneParamValues] = useState<Record<string, string>>({})
  const [initialToolboxCode, setInitialToolboxCode] = useState<string | null>(null)
  const { openPages, openPage, closePage } = usePageTabs(activeView, setActiveView)
  const [sendError, setSendError] = useState<string | null>(null)
  const [diagnosticsOpen, setDiagnosticsOpen] = useState(false)
  const [sidebarCollapsed, toggleSidebarCollapsed, expandSidebar] = useSidebarCollapsed()
  const [layerTemplates, setLayerTemplates] = useState<CalibrationLayerTemplate[]>([])
  const taskSearchInputRef = useRef<HTMLInputElement | null>(null)

  useEffect(() => {
    void init()
    void window.designAgent.window.isMaximized().then(setIsMaximized)
    void window.designAgent.calibration.listTemplates().then(setLayerTemplates).catch(() => {})
    const offMax = window.designAgent.window.onMaximizeChanged(setIsMaximized)
    return () => offMax()
  }, [init])

  const activeTask = tasks.find((t) => t.id === activeTaskId) ?? null
  const {
    attachments,
    setAttachments,
    appendAttachedFiles,
    handlePickFiles,
    handleDropFiles,
    handlePaste
  } = useAttachmentHandlers({ rootDir: activeTask?.rootDir, openFilePreview, setDragOver })
  const configuredProfiles = (modelSettings?.profiles ?? []).filter((p) =>
    Boolean(p.apiKey?.trim())
  )
  const activeProfile =
    configuredProfiles.find((p) => p.id === modelSettings?.activeProfileId) ??
    configuredProfiles[0]

  const hasApiKey = Boolean(activeProfile)
  const recognizedCandidates = filterActiveRecognizedCandidates(
    ccSwitchCandidates,
    configuredProfiles
  )

  const { handleSubmitFeature, handleFillFeature } = useFeatureActions({
    hasApiKey,
    openSettingsAt,
    setSendError,
    createNewTask,
    setActiveView,
    setComposerMode,
    setInputText,
    setAttachments,
    setActiveScenePreset,
    setSceneParamValues,
    sendMessage,
    activeTaskId,
    turnCount,
    composerMode
  })

  // 交付图卡「局部修改」直开标注弹窗（与智能体发起的 ask_image_edit 互斥）
  const [directImageEdit, setDirectImageEdit] = useDirectImageEditPath()

  const handleOpenFeatureCode = (code: string): void => {
    setInitialToolboxCode(code)
    openPage('toolbox')
  }

  // 快速工具芯片：把高频场景的参数预设直接激活到输入框（不开工具箱表单）
  const handleQuickChip = useQuickChip({ setActiveScenePreset, setSceneParamValues, setInputText })

  // 追问分支：从某轮回答分叉出继承上下文的新任务（源任务不变），并切换过去
  const handleBranchTurn = async (turnId: string): Promise<void> => {
    if (!activeTaskId) return
    const created = await branchTask(activeTaskId, turnId)
    if (!created) {
      setSendError('分叉失败：没有找到对应的回答轮次')
      return
    }
  }

  const handleOpenProjectMeta = async (proj: ProjectSummary): Promise<void> => {
    setProjectMetaTarget(proj)
  }

  const handleCreateProject = async (): Promise<void> => {
    const folder = await window.designAgent.agent.pickFolder('project')
    if (!folder) return
    const folderName = folder.split(/[\\/]/).filter(Boolean).pop() || '新建设计项目'
    await createProject(folderName, folder)
  }

  // 项目列表页「资料导入」：在系统文件管理器中打开项目文件夹
  const handleImportProjectAssets = async (project: ProjectSummary): Promise<void> => {
    await window.designAgent.shell.openPath(project.folderPath)
  }

  const handleOpenCharter = async (): Promise<void> => {
    if (!activeTask?.rootDir) return
    const text = await window.designAgent.projects.readCharter(activeTask.rootDir)
    setCharterDraft(text)
    setCharterOpen(true)
  }

  const buildSendPayload = (
    overrideText?: string
  ): (Parameters<typeof sendMessage>[0] & { restore: () => void }) | null => {
    const content = (overrideText ?? useWorkspaceStore.getState().composerText).trim()
    const filesToSend = [...attachments]
    const annotationsToSend = [...draftAnnotations]
    const convRefsToSend = [...draftConversationRefs]
    if (
      !content &&
      filesToSend.length === 0 &&
      annotationsToSend.length === 0 &&
      convRefsToSend.length === 0 &&
      !pptSelection
    )
      return null
    const sceneParam: SceneParam | undefined = activeScenePreset
      ? {
          ...(activeScenePreset.sceneParam ?? {}),
          toolTitle: activeScenePreset.sceneParam?.toolTitle ?? activeScenePreset.title,
          paramValues: sceneParamValues
        }
      : composerMode === 'regulation'
        ? {
            toolTitle:
              regScope === 'retrieve'
                ? '规范检索'
                : regScope === 'qa'
                  ? 'AI规范问答'
                  : '建筑规范检索与合规核查'
          }
        : undefined
    return {
      text:
        content ||
        (annotationsToSend.length > 0
          ? '请按照我附带的图纸/模型批注进行修改与分析。'
          : '请分析我附带的资料与历史上下文。'),
      attachments: filesToSend.length > 0 ? filesToSend : undefined,
      annotations: annotationsToSend.length > 0 ? annotationsToSend : undefined,
      conversationRefs: convRefsToSend.length > 0 ? convRefsToSend : undefined,
      sceneParam,
      regulationScope: composerMode === 'regulation' ? regScope : undefined,
      restore: () => {
        if (overrideText) return
        setInputText(content)
        setAttachments(filesToSend)
        annotationsToSend.forEach(attachAnnotationRef)
        convRefsToSend.forEach(attachConversationRef)
        setActiveScenePreset(activeScenePreset); setSceneParamValues(sceneParamValues)
      }
    }
  }

  const queued = useQueuedSend<Parameters<typeof sendMessage>[0] & { restore: () => void }>({
    activeTaskId,
    running,
    sendMessage,
    setSendError
  })
  const { dispatchSend, queuedCount, queuedFor, clearQueued, bumpQueueVersion } = queued
  const queuedSendRef = queued.queuedSendRef
  const queuePausedRef = queued.queuePausedRef

  const handleSend = async (overrideText?: string): Promise<void> => {
    // 发送前先取草稿：下面清空输入框后 store 里已经没有了
    const textBeforeSend = overrideText ?? useWorkspaceStore.getState().composerText
    const payload = buildSendPayload(overrideText)
    const hasQueued = queuedFor(activeTaskId) > 0
    // 空输入也允许按回车：用来恢复暂停的排队消息
    if (!payload && !(hasQueued && !running)) return
    if (payload && !overrideText) {
      setInputText('')
      setAttachments([])
      clearDraftAnnotations()
      clearDraftConversationRefs()
      setActiveScenePreset(null); setSceneParamValues({})
    }
    // 查规范入口：记录问题与入口，供首页「最近查询」快速回填
    if (payload && composerMode === 'regulation' && textBeforeSend.trim()) {
      pushRegulationHistory(textBeforeSend.trim(), regScope)
    }
    // 任务进行中不能并发发送：排到队尾，本轮结束后自动发出，不再静默丢弃。
    // 本任务还有没发完的排队消息时也排到后面，保证先按先发
    if (running || hasQueued) {
      if (payload) queuedSendRef.current.push({ taskId: activeTaskId, payload })
      queuePausedRef.current.delete(activeTaskId)
      bumpQueueVersion()
      return
    }
    if (payload) await dispatchSend(payload)
  }

  const appendSideRequest = async (text: string): Promise<string> => {
    const content = text.trim()
    if (!content) throw new Error('Nothing to add')
    // 主任务运行中：直接并入主对话，不排队。运行中的回合在下一步就会看到这条用户消息；
    // 回合刚好结束则留给下一回合，绝不进发送队列。
    if (running && activeTaskId) {
      const requestId =
        typeof crypto.randomUUID === 'function'
          ? crypto.randomUUID()
          : `steer-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
      const res = await window.designAgent.agent.steer({
        threadId: activeTaskId,
        text: content,
        requestId
      })
      if (!res.ok) throw new Error(res.error || 'Failed to add to the main conversation')
      useWorkspaceStore.getState().appendSteerTurn(activeTaskId, {
        id: `user_${requestId}`,
        role: 'user',
        text: content,
        createdAt: Date.now()
      })
      return 'Added to the main conversation'
    }
    const payload: Parameters<typeof sendMessage>[0] & { restore: () => void } = {
      text: content,
      restore: () => {}
    }
    const result = await dispatchSend(payload)
    if (!result.ok) throw new Error(result.error || 'Send failed, please retry')
    return 'Sent to the main conversation'
  }

  const refableTasks = tasks.filter((t) => t.id !== activeTaskId && t.transcriptPath)
  if (!initialized) {
    return (
      <div className="h-screen w-screen flex items-center justify-center text-xs text-subtle-ink">
        正在启动空间设计智能体工作台…
      </div>
    )
  }

  const enabledConnectors = mcpConnectors.filter((c) => c.enabled)
  const replacesComposer = Boolean(pendingAskUser || pendingImageEdit || pendingPlanReview)
  const isHomeEmpty = turnCount === 0 && !replacesComposer && !pendingInterrupt
  const showTodoBar =
    !isHomeEmpty &&
    latestTodos.length > 0 &&
    !pendingInterrupt &&
    !replacesComposer &&
    !sendError
  const templateAttachment = attachments.find((a) => a.role === 'ppt_template')
  const headline = MODE_HEADLINE[composerMode]
  const activeProj = projects.find((p) => p.id === (activeTask?.projectId ?? activeProjectId))

  const composerCard = !replacesComposer ? (
    <ComposerCard
      textareaRef={composerTextareaRef}
      isHomeEmpty={isHomeEmpty}
      showTodoBar={showTodoBar}
      headline={headline}
      activeProj={activeProj}
      templateAttachment={templateAttachment}
      activeProfile={activeProfile}
      configuredProfiles={configuredProfiles}
      recognizedCandidates={recognizedCandidates}
      enabledConnectors={enabledConnectors}
      refableTasks={refableTasks}
      attachments={attachments}
      dragOver={dragOver}
      running={running}
      queuedCount={queuedCount}
      onClearQueued={() => clearQueued(activeTaskId)}
      hasApiKey={hasApiKey}
      pendingInterrupt={pendingInterrupt}
      activeScenePreset={activeScenePreset}
      sceneParamValues={sceneParamValues}
      regScope={regScope}
      plusMenuOpen={plusMenuOpen}
      plusSubmenu={plusSubmenu}
      permMenuOpen={permMenuOpen}
      modelMenuOpen={modelMenuOpen}
      setAttachments={setAttachments}
      setDragOver={setDragOver}
      setActiveScenePreset={setActiveScenePreset}
      setSceneParamValues={setSceneParamValues}
      setRegScope={setRegScope}
      setPlusMenuOpen={setPlusMenuOpen}
      setPlusSubmenu={setPlusSubmenu}
      setPermMenuOpen={setPermMenuOpen}
      setModelMenuOpen={setModelMenuOpen}
      appendAttachedFiles={appendAttachedFiles}
      handleDropFiles={handleDropFiles}
      handlePaste={handlePaste}
      handlePickFiles={handlePickFiles}
      handleSend={handleSend}
      appendSideRequest={appendSideRequest}
      onQuickChip={handleQuickChip}
      onOpenSettings={() => openSettingsAt('llm')}
    />
  ) : null

  return (
    <div className="h-screen w-screen flex flex-col overflow-hidden bg-canvas text-ink">
      <WindowTitleBar
        calibrationActive={activeView === 'calibration'}
        onToggleCalibration={() => setActiveView(activeView === 'calibration' ? 'chat' : 'calibration')}
        tabs={openTabIds.flatMap((tid) => {
          const t = tasks.find((x) => x.id === tid)
          return t
            ? [
                {
                  id: tid,
                  title: t.title,
                  running: runningTaskIds.includes(tid),
                  active: activeView === 'chat' && activeTaskId === tid
                }
              ]
            : []
        })}
        onSelectTask={(tid) => void selectTask(tid)}
        onCloseTab={closeTab}
        onCreateTask={() => {
          if (composerMode !== 'general') setComposerMode('general')
          void createNewTask()
        }}
        onFocusSearch={() => {
          if (activeView === 'calibration') setActiveView('chat')
          if (sidebarCollapsed) expandSidebar()
          requestAnimationFrame(() => taskSearchInputRef.current?.focus())
        }}
        themeMode={generalSettings?.themeMode ?? 'light'}
        onCycleTheme={() => void setThemeMode(nextThemeMode(generalSettings?.themeMode ?? 'light'))}
        onOpenSettings={() => openSettingsAt('llm')}
        isMaximized={isMaximized}
      />
      <UpdateBanner />
      <JobDock />
      <div className="flex-1 min-h-0 flex overflow-hidden">
      {/* 校准台 hidden 保活：条件渲染会在切回对话时卸载组件丢掉全部 4 步进度。
          必须用内联 style：Tailwind 的 .contents 会覆盖 [hidden] 的 UA display:none */}
      <div style={{ display: activeView !== 'calibration' ? 'none' : 'contents' }}>
        <ErrorBoundary name="校准台"><React.Suspense fallback={<div className="flex-1 flex items-center justify-center text-xs text-muted-ink">加载中…</div>}><CalibrationWorkbench
          rootDir={activeTask?.rootDir}
          onBackToChat={() => setActiveView('chat')}
          onSendToModeling={({ outputPath, summary }) => {
            setComposerMode('modeling')
            setActiveView('chat')
            setInputText(`${summary}\n\n已校准数据文件路径：${outputPath}`)
          }}
          onSendToCanvas={({ path, name }) => {
            useWorkspaceStore.getState().setPendingCanvasAsset({ path, name, kind: 'image' })
            openPage('canvas')
          }}
          onSendToStructureRender={({ imagePath, name, summary }) => {
            setComposerMode('image')
            setActiveView('chat')
            appendAttachedFiles([{ path: imagePath, name, kind: 'image' }])
            setInputText(summary)
          }}
        /></React.Suspense></ErrorBoundary>
      </div>
      <div style={{ display: activeView === 'calibration' ? 'none' : 'contents' }}>
      <>
      <WorkspaceSidebar
        activeView={activeView}
        composerMode={composerMode}
        collapsed={sidebarCollapsed}
        onToggleCollapsed={toggleSidebarCollapsed}
        onNewTask={() => {
          setComposerMode('general')
          setActiveView('chat')
          void createNewTask()
        }}
        onOpenCalibration={() => setActiveView('calibration')}
        onOpenLibrary={() => {
          void refreshRecentFiles()
          openPage('library')
        }}
        onOpenCanvas={() => openPage('canvas')}
        onOpenToolbox={() => {
          setInitialToolboxCode(null)
          openPage('toolbox')
        }}
        onOpenProjects={() => openPage('projects')}
        projects={projects}
        activeProjectId={activeProjectId}
        taskCount={tasks.length}
        onSelectProject={setActiveProjectId}
        onCreateProject={() => void handleCreateProject()}
        onOpenProjectMeta={(proj) => void handleOpenProjectMeta(proj)}
        onDeleteProject={(id) => void deleteProject(id)}
        onRenameProject={(id, name) => void renameProject(id, name)}
        tasks={tasks}
        activeTaskId={activeTaskId}
        taskSnapshots={taskSnapshots}
        isTaskRunning={(id) => runningTaskIds.includes(id)}
        searchInputRef={taskSearchInputRef}
        onSelectTask={(id) => void selectTask(id)}
        onDeleteTask={(id) => void deleteTask(id)}
        onRenameTask={(id, title) => void renameTask(id, title)}
        hasApiKey={hasApiKey}
        activeProfileLabel={activeProfile?.label}
        onOpenSettings={() => openSettingsAt('llm')}
      />
      {/* 中间对话主面板：轻页面 Tab 化（并存挂载，切换不卸载） */}
      <main className="flex-1 min-w-0 flex flex-col h-full bg-canvas relative">
        <PageTabs
          openPages={openPages}
          activeView={activeView}
          onSelect={(view) => setActiveView(view)}
          onClose={closePage}
        />
        {/* 工具箱 */}
        <div hidden={activeView !== 'toolbox'} className="flex-1 min-h-0 flex flex-col">
          <ToolboxPanel
            initialFeatureCode={initialToolboxCode}
            onClearInitialFeature={() => setInitialToolboxCode(null)}
            onBack={() => setActiveView('chat')}
            onSubmitFeature={handleSubmitFeature}
            onFillComposer={handleFillFeature}
          />
        </div>
        {/* 资料库 */}
        <div hidden={activeView !== 'library'} className="flex-1 min-h-0 flex flex-col">
          <LocalLibraryView
            active={activeView === 'library'}
            recentFiles={recentFiles}
            onPreview={(p, t) => openFilePreview(p, t)}
            onAttachToNewTask={(att) => {
              setActiveView('chat')
                if (att.kind === 'image' && !activeTaskId) setComposerMode('image')
              appendAttachedFiles([att])
            }}
          />
        </div>
        {/* 规范库 */}
        <div hidden={activeView !== 'regulation-library'} className="flex-1 min-h-0 flex flex-col">
          <RegulationLibraryView
            active={activeView === 'regulation-library'}
            onBackToChat={() => setActiveView('chat')}
            onOpenPdf={(path, page) => {
              openFilePreview(path, path.split(/[\\/]/).pop() ?? 'PDF')
              window.dispatchEvent(
                new CustomEvent('design-agent:pdf-goto-page', { detail: { path, page } })
              )
            }}
          />
        </div>
        {/* 项目空间 */}
        <div hidden={activeView !== 'projects'} className="flex-1 min-h-0 flex flex-col">
          <ProjectListView
            projects={projects}
            onBack={() => setActiveView('chat')}
            onCreateProject={() => void handleCreateProject()}
            onSelectProject={(id) => {
              setActiveProjectId(id)
              setActiveView('chat')
            }}
            onRenameProject={(id, name) => void renameProject(id, name)}
            onDeleteProject={(id) => void deleteProject(id)}
            onOpenProjectMeta={handleOpenProjectMeta}
            onImportAssets={(proj) => void handleImportProjectAssets(proj)}
            onOpenFile={(path, title) => openFilePreview(path, title)}
          />
        </div>
        {/* AI 画布 */}
        <div hidden={activeView !== 'canvas'} className="flex-1 min-h-0 flex flex-col">
          <ErrorBoundary name="AI 画布"><React.Suspense fallback={<div className="flex-1 flex items-center justify-center text-xs text-muted-ink">加载中…</div>}><CanvasBoard
            activeTaskId={activeTaskId} active={activeView === 'canvas'}
            activeTaskTitle={activeTask?.title}
            workspaceRoot={activeTask?.rootDir}
            deliverables={deliverables}
            mcpConnectors={mcpConnectors}
            running={running}
            hasPendingInteraction={Boolean(
              pendingInterrupt || pendingAskUser || pendingImageEdit || pendingPlanReview
            )}
            onBack={() => setActiveView('chat')}
            onOpenPreview={(path, title) => openFilePreview(path, title)}
            onSendToComposer={(items) => {
              appendAttachedFiles(items)
              setActiveView('chat')
            }}
            onRunAiPrompt={async (prompt, attachments, opts) => {
              if (composerMode !== 'general') setComposerMode('general')
              const res = await sendMessage({
                text: prompt,
                attachments: attachments.length > 0 ? attachments : undefined,
                imageChannelId: opts?.imageChannelId
              })
              return res
            }}
            onStopAiPrompt={() => activeTaskId && void stopTask(activeTaskId)}            onSelectTask={(id) => void selectTask(id)}
          /></React.Suspense></ErrorBoundary>
        </div>
        {activeView !== 'toolbox' && activeView !== 'library' && activeView !== 'regulation-library' && activeView !== 'projects' && activeView !== 'canvas' && (isHomeEmpty ? (
          <HomeView
            headline={headline}
            composerMode={composerMode}
            setComposerMode={setComposerMode}
            hasApiKey={hasApiKey}
            openSettingsAt={openSettingsAt}
            sendError={sendError}
            setSendError={setSendError}
            setDiagnosticsOpen={setDiagnosticsOpen}
            composerCard={composerCard}
            activeProj={activeProj}
            handleCreateProject={() => void handleCreateProject()}
            permissionMode={permissionMode}
            setPermissionMode={setPermissionMode}
            tasks={tasks}
            projects={projects}
            activeProjectId={activeProjectId}
            setActiveView={setActiveView}
            setActiveProjectId={setActiveProjectId}
            onOpenCatalogFeature={handleOpenFeatureCode}
            setInitialToolboxCode={setInitialToolboxCode}
            recentFiles={recentFiles}
            regulationStats={regulationStats}
            onQuickPrompt={(p, toolTitle, _autoSend, presetScene) => {
              setInputText(p)
              if (toolTitle) {
                setActiveScenePreset({
                  id: presetScene?.id || 'mode-quick',
                  category: '场景工具',
                  title: toolTitle,
                  desc: '',
                  prompt: p,
                  params: presetScene?.params ?? []
                })
                setSceneParamValues(presetScene?.values ?? {})
              }
              if (presetScene?.targetHost) {
                const targetConn = mcpConnectors.find((c) => c.name === presetScene.targetHost)
                if (targetConn && !targetConn.enabled) {
                  void toggleMcpConnector(targetConn.name, true)
                }
              }
            }}
            onPickTemplate={() => void handlePickFiles('ppt_template')}
            onSelectLocalTemplate={(rf) =>
              appendAttachedFiles([
                {
                  path: rf.path,
                  name: rf.name,
                  kind: 'file',
                  size: rf.size,
                  role: 'ppt_template'
                }
              ])
            }
            onOpenRegulationSettings={() => openSettingsAt('regulation')}
            onOpenRegulationLibrary={() => openPage('regulation-library')}
            onPickRegulationHistory={(question, scope) => {
              setRegScope(scope)
              setInputText(question)
            }}
            onRefreshRegulationStats={() => void refreshRegulationStats()}
          />
        ) : (
          <ChatView
            activeTask={activeTask}
            activeTaskId={activeTaskId}
            mcpConnectors={mcpConnectors}
            toggleMcpConnector={(name, enabled) => void toggleMcpConnector(name, enabled!)}
            refreshMcpConnectors={refreshMcpConnectors}
            running={running}
            pendingInterrupt={pendingInterrupt as never}
            resolveInterrupt={resolveInterrupt}
            pendingAskUser={pendingAskUser as never}
            submitUserAnswer={submitUserAnswer}
            composerCard={composerCard}
            sendError={sendError}
            setSendError={setSendError}
            setDiagnosticsOpen={setDiagnosticsOpen}
            todoOpen={todoOpen}
            setTodoOpen={setTodoOpen}
            latestTodos={latestTodos as never}
            replacesComposer={replacesComposer}
            workbenchOpen={workbenchOpen}
            setWorkbenchOpen={setWorkbenchOpen}
            openFilesManager={() => {
              setWorkbenchOpen(true)
              setWorkbenchTab('files')
            }}
            handleOpenCharter={() => void handleOpenCharter()}
            openFilePreview={openFilePreview}
            setInputText={setInputText}
            handleSend={(t) => void handleSend(t)}
            dispatchSend={dispatchSend as never}
            handleBranchTurn={(id) => void handleBranchTurn(id)}
          />
        ))}
      </main>
      {workbenchOpen && (
        <RightWorkbench
          rootDir={activeTask?.rootDir}
          projectId={activeTask?.projectId ?? activeProjectId}
          activeTaskId={activeTaskId}
          skills={skills}
          activeTab={workbenchTab}
          deliverables={deliverables}
          previewTarget={previewTarget}
          pptSelection={pptSelection}
          pendingPptProposals={pendingPptProposals}
          onTabChange={setWorkbenchTab}
          onRefreshSkills={refreshSkills}
          onSelectPreview={openFilePreview}
          onAttachAnnotations={attachAnnotationRef}
          onAttachFileToChat={(att) => appendAttachedFiles([att], false)}
          onSendTextToChat={(text) => {
            setComposerMode('modeling')
            setInputText(text)
          }}
          onChangePptSelection={setPptSelection}
          onResolvePptProposal={resolvePptProposal}
          onClose={() => setWorkbenchOpen(false)}
        />
      )}
      </>
      </div>

      {diagnosticsOpen && (
        <DiagnosticsModal
          rootDir={activeTask?.rootDir}
          onClose={() => setDiagnosticsOpen(false)}
        />
      )}

      </div>

      {projectMetaTarget && (
        <ProjectMetaModal
          target={projectMetaTarget}
          onClose={() => setProjectMetaTarget(null)}
        />
      )}

      {charterOpen && activeTask?.rootDir && (
        <CharterModal
          draft={charterDraft}
          onChange={setCharterDraft}
          onClose={() => setCharterOpen(false)}
          onSave={async () => {
            await window.designAgent.projects.saveCharter(activeTask.rootDir, charterDraft)
            setCharterOpen(false)
          }}
        />
      )}

      {pendingPlanReview && activeTaskId && (
        <ErrorBoundary name="平面审核"><React.Suspense fallback={<div className="p-6 text-center text-xs text-muted-ink">加载中…</div>}><PlanReviewModal
          // 用 planPath 作 key：重提失败会带新 id 重弹，重建组件会丢已配好的图层映射
          key={pendingPlanReview.planPath}
          hint={pendingPlanReview.hint}
          planPath={pendingPlanReview.planPath}
          prepPath={pendingPlanReview.prepPath}
          layerTemplates={layerTemplates}
          onSaveLayerTemplate={async (name, roles) => {
            const next = await window.designAgent.calibration.saveTemplate({ name, roles })
            setLayerTemplates(next)
          }}
          onConfirm={(plan) => submitPlanReviewAnswer(activeTaskId, pendingPlanReview.id, { action: 'confirm', plan })}
          onReextract={(layers) => submitPlanReviewAnswer(activeTaskId, pendingPlanReview.id, { action: 'reextract', layers })}
          onCancel={() => submitPlanReviewAnswer(activeTaskId, pendingPlanReview.id, { action: 'cancel' })}
        /></React.Suspense></ErrorBoundary>
      )}

      <PerspectiveCalibrationHost />
      {pendingImageEdit && activeTaskId && (
        <ImageEditModal
          hint={pendingImageEdit.hint}
          imagePath={pendingImageEdit.imagePath}
          rootDir={activeTask?.rootDir}
          onConfirm={(result) =>
            submitImageEditAnswer(activeTaskId, pendingImageEdit.id, {
              action: 'confirm',
              imagePath: result.imagePath,
              ...(result.maskPath ? { maskPath: result.maskPath } : {})
            })
          }
          onCancel={() =>
            submitImageEditAnswer(activeTaskId, pendingImageEdit.id, { action: 'cancel' })
          }
        />
      )}

      {directImageEdit && !pendingImageEdit && (
        <ImageEditModal
          hint="圈出或涂抹要修改的区域，确认后会作为局部修改请求发出"
          imagePath={directImageEdit}
          rootDir={activeTask?.rootDir}
          onConfirm={async (result) => {
            const original = directImageEdit
            setDirectImageEdit(null)
            if (!original) return
            // 编辑底图必须用原图（result.imagePath 是叠了半透明红笔的标注预览，
            // 不能当参考底图送去重绘，否则红笔会被烧进成图）
            const text = [
              '请对这张图做局部修改，只改标注区域，其余部分保持不变。',
              `原图：${original}`,
              `标注预览：${result.imagePath}`,
              ...(result.maskPath ? [`标注蒙版：${result.maskPath}`] : []),
              '修改要求：'
            ].join('\n')
            setActiveView('chat')
            setInputText(text)
          }}
          onCancel={async () => setDirectImageEdit(null)}
        />
      )}

      <McpToastPortal />
      <ModelSettingsModal
        open={settingsModalOpen}
        initialTab={settingsInitialTab}
        settings={modelSettings}
        generalSettings={generalSettings}
        onClose={() => setSettingsModalOpen(false)}
        onSave={saveModelSettings}
        onSaveGeneral={saveGeneralSettings}
      />
    </div>
  )
}
