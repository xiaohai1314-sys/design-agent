import type {
  AgentAttachment,
  AgentDecision,
  AnthropicAuthStyle,
  ApiProtocol,
  AskAnswer,
  ClipModelDownloadProgress,
  ClipModelStatus,
  ImageChannelTestLevel,
  ImageChannelTestResult,
  ImageEditAnswer,
  ImageGenChannel,
  InspirationHit,
  InspirationRebuildProgress,
  InspirationRebuildResult,
  McpQuarantineEntry,
  ModelProviderProfile,
  PermissionMode,
  PerspectiveCalibrationAnswer,
  PlanReviewAnswer,
  PptOperation,
  PptProposal,
  RegulationBookResult,
  RegulationClauseContextResult,
  RegulationCompareResult,
  RuntimeOutbound,
  UpdateState,
  WebSearchConfig,
  WebSearchResultItem
} from './protocol'
import type {
  AppGeneralSettings,
  DiagnosticEntry,
  EyedropperShortcutState,
  LocalLibraryEntry,
  LocalLibrarySnapshot,
  LogsExportResult,
  PriceLibraryImportResult,
  PriceLibraryItemsResult,
  PriceLibraryMetaInput,
  PriceLibrarySaveResult,
  PriceLibraryStats,
  ProjectMeta,
  ProjectSummary,
  RecentFileEntry,
  SkillInfo,
  SkillSyncStateInfo,
  StorageClearResult,
  StorageSummary,
  WorkspaceEntry
} from './ipcApp'
import type {
  CcSwitchCandidate,
  DirectImagePayload,
  DirectImageProgressEvent,
  DirectImageResult,
  EyedropperCapturePayload,
  ForceCompactResult,
  ModelSettingsState,
  PersistedTurnItem,
  SendMessagePayload,
  SideAskPayload,
  SideAskResult,
  TaskSummary
} from './ipcAgent'
import type {
  CalibrationBuildPayload,
  CalibrationBuildResult,
  CalibrationBuildingReport,
  CalibrationDecisionPayload,
  CalibrationExportDxfResult,
  CalibrationExportGlbResult,
  CalibrationInspectResult,
  CalibrationLayerPreviewResult,
  CalibrationLayerTemplate,
  CalibrationLayerVectorsResult,
  CalibrationProgressEvent
} from './ipcCalibration'
import type { CadPreviewResult, ModelPreviewResult } from './ipcCad'
import type { McpConnectorInfo, McpUpdateCheckResult } from './ipcMcp'
import type {
  DocumentIndexSummary,
  RegulationDocumentListResult,
  RegulationSemanticBuildResult,
  RegulationSemanticStatus,
  RegulationStatsResult
} from './ipcRegulation'
import type { UpdateInstallResult } from './updatePolicy'
import type { ReviewFeedbackPayload, ReviewFeedbackStats } from './reviewFeedback'
import type { OutboundRecord } from './outboundLog'
import type { ProjectProfile } from './projectProfile'
import type { JobRecord } from './jobs'
import type { FileSnapshotEntry } from './fileSnapshots'

/** preload 暴露给渲染层的完整桥接 API 契约（window.designAgent）。 */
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
    /** 在独立窗口（双屏）打开指定任务 */
    openTask: (taskId: string, title?: string) => Promise<{ ok: boolean; error?: string }>
    /** 把主窗口带到前台（独立窗口「回到主窗口」用） */
    focusMain: () => Promise<{ ok: boolean }>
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
    /** btw 侧问加入主对话：不新起回合、不排队，运行中的回合在下一步看到这条用户消息 */
    steer: (payload: { threadId: string; text: string; requestId: string }) => Promise<{
      ok: boolean
      error?: string
    }>
    /** 画布 AI 节点直连出图；审批跟随当前权限模式 */
    directImage: (payload: DirectImagePayload) => Promise<DirectImageResult>
    /** 直连出图批量模式分步进度（按 threadId 过滤当前任务） */
    onDirectImageProgress: (listener: (ev: DirectImageProgressEvent) => void) => () => void
    /** 取消该任务进行中的直连出图（占位卡「停止」按钮） */
    cancelDirectImage: (payload: { threadId: string }) => Promise<void>
    getPermissionMode: () => Promise<PermissionMode>
    setPermissionMode: (mode: PermissionMode) => Promise<PermissionMode>
    pickFiles: () => Promise<AgentAttachment[]>
    pickFolder: (purpose?: 'project' | 'library' | 'model-settings') => Promise<string | null>
    /** 渲染层重载/重启后恢复运行状态：返回主进程仍在跑的会话 id */
    liveThreads: () => Promise<string[]>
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
    /** 用户确认后才开始下载，安装包很大，不在后台偷偷拉；网络/超时/校验失败自动退避重试 */
    download: () => Promise<UpdateState>
    /** 取消正在下载（含退避等待中的自动重试） */
    cancelDownload: () => Promise<UpdateState>
    /** 退出并安装已下载的更新；有后台任务时先返回 active-jobs，确认后带 force 再调 */
    install: (options?: { force?: boolean }) => Promise<UpdateInstallResult>
    onChanged: (cb: (state: UpdateState) => void) => () => void
  }
  /** 外发请求清单：仅主机 + 路径 + 方法，不含查询串与请求体 */
  net: {
    listOutbound: () => Promise<OutboundRecord[]>
    clearOutbound: () => Promise<{ ok: boolean }>
  }
  /** 存储 / 缓存管理：查看 userData 下各缓存与数据目录占用并清理可重建缓存 */
  storage: {
    summary: () => Promise<StorageSummary>
    clear: (id: string) => Promise<StorageClearResult>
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
    cancel: (requestId?: string) => Promise<{ ok: boolean; cancelled: number }>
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
    /** 整本阅读：按标准号读取全部条文与章/节目录结构 */
    book: (standardNo: string) => Promise<RegulationBookResult>
    /** 新旧条文对照：旧条给继任候选，新条给被它替代的旧条 */
    compare: (cite: string) => Promise<RegulationCompareResult>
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
