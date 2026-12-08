import React, { useEffect, useRef, useState } from 'react'
import type { AgentAttachment, SceneParam } from '@shared/protocol'
import type { CalibrationLayerTemplate, ProjectSummary } from '@shared/ipc'
import type { FeatureSubmission } from './features/taskForm/compose'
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
import { ErrorBoundary } from './components/ErrorBoundary'
import { DiagnosticsModal } from './components/DiagnosticsModal'
import { McpToastPortal } from './components/McpConnectorMenu'
import {
  ToolboxPanel,
  type SceneToolboxPreset
} from './components/SceneToolboxBar'
import { MODE_HEADLINE } from './components/WorkspaceModeHome'
import { LocalLibraryView } from './components/LocalLibraryView'
import { ProjectListView } from './components/ProjectListView'
import { QUICK_CHIPS } from './quickChips'
import { useQueuedSend } from './hooks/useQueuedSend'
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

  const [inputText, setInputText] = useState('')
  const [settingsInitialTab, setSettingsInitialTab] = useState<SettingsTabId>('llm')
  const openSettingsAt = (tab: SettingsTabId = 'llm'): void => {
    setSettingsInitialTab(tab)
    setSettingsModalOpen(true)
  }
  const [attachments, setAttachments] = useState<AgentAttachment[]>([])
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
  const [activeScenePreset, setActiveScenePreset] = useState<SceneToolboxPreset | null>(null)
  const [sceneParamValues, setSceneParamValues] = useState<Record<string, string>>({})
  const [initialToolboxCode, setInitialToolboxCode] = useState<string | null>(null)
  const { openPages, openPage, closePage } = usePageTabs(activeView, setActiveView)
  const [sendError, setSendError] = useState<string | null>(null)
  const [diagnosticsOpen, setDiagnosticsOpen] = useState(false)
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(() => {
    try {
      // 首次启动默认收成窄条：首页已承担模式与新建入口，侧栏保留高频图标
      const stored = window.localStorage.getItem('design-agent:sidebar-collapsed-v2')
      return stored === null ? true : stored === '1'
    } catch {
      return true
    }
  })
  const toggleSidebarCollapsed = (): void => {
    setSidebarCollapsed((prev) => {
      const next = !prev
      try {
        window.localStorage.setItem('design-agent:sidebar-collapsed-v2', next ? '1' : '0')
      } catch {
        // ignore storage errors
      }
      return next
    })
  }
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

  const handlePickFiles = async (role?: 'project_material' | 'ppt_template'): Promise<void> => {
    const picked = await window.designAgent.agent.pickFiles()
    if (picked.length > 0) {
      const withRole = role ? picked.map((p) => ({ ...p, role })) : picked
      setAttachments((prev) => {
        const existing = new Set(prev.map((p) => p.path))
        return [...prev, ...withRole.filter((p) => !existing.has(p.path))]
      })
      const firstPreviewable = withRole.find((p) =>
        /\.(dwg|dxf|skp|3dm|glb|gltf|obj|fbx|stl|ply|dae|3ds|blend|max|pdf|xlsx|xls|docx|pptx)$/i.test(p.name)
      )
      if (firstPreviewable) {
        openFilePreview(firstPreviewable.path, firstPreviewable.name)
      }
    }
  }

  const handleSubmitFeature = async (sub: FeatureSubmission): Promise<void> => {
    if (!hasApiKey) {
      openSettingsAt('llm')
      return
    }
    setSendError(null)
    await createNewTask({ title: sub.title })
    setActiveView('chat')
    setActiveScenePreset(null)
    setSceneParamValues({})
    const res = await sendMessage({
      text: sub.text,
      attachments: sub.attachments.length > 0 ? sub.attachments : undefined,
      sceneParam: sub.sceneParam
    })
    if (!res.ok && res.error) {
      setSendError(res.error)
      setInputText(sub.text)
      setAttachments(sub.attachments)
    }
  }

  // 交付图卡「局部修改」直开标注弹窗（与智能体发起的 ask_image_edit 互斥）
  const [directImageEdit, setDirectImageEdit] = useState<string | null>(null)
  useEffect(() => {
    const onOpen = (e: Event): void => {
      const p = (e as CustomEvent<{ imagePath?: string }>).detail?.imagePath
      if (p) setDirectImageEdit(p)
    }
    window.addEventListener('design-agent:open-image-edit', onOpen)
    return () => window.removeEventListener('design-agent:open-image-edit', onOpen)
  }, [])

  const handleFillFeature = async (sub: FeatureSubmission): Promise<void> => {
    if (!activeTaskId || turnCount > 0) {
      await createNewTask({ title: sub.title })
    } else if (composerMode !== 'general') {
      setComposerMode('general')
    }
    setActiveView('chat')
    setInputText(sub.text)
    setAttachments(sub.attachments)
    setActiveScenePreset({
      id: 'catalog-feature',
      category: '专业工作流',
      title: sub.sceneParam.toolTitle || sub.title,
      desc: '',
      prompt: sub.text,
      params: [],
      sceneParam: sub.sceneParam
    })
    setSceneParamValues({})
  }

  const handleOpenFeatureCode = (code: string): void => {
    setInitialToolboxCode(code)
    openPage('toolbox')
  }

  // 快速工具芯片：把高频场景的参数预设直接激活到输入框（不开工具箱表单）
  const handleQuickChip = (chipId: string): void => {
    const chip = QUICK_CHIPS.find((c) => c.id === chipId)
    if (!chip) return
    setActiveScenePreset({ ...chip.preset })
    setSceneParamValues(
      Object.fromEntries(chip.preset.params.map((p) => [p.name, p.defaultValue]))
    )
    setInputText((prev) => (prev.trim() ? prev : chip.preset.prompt))
  }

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

  const appendAttachedFiles = (items: AgentAttachment[], autoPreview = true): void => {
    if (items.length === 0) return
    setAttachments((prev) => {
      const existing = new Set(prev.map((p) => p.path))
      return [...prev, ...items.filter((p) => !existing.has(p.path))]
    })
    if (!autoPreview) return
    const firstPreviewable = items.find((p) =>
      /\.(dwg|dxf|skp|3dm|glb|gltf|obj|fbx|stl|ply|dae|3ds|blend|max|pdf|xlsx|xls|docx|pptx|png|jpg|jpeg|webp)$/i.test(p.name)
    )
    if (firstPreviewable) {
      openFilePreview(firstPreviewable.path, firstPreviewable.name)
    }
  }

  const handleDropFiles = async (e: React.DragEvent): Promise<void> => {
    e.preventDefault()
    setDragOver(false)
    const files = Array.from(e.dataTransfer.files)
    if (files.length === 0) return
    const imgExts = /\.(png|jpg|jpeg|webp|gif|bmp|svg)$/i
    const mapped: AgentAttachment[] = []
    for (const file of files) {
      const filePath = (await window.designAgent.app?.getPathForFile(file)) || ''
      if (!filePath) continue
      mapped.push({
        path: filePath,
        name: file.name,
        kind: imgExts.test(file.name) ? 'image' : 'file',
        size: file.size
      })
    }
    appendAttachedFiles(mapped)
  }

  const handlePaste = (e: React.ClipboardEvent<HTMLTextAreaElement>): void => {
    const items = Array.from(e.clipboardData?.items ?? [])
    const imgItem = items.find((it) => it.type.startsWith('image/'))
    if (!imgItem) return
    const blob = imgItem.getAsFile()
    if (!blob) return
    e.preventDefault()
    const reader = new FileReader()
    reader.onload = async () => {
      const dataUrl = String(reader.result ?? '')
      const b64 = dataUrl.replace(/^data:image\/[a-z0-9+.-]+;base64,/i, '')
      if (!b64) return
      const att = await window.designAgent.agent.writeTempImage({
        base64: b64,
        name: `clipboard_${Date.now()}.png`,
        rootDir: activeTask?.rootDir
      })
      appendAttachedFiles([att])
    }
    reader.readAsDataURL(blob)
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
    const content = (overrideText ?? inputText).trim()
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
      inputText={inputText}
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
      setInputText={setInputText}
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
          if (sidebarCollapsed) {
            setSidebarCollapsed(false)
            try {
              window.localStorage.setItem('design-agent:sidebar-collapsed-v2', '0')
            } catch {
              // ignore storage errors
            }
          }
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
            onRunAiPrompt={async (prompt, attachments) => {
              if (composerMode !== 'general') setComposerMode('general')
              const res = await sendMessage({
                text: prompt,
                attachments: attachments.length > 0 ? attachments : undefined
              })
              return res
            }}
            onStopAiPrompt={() => activeTaskId && void stopTask(activeTaskId)}            onSelectTask={(id) => void selectTask(id)}
          /></React.Suspense></ErrorBoundary>
        </div>
        {activeView !== 'toolbox' && activeView !== 'library' && activeView !== 'projects' && activeView !== 'canvas' && (isHomeEmpty ? (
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
          key={pendingPlanReview.id}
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
            setDirectImageEdit(null)
            const text = [
              '请对这张图做局部修改，只改标注区域，其余部分保持不变。',
              `原图：${result.imagePath}`,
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
