import { contextBridge, ipcRenderer, webUtils } from 'electron'
import { IPC_CHANNELS, type DesignAgentBridgeApi } from '@shared/ipc'
import type { RuntimeOutbound } from '@shared/protocol'

const api: DesignAgentBridgeApi = {
  app: {
    getPathForFile: async (file) => {
      const filePath = webUtils.getPathForFile(file)
      return filePath
        ? ipcRenderer.invoke(IPC_CHANNELS.AgentAuthorizeDroppedFile, filePath)
        : ''
    }
  },
  window: {
    minimize: () => ipcRenderer.send(IPC_CHANNELS.WindowMinimize),
    toggleMaximize: () => ipcRenderer.send(IPC_CHANNELS.WindowMaximizeToggle),
    close: () => ipcRenderer.send(IPC_CHANNELS.WindowClose),
    isMaximized: () => ipcRenderer.invoke(IPC_CHANNELS.WindowIsMaximized),
    openTask: (taskId, title) => ipcRenderer.invoke(IPC_CHANNELS.WindowOpenTask, { taskId, title }),
    focusMain: () => ipcRenderer.invoke(IPC_CHANNELS.WindowFocusMain),
    onMaximizeChanged: (listener) => {
      const wrapped = (_e: Electron.IpcRendererEvent, maximized: boolean): void => listener(maximized)
      ipcRenderer.on(IPC_CHANNELS.WindowMaximizeChanged, wrapped)
      return () => ipcRenderer.removeListener(IPC_CHANNELS.WindowMaximizeChanged, wrapped)
    }
  },
  taskNotifications: {
    onOpenRequested: (listener) => {
      const wrapped = (_e: Electron.IpcRendererEvent, threadId: string): void => listener(threadId)
      ipcRenderer.on(IPC_CHANNELS.TaskNotificationsOpenRequested, wrapped)
      return () => ipcRenderer.removeListener(IPC_CHANNELS.TaskNotificationsOpenRequested, wrapped)
    }
  },
  settings: {
    getGeneral: () => ipcRenderer.invoke(IPC_CHANNELS.SettingsGetGeneral),
    saveGeneral: (next) => ipcRenderer.invoke(IPC_CHANNELS.SettingsSaveGeneral, next)
  },
  recentFiles: {
    list: () => ipcRenderer.invoke(IPC_CHANNELS.RecentFilesList),
    remove: (path) => ipcRenderer.invoke(IPC_CHANNELS.RecentFilesRemove, path)
  },
  agent: {
    send: (payload) => ipcRenderer.invoke(IPC_CHANNELS.AgentSend, payload),
    resume: (payload) => ipcRenderer.invoke(IPC_CHANNELS.AgentResume, payload),
    userAnswer: (payload) => ipcRenderer.invoke(IPC_CHANNELS.AgentUserAnswer, payload),
    imageEditAnswer: (payload) => ipcRenderer.invoke(IPC_CHANNELS.AgentImageEditAnswer, payload),
    perspectiveCalibrationAnswer: (payload) =>
      ipcRenderer.invoke(IPC_CHANNELS.AgentPerspectiveCalibrationAnswer, payload),
    planReviewAnswer: (payload) => ipcRenderer.invoke(IPC_CHANNELS.AgentPlanReviewAnswer, payload),
    saveAnnotatedImage: (payload) => ipcRenderer.invoke(IPC_CHANNELS.AgentSaveAnnotatedImage, payload),
    writeTempImage: (payload) => ipcRenderer.invoke(IPC_CHANNELS.AgentWriteTempImage, payload),
    stop: (threadId) => ipcRenderer.invoke(IPC_CHANNELS.AgentAbort, threadId),
    cancelAsyncTask: (payload) => ipcRenderer.invoke(IPC_CHANNELS.AgentCancelAsyncTask, payload),
    forceCompact: (threadId) => ipcRenderer.invoke(IPC_CHANNELS.AgentForceCompact, threadId),
    sideAsk: (payload) => ipcRenderer.invoke(IPC_CHANNELS.AgentSideAsk, payload),
    steer: (payload) => ipcRenderer.invoke(IPC_CHANNELS.AgentSteer, payload),
    directImage: (payload) => ipcRenderer.invoke(IPC_CHANNELS.AgentDirectImage, payload),
    onDirectImageProgress: (listener) => {
      const wrapped = (
        _e: Electron.IpcRendererEvent,
        ev: import('@shared/ipc').DirectImageProgressEvent
      ): void => listener(ev)
      ipcRenderer.on(IPC_CHANNELS.AgentDirectImageProgress, wrapped)
      return () => ipcRenderer.removeListener(IPC_CHANNELS.AgentDirectImageProgress, wrapped)
    },
    cancelDirectImage: (payload) => ipcRenderer.invoke(IPC_CHANNELS.AgentCancelDirectImage, payload),
    getPermissionMode: () => ipcRenderer.invoke(IPC_CHANNELS.AgentGetPermissionMode),
    setPermissionMode: (mode) => ipcRenderer.invoke(IPC_CHANNELS.AgentSetPermissionMode, mode),
    pickFiles: () => ipcRenderer.invoke(IPC_CHANNELS.AgentPickFiles),
    pickFolder: (purpose) => ipcRenderer.invoke(IPC_CHANNELS.AgentPickFolder, purpose),
    liveThreads: () => ipcRenderer.invoke(IPC_CHANNELS.AgentLiveThreads),
    onEvent: (listener) => {
      const wrapped = (_event: Electron.IpcRendererEvent, data: RuntimeOutbound): void => {
        listener(data)
      }
      ipcRenderer.on(IPC_CHANNELS.AgentEvent, wrapped)
      return () => {
        ipcRenderer.removeListener(IPC_CHANNELS.AgentEvent, wrapped)
      }
    }
  },
  tasks: {
    list: () => ipcRenderer.invoke(IPC_CHANNELS.TasksList),
    create: (payload) => ipcRenderer.invoke(IPC_CHANNELS.TasksCreate, payload),
    branch: (sourceTaskId, turnId) =>
      ipcRenderer.invoke(IPC_CHANNELS.TasksBranch, { sourceTaskId, turnId }),
    snapshots: () => ipcRenderer.invoke(IPC_CHANNELS.TasksSnapshots),
    rename: (threadId, title) => ipcRenderer.invoke(IPC_CHANNELS.TasksRename, { threadId, title }),
    delete: (threadId) => ipcRenderer.invoke(IPC_CHANNELS.TasksDelete, threadId),
    readTranscript: (threadId) => ipcRenderer.invoke(IPC_CHANNELS.TasksReadTranscript, threadId)
  },
  projects: {
    list: () => ipcRenderer.invoke(IPC_CHANNELS.ProjectsList),
    create: (payload) => ipcRenderer.invoke(IPC_CHANNELS.ProjectsCreate, payload),
    rename: (projectId, name) => ipcRenderer.invoke(IPC_CHANNELS.ProjectsRename, { projectId, name }),
    delete: (projectId) => ipcRenderer.invoke(IPC_CHANNELS.ProjectsDelete, projectId),
    readMemory: (projectId) => ipcRenderer.invoke(IPC_CHANNELS.ProjectsReadMemory, projectId),
    readCharter: (rootDir) => ipcRenderer.invoke(IPC_CHANNELS.ProjectsReadCharter, rootDir),
    saveCharter: (rootDir, content) =>
      ipcRenderer.invoke(IPC_CHANNELS.ProjectsSaveCharter, { rootDir, content }),
    readMeta: (projectId) => ipcRenderer.invoke(IPC_CHANNELS.ProjectsReadMeta, projectId),
    updateMeta: (projectId, meta) =>
      ipcRenderer.invoke(IPC_CHANNELS.ProjectsUpdateMeta, { projectId, meta }),
    readProfile: (projectId) => ipcRenderer.invoke(IPC_CHANNELS.ProjectsReadProfile, projectId),
    saveProfile: (projectId, profile) =>
      ipcRenderer.invoke(IPC_CHANNELS.ProjectsSaveProfile, { projectId, profile }),
    recentDeliverables: (projectId) =>
      ipcRenderer.invoke(IPC_CHANNELS.ProjectsRecentDeliverables, projectId)
  },
  models: {
    getSettings: () => ipcRenderer.invoke(IPC_CHANNELS.ModelsGetSettings),
    saveSettings: (settings) => ipcRenderer.invoke(IPC_CHANNELS.ModelsSaveSettings, settings),
    discoverCcSwitch: () => ipcRenderer.invoke(IPC_CHANNELS.ModelsDiscoverCcSwitch),
    fetchModelList: (payload) => ipcRenderer.invoke(IPC_CHANNELS.ModelsFetchModelList, payload),
    testConnection: (profile) => ipcRenderer.invoke(IPC_CHANNELS.ModelsTestConnection, profile),
    testVision: (profile) => ipcRenderer.invoke(IPC_CHANNELS.ModelsTestVision, profile),
    testImageChannel: (channel, level) =>
      ipcRenderer.invoke(IPC_CHANNELS.ModelsTestImageChannel, channel, level),
    getClipModelStatus: (modelDir) =>
      ipcRenderer.invoke(IPC_CHANNELS.ModelsGetClipModelStatus, modelDir),
    downloadClipModel: (payload) =>
      ipcRenderer.invoke(IPC_CHANNELS.ModelsDownloadClipModel, payload),
    cancelClipModelDownload: () =>
      ipcRenderer.invoke(IPC_CHANNELS.ModelsCancelClipModel),
    onClipModelDownloadProgress: (listener) => {
      const wrapped = (
        _e: Electron.IpcRendererEvent,
        p: import('@shared/protocol').ClipModelDownloadProgress
      ): void => listener(p)
      ipcRenderer.on(IPC_CHANNELS.ModelsClipModelDownloadProgress, wrapped)
      return () =>
        ipcRenderer.removeListener(IPC_CHANNELS.ModelsClipModelDownloadProgress, wrapped)
    },
    rebuildInspirationIndex: (payload) =>
      ipcRenderer.invoke(IPC_CHANNELS.ModelsRebuildInspirationIndex, payload),
    onInspirationRebuildProgress: (listener) => {
      const wrapped = (
        _e: Electron.IpcRendererEvent,
        p: import('@shared/protocol').InspirationRebuildProgress
      ): void => listener(p)
      ipcRenderer.on(IPC_CHANNELS.ModelsInspirationRebuildProgress, wrapped)
      return () =>
        ipcRenderer.removeListener(IPC_CHANNELS.ModelsInspirationRebuildProgress, wrapped)
    },
    searchInspiration: (payload) =>
      ipcRenderer.invoke(IPC_CHANNELS.ModelsSearchInspiration, payload)
  },
  webSearch: {
    test: (payload) => ipcRenderer.invoke(IPC_CHANNELS.WebSearchTest, payload)
  },
  updates: {
    getState: () => ipcRenderer.invoke(IPC_CHANNELS.UpdatesGetState),
    check: () => ipcRenderer.invoke(IPC_CHANNELS.UpdatesCheck),
    download: () => ipcRenderer.invoke(IPC_CHANNELS.UpdatesDownload),
    cancelDownload: () => ipcRenderer.invoke(IPC_CHANNELS.UpdatesCancelDownload),
    install: (options) => ipcRenderer.invoke(IPC_CHANNELS.UpdatesInstall, options),
    onChanged: (listener) => {
      const wrapped = (_e: Electron.IpcRendererEvent, state: import('@shared/protocol').UpdateState): void =>
        listener(state)
      ipcRenderer.on(IPC_CHANNELS.UpdatesChanged, wrapped)
      return () => ipcRenderer.removeListener(IPC_CHANNELS.UpdatesChanged, wrapped)
    }
  },
  jobs: {
    list: () => ipcRenderer.invoke(IPC_CHANNELS.JobsList),
    cancel: (id) => ipcRenderer.invoke(IPC_CHANNELS.JobsCancel, id),
    onChanged: (listener) => {
      const wrapped = (_e: Electron.IpcRendererEvent, jobs: import('@shared/jobs').JobRecord[]): void =>
        listener(jobs)
      ipcRenderer.on(IPC_CHANNELS.JobsChanged, wrapped)
      return () => ipcRenderer.removeListener(IPC_CHANNELS.JobsChanged, wrapped)
    }
  },
  reviews: {
    submitFeedback: (payload) => ipcRenderer.invoke(IPC_CHANNELS.ReviewsSubmitFeedback, payload),
    feedbackStats: () => ipcRenderer.invoke(IPC_CHANNELS.ReviewsFeedbackStats)
  },
  storage: {
    summary: () => ipcRenderer.invoke(IPC_CHANNELS.StorageSummary),
    clear: (id) => ipcRenderer.invoke(IPC_CHANNELS.StorageClear, id)
  },
  backup: {
    exportAll: () => ipcRenderer.invoke(IPC_CHANNELS.BackupExport),
    restore: () => ipcRenderer.invoke(IPC_CHANNELS.BackupImport)
  },
  net: {
    listOutbound: () => ipcRenderer.invoke(IPC_CHANNELS.NetListOutbound),
    clearOutbound: () => ipcRenderer.invoke(IPC_CHANNELS.NetClearOutbound)
  },
  mcp: {
    listConnectors: (force?: boolean) => ipcRenderer.invoke(IPC_CHANNELS.McpListConnectors, force),
    setEnabled: (payload) => ipcRenderer.invoke(IPC_CHANNELS.McpSetEnabled, payload),
    checkConnection: (name) => ipcRenderer.invoke(IPC_CHANNELS.McpCheckConnection, name),
    installPlugin: (name) => ipcRenderer.invoke(IPC_CHANNELS.McpInstallPlugin, name),
    checkUpdates: () => ipcRenderer.invoke(IPC_CHANNELS.McpCheckUpdates),
    getQuarantine: () => ipcRenderer.invoke(IPC_CHANNELS.McpQuarantineGet),
    resetQuarantine: (name?: string) => ipcRenderer.invoke(IPC_CHANNELS.McpQuarantineReset, name)
  },
  cadPreview: {
    prepare: (filePath) => ipcRenderer.invoke(IPC_CHANNELS.CadPreviewPrepare, filePath)
  },
  calibration: {
    pickFiles: () => ipcRenderer.invoke(IPC_CHANNELS.CalibrationPickFiles),
    inspect: (payload) => ipcRenderer.invoke(IPC_CHANNELS.CalibrationInspect, payload),
    layerPreview: (payload) => ipcRenderer.invoke(IPC_CHANNELS.CalibrationLayerPreview, payload),
    layerVectors: (payload) => ipcRenderer.invoke(IPC_CHANNELS.CalibrationLayerVectors, payload),
    listTemplates: () => ipcRenderer.invoke(IPC_CHANNELS.CalibrationListTemplates),
    saveTemplate: (template) => ipcRenderer.invoke(IPC_CHANNELS.CalibrationSaveTemplate, template),
    deleteTemplate: (id) => ipcRenderer.invoke(IPC_CHANNELS.CalibrationDeleteTemplate, id),
    build: (payload) => ipcRenderer.invoke(IPC_CHANNELS.CalibrationBuild, payload),
    applyDecisions: (payload) => ipcRenderer.invoke(IPC_CHANNELS.CalibrationApplyDecisions, payload),
    reviseFloor: (payload) => ipcRenderer.invoke(IPC_CHANNELS.CalibrationReviseFloor, payload),
    reextractFloor: (payload) => ipcRenderer.invoke(IPC_CHANNELS.CalibrationReextractFloor, payload),
    exportDxf: (payload) => ipcRenderer.invoke(IPC_CHANNELS.CalibrationExportDxf, payload),
    exportGlb: (payload) => ipcRenderer.invoke(IPC_CHANNELS.CalibrationExportGlb, payload),
    cancel: (requestId) => ipcRenderer.invoke(IPC_CHANNELS.CalibrationCancel, requestId),
    onProgress: (listener) => {
      const wrapped = (_e: Electron.IpcRendererEvent, ev: Parameters<typeof listener>[0]): void =>
        listener(ev)
      ipcRenderer.on(IPC_CHANNELS.CalibrationProgress, wrapped)
      return () => ipcRenderer.removeListener(IPC_CHANNELS.CalibrationProgress, wrapped)
    }
  },
  modelPreview: {
    prepare: (filePath) => ipcRenderer.invoke(IPC_CHANNELS.ModelPreviewPrepare, filePath)
  },
  files: {
    listWorkspace: (dirPath, rootDir) =>
      ipcRenderer.invoke(IPC_CHANNELS.FilesListWorkspace, { dirPath, rootDir }),
    listLibrary: () => ipcRenderer.invoke(IPC_CHANNELS.FilesListLibrary),
    addLibraryFolder: (folderPath) => ipcRenderer.invoke(IPC_CHANNELS.FilesAddLibraryFolder, folderPath),
    removeLibraryFolder: (folderPath) => ipcRenderer.invoke(IPC_CHANNELS.FilesRemoveLibraryFolder, folderPath),
    readPreview: (filePath) => ipcRenderer.invoke(IPC_CHANNELS.FilesReadPreview, filePath),
    readThumb: (filePath) => ipcRenderer.invoke(IPC_CHANNELS.FilesReadThumb, filePath),
    readBytes: (filePath) => ipcRenderer.invoke(IPC_CHANNELS.FilesReadBytes, filePath),
    saveText: (filePath, content, rootDir) =>
      ipcRenderer.invoke(IPC_CHANNELS.FilesSaveText, { filePath, content, rootDir }),
    saveAs: (filePath) => ipcRenderer.invoke(IPC_CHANNELS.FilesSaveAs, filePath),
    listSnapshots: (filePath, rootDir) =>
      ipcRenderer.invoke(IPC_CHANNELS.FilesListSnapshots, { filePath, rootDir }),
    restoreSnapshot: (filePath, snapshotId, rootDir) =>
      ipcRenderer.invoke(IPC_CHANNELS.FilesRestoreSnapshot, { filePath, snapshotId, rootDir })
  },
  clipboard: {
    writeImage: (filePath) => ipcRenderer.invoke(IPC_CHANNELS.ClipboardWriteImage, filePath)
  },
  pptWorkbench: {
    applyProposal: (proposal) => ipcRenderer.invoke(IPC_CHANNELS.PptWorkbenchApplyProposal, proposal),
    applyEdits: (payload) => ipcRenderer.invoke(IPC_CHANNELS.PptWorkbenchApplyEdits, payload),
    undo: (pptPath) => ipcRenderer.invoke(IPC_CHANNELS.PptWorkbenchUndo, pptPath),
    redo: (pptPath) => ipcRenderer.invoke(IPC_CHANNELS.PptWorkbenchRedo, pptPath)
  },
  skills: {
    list: () => ipcRenderer.invoke(IPC_CHANNELS.SkillsList),
    syncState: () => ipcRenderer.invoke(IPC_CHANNELS.SkillsSyncState),
    syncNow: () => ipcRenderer.invoke(IPC_CHANNELS.SkillsSyncNow)
  },
  diagnostics: {
    recent: (rootDir) => ipcRenderer.invoke(IPC_CHANNELS.DiagnosticsRecent, rootDir),
    exportBundle: () => ipcRenderer.invoke(IPC_CHANNELS.LogsExport)
  },
  regulations: {
    stats: () => ipcRenderer.invoke(IPC_CHANNELS.RegulationStats),
    listDocs: () => ipcRenderer.invoke(IPC_CHANNELS.RegulationListDocs),
    clauseContext: (cite) => ipcRenderer.invoke(IPC_CHANNELS.RegulationClauseContext, cite),
    book: (standardNo) => ipcRenderer.invoke(IPC_CHANNELS.RegulationBook, standardNo),
    compare: (cite) => ipcRenderer.invoke(IPC_CHANNELS.RegulationCompare, cite),
    semanticStatus: () => ipcRenderer.invoke(IPC_CHANNELS.RegulationSemanticStatus),
    semanticDownload: (mirror) => ipcRenderer.invoke(IPC_CHANNELS.RegulationSemanticDownload, mirror),
    semanticBuild: () => ipcRenderer.invoke(IPC_CHANNELS.RegulationSemanticBuild)
  },
  documents: {
    indexSummary: () => ipcRenderer.invoke(IPC_CHANNELS.DocumentsIndexSummary)
  },
  memory: {
    getGlobalPreferences: () => ipcRenderer.invoke(IPC_CHANNELS.MemoryGetGlobalPreferences),
    saveGlobalPreferences: (content) =>
      ipcRenderer.invoke(IPC_CHANNELS.MemorySaveGlobalPreferences, content)
  },
  pricing: {
    getLibrary: () => ipcRenderer.invoke(IPC_CHANNELS.PricingGetLibrary),
    importLibrary: (meta) => ipcRenderer.invoke(IPC_CHANNELS.PricingImportLibrary, meta),
    updateMeta: (meta) => ipcRenderer.invoke(IPC_CHANNELS.PricingUpdateMeta, meta),
    openFolder: () => ipcRenderer.invoke(IPC_CHANNELS.PricingOpenFolder),
    getItems: () => ipcRenderer.invoke(IPC_CHANNELS.PricingGetItems),
    saveItems: (items) => ipcRenderer.invoke(IPC_CHANNELS.PricingSaveItems, items),
    downloadTemplate: () => ipcRenderer.invoke(IPC_CHANNELS.PricingDownloadTemplate)
  },
  shell: {
    openPath: (targetPath) => ipcRenderer.invoke(IPC_CHANNELS.ShellOpenPath, targetPath),
    showItemInFolder: (targetPath) => ipcRenderer.invoke(IPC_CHANNELS.ShellShowItemInFolder, targetPath)
  },
  eyedropper: {
    open: () => ipcRenderer.invoke(IPC_CHANNELS.EyedropperOpen),
    capture: () => ipcRenderer.invoke(IPC_CHANNELS.EyedropperCapture),
    pick: (hex) => ipcRenderer.invoke(IPC_CHANNELS.EyedropperPick, hex),
    cancel: () => ipcRenderer.invoke(IPC_CHANNELS.EyedropperCancel),
    getShortcutState: () => ipcRenderer.invoke(IPC_CHANNELS.EyedropperShortcutStatus)
  },
  canvas: {
    exportPng: (payload) => ipcRenderer.invoke(IPC_CHANNELS.CanvasExportPng, payload),
    savePngData: (payload) => ipcRenderer.invoke(IPC_CHANNELS.CanvasSavePngData, payload),
    load: (payload) => ipcRenderer.invoke(IPC_CHANNELS.CanvasLoad, payload),
    save: (payload) => ipcRenderer.invoke(IPC_CHANNELS.CanvasSave, payload),
    importAsset: (payload) => ipcRenderer.invoke(IPC_CHANNELS.CanvasImportAsset, payload),
    exportPackage: (payload) => ipcRenderer.invoke(IPC_CHANNELS.CanvasExportPackage, payload),
    importPackage: (payload) => ipcRenderer.invoke(IPC_CHANNELS.CanvasImportPackage, payload)
  }
}

contextBridge.exposeInMainWorld('designAgent', api)
