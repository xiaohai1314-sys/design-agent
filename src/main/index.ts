import {
  app,
  BrowserWindow,
  globalShortcut,
  Menu,
  nativeImage,
  nativeTheme,
  Notification,
  shell,
  Tray
} from 'electron'
import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import { IPC_CHANNELS, type AppGeneralSettings, type PriceLibraryStats } from '@shared/ipc'
import type { RuntimeInbound, RuntimeOutbound } from '@shared/protocol'
import { LocalAppStore } from './store'
import { AgentRuntimeHost } from './runtimeHost'
import { CadPreviewService } from './cadService'
import { disposeAllComputePools } from './computePool'
import { CalibrationService } from './calibrationService'
import { ModelPreviewService } from './modelService'
import { McpConnectorManager } from './mcpManager'
import { UpdateService, broadcastUpdateState } from './updateService'
import { PptEditService } from './pptEditService'
import { resolveCcSwitchKey, type CcSwitchKeyResolver } from './ccSwitchService'
import { SkillSyncService } from './skillSyncService'
import { RegulationCorpusService } from './regulationCorpusService'
import { RegulationClauseService } from './regulationClauseService'
import { readPriceLibraryStatsFromPath } from './priceLibrary'
import { appLog, initAppLogger } from './appLogger'
import { isSmokeMode } from './smokeMode'
import { runSmoke } from './smokeRunner'
import { provisionResources, emptyResourceReport, type ResourceProvisionReport } from './resourceProvision'
import { installPreviewProtocol } from './previewProtocol'
import { isPathWithinRoot, samePath } from '@shared/workspacePaths'
import {
  isSafeExternalUrl,
  isMaskedKey,
  isBlockedOpenExtension,
  createWorkspaceGuards,
  type WorkspaceGuards
} from './security'
import {
  applyEyedropperShortcutSetting,
  registerEyedropperIpc
} from './ipc/eyedropper'
import { registerCalibrationIpc } from './ipc/calibration'
import { registerBackupIpc } from './ipc/backup'
import {
  registerFilesIpc
} from './ipc/files'
import { broadcastJobsToWindows, mirrorAsyncSubagentEvent, registerJobsIpc, syncCalibrationJobStep } from './ipc/jobs'
import { JobManager } from './jobManager'
import {
  registerKnowledgeIpc
} from './ipc/knowledge'
import {
  registerMcpPreviewIpc
} from './ipc/mcpPreview'
import { registerModelsIpc } from './ipc/models'
import { registerPickersIpc } from './ipc/pickers'
import { recordOutbound } from './outboundLog'
import {
  registerProjectsIpc
} from './ipc/projects'
import {
  registerSettingsIpc
} from './ipc/settings'
import {
  registerSystemIpc
} from './ipc/system'
import type { MainIpcDeps } from './ipc/types'

let mainWindow: BrowserWindow | null = null
let nativeThemeListenerAttached = false
let tray: Tray | null = null
let isQuitting = false
let store: LocalAppStore
let runtimeHost: AgentRuntimeHost
const liveRuntimeThreads = new Set<string>()
// R5：每个运行中会话当前这一轮的 requestId，runtime 意外退出时用来补发出错事件
const liveRequestIds = new Map<string, string>()
// M4：记住每个会话上一轮实际使用的模型与 thinking 设置，续跑时沿用
const threadModelChoice = new Map<string, { profileId: string; thinking?: boolean }>()

// ---------------- 密钥脱敏与安全断言：实现在 src/main/security.ts（有单测），CC Switch 缓存归并在 ccSwitchService.ts ----------------

let cadService: CadPreviewService
let calibrationService: CalibrationService
let jobManager: JobManager
let modelService: ModelPreviewService
let mcpManager: McpConnectorManager
let updateService: UpdateService | null = null
let skillSyncService: SkillSyncService | null = null
let regulationCorpusService: RegulationCorpusService | null = null
let regulationClauseService: RegulationClauseService | null = null
let pptEditService: PptEditService | null = null
const pickedFiles = new Set<string>()
const pickedFolders = new Set<string>()
const pickedModelFolders = new Set<string>()

function buildAppIcon(): Electron.NativeImage {
  // 石墨青建筑等轴测几何立方体矢量标志（与 BrandMark 及 build/icon.ico 一致）
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32"><rect width="32" height="32" rx="8" fill="#1F4E5F"/><path d="M16 6.5L24.5 11.2V20.8L16 25.5L7.5 20.8V11.2L16 6.5Z" stroke="#FFFFFF" stroke-width="1.8" stroke-linejoin="round" fill="none"/><path d="M16 15.8L24.5 11.2M16 15.8L7.5 11.2M16 15.8V25.5" stroke="#FFFFFF" stroke-width="1.5" stroke-linejoin="round" stroke-opacity="0.88" fill="none"/><path d="M16 6.5L24.5 11.2L16 15.8L7.5 11.2L16 6.5Z" fill="#FFFFFF" fill-opacity="0.22"/></svg>`
  return nativeImage.createFromDataURL(`data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`)
}

function showAndFocusWindow(): void {
  if (!mainWindow || mainWindow.isDestroyed()) return
  if (mainWindow.isMinimized()) mainWindow.restore()
  mainWindow.show()
  mainWindow.focus()
}

function maybeNotifyBackground(title: string, body: string, threadId: string): void {
  try {
    const gen = store.getGeneralSettings()
    if (!gen.desktopNotifications) return
    if (mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible() && mainWindow.isFocused()) {
      return
    }
    if (!Notification.isSupported()) return
    const n = new Notification({ title, body })
    n.on('click', () => {
      showAndFocusWindow()
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send(IPC_CHANNELS.TaskNotificationsOpenRequested, threadId)
      }
    })
    n.show()
  } catch {
    // ignore OS notification error
  }
}

function resolveResourcesDir(): string {
  if (app.isPackaged) {
    return process.resourcesPath
  }
  return resolve(app.getAppPath(), 'resources')
}

function workspaceRoots(): string[] {
  return [
    store.getDefaultWorkspaceRoot(),
    ...store.listProjects().map((project) => project.folderPath),
    ...store.listTasks().map((task) => task.rootDir)
  ].filter(Boolean)
}

// 工作区/项目/路径断言：纯逻辑在 security.ts（有单测），这里每次调用注入当前已登记状态
function guards(): WorkspaceGuards {
  return createWorkspaceGuards({
    roots: workspaceRoots(),
    knownProjectIds: new Set(store.listProjects().map((p) => p.id)),
    pickedFolders,
    pickedModelFolders
  })
}

function requireKnownTask(threadId: string) {
  if (!threadId?.trim()) throw new Error('缺少任务标识')
  const task = store.getTask(threadId)
  if (!task) throw new Error(`任务未登记：${threadId}`)
  return task
}

function assertAuthorizedModelFolder(
  folderPath: string | undefined,
  configuredPath?: string
): string {
  if (!folderPath?.trim()) throw new Error('缺少模型或素材库目录')
  const candidate = resolve(folderPath)
  if (
    !(configuredPath?.trim() && samePath(configuredPath, candidate)) &&
    !guards().isApprovedModelFolder(candidate)
  ) {
    throw new Error(`模型或素材库目录必须是已配置、已选择或位于工作区内的目录：${candidate}`)
  }
  return candidate
}


/** 随包技能与用户覆盖层：只读预览用，属于应用自身资源，不经过用户授权流程 */
function skillsRoots(): string[] {
  return [join(resolveResourcesDir(), 'skills'), join(app.getPath('userData'), 'skills-overlay')]
}

/** 全局偏好（跨项目）与全局造价单价库：都放在 userData 下，由设置页维护 */
function globalPreferencesPath(): string {
  return join(app.getPath('userData'), 'global-preferences.md')
}

function priceLibraryPath(): string {
  return join(app.getPath('userData'), 'price-library.json')
}

function readPriceLibraryStats(): PriceLibraryStats {
  return readPriceLibraryStatsFromPath(priceLibraryPath())
}

function assertAuthorizedReadPath(targetPath: string): string {
  if (!targetPath?.trim()) throw new Error('缺少文件路径')
  const candidate = resolve(targetPath)
  const modelSettings = store.getModelSettings()
  // 注意：这里只能读配置里的目录路径，不能调用 getRegulationStats()——它每次都会全盘扫描规范目录
  const extraDirs = [
    store.resolveRegulationFolder(),
    modelSettings.documents?.folderPath,
    modelSettings.inspiration?.folderPath
  ].filter((d): d is string => Boolean(d && d.trim()))
  const globalCanvasAssetsDir = join(app.getPath('userData'), 'canvas', 'assets')
  const modelCacheDir = join(app.getPath('userData'), 'cache', 'models')
  const readRoots = [
    ...workspaceRoots(),
    ...store.getLibraryFolders(),
    ...skillsRoots(),
    ...extraDirs,
    globalCanvasAssetsDir,
    modelCacheDir
  ]
  for (const root of readRoots) {
    if (isPathWithinRoot(root, candidate)) return candidate
  }

  const explicitlySelected = [
    ...pickedFiles,
    ...store.listRecentFiles().map((file) => file.path)
  ]
  if (explicitlySelected.some((allowed) => samePath(allowed, candidate)) && existsSync(candidate)) {
    return candidate
  }
  throw new Error(`文件未获授权访问：${candidate}`)
}

function resolveWindowBg(themeMode: AppGeneralSettings['themeMode']): string {
  nativeTheme.themeSource = themeMode
  return nativeTheme.shouldUseDarkColors ? '#12171a' : '#F6F5F2'
}

function createMainWindow(): void {
  const initialBg = resolveWindowBg(store.getGeneralSettings().themeMode)
  // system 模式下跟随 OS 深浅色：原生主题变化时同步窗口底色，避免缩放/重绘时露出旧底色
  if (!nativeThemeListenerAttached) {
    nativeThemeListenerAttached = true
    nativeTheme.on('updated', () => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.setBackgroundColor(nativeTheme.shouldUseDarkColors ? '#12171a' : '#F6F5F2')
      }
    })
  }
  mainWindow = new BrowserWindow({
    width: 1420,
    height: 880,
    minWidth: 1060,
    minHeight: 680,
    frame: false,
    // 打包冒烟模式不显示窗口：不干扰用户屏幕（链路验证不需要可见 UI）
    show: !isSmokeMode(),
    title: '空间设计智能体工作台',
    icon: buildAppIcon(),
    backgroundColor: initialBg,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      // S4：preload 只用到 contextBridge / ipcRenderer / webUtils，可以在沙箱中运行
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false
    }
  })

  mainWindow.on('maximize', () => {
    mainWindow?.webContents.send(IPC_CHANNELS.WindowMaximizeChanged, true)
  })
  mainWindow.on('unmaximize', () => {
    mainWindow?.webContents.send(IPC_CHANNELS.WindowMaximizeChanged, false)
  })
  mainWindow.on('close', (e) => {
    if (!isQuitting && store.getGeneralSettings().closeToTray) {
      e.preventDefault()
      mainWindow?.hide()
    }
  })

  mainWindow.webContents.setWindowOpenHandler((details) => {
    // S3：只把 http / https / mailto 交给系统打开，file:、ms-msdt: 等协议一律拒绝
    if (isSafeExternalUrl(details.url)) void shell.openExternal(details.url)
    return { action: 'deny' }
  })
  mainWindow.webContents.on('will-navigate', (event, url) => {
    // 主窗口不允许被导航到其他页面（例如点击了模型输出中的链接）
    if (url === mainWindow?.webContents.getURL()) return
    event.preventDefault()
    if (isSafeExternalUrl(url)) void shell.openExternal(url)
  })

  if (!app.isPackaged && process.env.ELECTRON_RENDERER_URL) {
    void mainWindow.loadURL(process.env.ELECTRON_RENDERER_URL)
  } else {
    void mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

const mainIpcDeps: MainIpcDeps = {
  get store() { return store },
  get runtimeHost() { return runtimeHost },
  get mcpManager() { return mcpManager },
  get cadService() { return cadService },
  get modelService() { return modelService },
  get calibrationService() { return calibrationService },
  get jobManager() { return jobManager },
  get updateService() { return updateService },
  get skillSyncService() { return skillSyncService },
  get regulationCorpusService() { return regulationCorpusService },
  get regulationClauseService() { return regulationClauseService }, set regulationClauseService(value) { regulationClauseService = value },
  get pptEditService() { return pptEditService }, set pptEditService(value) { pptEditService = value },
  getMainWindow: () => mainWindow,
  workspaceRoots,
  guards,
  assertAuthorizedReadPath,
  assertAuthorizedModelFolder,
  requireKnownTask,
  skillsRoots,
  globalPreferencesPath,
  priceLibraryPath,
  readPriceLibraryStats,
  pickedFiles,
  pickedFolders,
  pickedModelFolders,
  resolveWindowBg,
  applyEyedropperShortcutSetting: () => applyEyedropperShortcutSetting(mainIpcDeps),
  ccSwitch: { resolveKey: (uid) => resolveCcSwitchKey(pythonExe(), uid) },
  get pythonExe() { return pythonExe() },
  resourcesDir: resolveResourcesDir,
  get liveRuntimeThreads() { return liveRuntimeThreads },
  get liveRequestIds() { return liveRequestIds },
  get threadModelChoice() { return threadModelChoice }
}

function pythonExe(): string {
  const py = join(resolveResourcesDir(), 'runtime', 'python', 'python.exe')
  return existsSync(py) ? py : 'python'
}

function registerIpcHandlers(): void {
  registerModelsIpc(mainIpcDeps)
  registerSystemIpc(mainIpcDeps)
  registerProjectsIpc(mainIpcDeps)
  registerSettingsIpc(mainIpcDeps)
  registerKnowledgeIpc(mainIpcDeps)
  registerMcpPreviewIpc(mainIpcDeps)
  registerPickersIpc(mainIpcDeps)
  registerCalibrationIpc(mainIpcDeps)
  registerJobsIpc(mainIpcDeps)
  registerBackupIpc(mainIpcDeps)
  registerFilesIpc(mainIpcDeps)
  registerEyedropperIpc(mainIpcDeps)
}

const gotSingleInstanceLock = app.requestSingleInstanceLock()
if (!gotSingleInstanceLock) {
  app.quit()
} else {
  app.on('second-instance', () => showAndFocusWindow())
}

if (gotSingleInstanceLock) app.whenReady().then(() => {
  const userData = app.getPath('userData')
  initAppLogger(userData)
  appLog.info('main', 'app starting', { version: app.getVersion(), electron: process.versions.electron })
  installPreviewProtocol(assertAuthorizedReadPath) // agent-preview://：大 HTML 预览走 URL 流式加载
  const resourcesDir = resolveResourcesDir()
  // 自带资源体检 + 版本戳：缺失逐条落日志（降级去向），结果供冒烟/诊断包引用
  let resourceReport: ResourceProvisionReport
  try {
    resourceReport = provisionResources(resourcesDir, userData, app.getVersion())
  } catch (err) {
    // 体检自身异常不阻断启动：按全未知处理，仅落日志
    appLog.warn('resources', `资源体检异常（继续启动）: ${err instanceof Error ? err.message : String(err)}`)
    resourceReport = emptyResourceReport(resourcesDir, app.getVersion())
  }
  const skillsRoot = join(resourcesDir, 'skills')
  const skillsOverlayRoot = join(userData, 'skills-overlay')
  const presetsRoot = join(resourcesDir, 'presets')
  const runtimeDir = join(resourcesDir, 'runtime')

  skillSyncService = new SkillSyncService({
    bundledSkillsRoot: skillsRoot,
    overlaySkillsRoot: skillsOverlayRoot,
    userDataDir: userData
  })
  // 启动后延迟后台增量热更新技能，不阻塞主窗口显示
  skillSyncService.scheduleBackgroundSync(3000)

  store = new LocalAppStore(userData, app.getPath('documents'), resourcesDir)
  cadService = new CadPreviewService(join(userData, 'cache', 'cad'), skillsRoot, pythonExe())
  const bundledPy = join(runtimeDir, 'python', 'python.exe')
  calibrationService = new CalibrationService({
    pythonExe: existsSync(bundledPy) ? bundledPy : 'python',
    skillsRoot,
    userDataDir: userData,
    // 校准长任务分步进度：广播到所有窗口，校准台据此显示当前阶段
    onProgress: (ev) => {
      for (const win of BrowserWindow.getAllWindows()) {
        if (!win.isDestroyed()) win.webContents.send(IPC_CHANNELS.CalibrationProgress, ev)
      }
      // 同步到账本里进行中的校准构建任务，JobDock 也能看到当前阶段
      syncCalibrationJobStep(jobManager, ev.label)
    }
  })
  jobManager = new JobManager(join(userData, 'jobs'), broadcastJobsToWindows)
  jobManager.load()
  modelService = new ModelPreviewService(join(userData, 'cache', 'models'))
  mcpManager = new McpConnectorManager(userData, resourcesDir)
  regulationCorpusService = new RegulationCorpusService({
    userDataDir: userData,
    managedDir: join(userData, 'regulations-corpus'),
    bundledDir: join(resourcesDir, 'regulations'),
    defaultDir: store.getDefaultRegulationDir(),
    resolveFolder: () => store.resolveRegulationFolder(),
    resolveManifestUrl: () => {
      const configured = store.getModelSettings().regulation?.corpusManifestUrl?.trim()
      return configured || process.env.DESIGN_AGENT_REGULATIONS_SYNC_URL?.trim() || null
    },
    getStats: () => store.getRegulationStatsAsync(),
    regIndexerExe: join(runtimeDir, 'reg-indexer.exe'),
    pythonExe: existsSync(bundledPy) ? bundledPy : 'python'
  })

  updateService = new UpdateService({ countActiveJobs: () => jobManager.countActive() })
  updateService.onChange(broadcastUpdateState)

  runtimeHost = new AgentRuntimeHost({
    skillsRoot,
    skillsOverlayRoot,
    presetsRoot,
    workspacesDir: store.getWorkspacesDir(),
    runtimeDir,
    userDataDir: userData
  })

  runtimeHost.on('outbound', (event: RuntimeOutbound) => {
    store.applyRuntimeEventToTranscript(event)
    if (event.type === 'outbound_request') recordOutbound('runtime', event.url, event.method)
    if (event.type === 'job-event') jobManager.applyRuntimeJobEvent(event)
    else if (event.type === 'subagent') mirrorAsyncSubagentEvent(jobManager, runtimeHost, event)
    if (event.type === 'done' || event.type === 'aborted' || event.type === 'error') {
      liveRuntimeThreads.delete(event.threadId)
      liveRequestIds.delete(event.threadId)
    }

    // 当隶属于某个「项目空间」的会话本轮完成时，自动触发后台记忆蒸馏（Distiller）
    if (event.type === 'done') {
      const task = store.getTask(event.threadId)
      maybeNotifyBackground('设计任务已完成', task?.title || '点击查看交付结果', event.threadId)
      if (event.deliverables.length > 0) {
        const taskRoot = task?.rootDir
        const authorizedDeliverables = taskRoot
          ? event.deliverables.filter((deliverable) => isPathWithinRoot(taskRoot, deliverable.path))
          : []
        store.addRecentFiles(
          authorizedDeliverables.map((d) => ({
            path: d.path,
            name: d.title,
            kind: d.kind === 'image' ? 'image' : 'file',
            size: d.size
          }))
        )
      }
      if (task?.projectId) {
        const modelSettings = store.getModelSettings()
        const modelProfile =
          modelSettings.profiles.find((p) => p.id === modelSettings.activeProfileId) ??
          modelSettings.profiles[0]
        if (modelProfile?.apiKey.trim()) {
          runtimeHost.send({
            type: 'distill_project',
            requestId: randomUUID(),
            projectId: task.projectId,
            conversationId: task.id,
            transcriptPath: store.getTranscriptPath(task.id),
            modelProfile
          })
        }
      }
    }

    if (event.type === 'interrupt') {
      maybeNotifyBackground('需要您的确认批准', event.message, event.threadId)
    } else if (event.type === 'ask_user') {
      maybeNotifyBackground('智能体向您发起提问', event.questions[0]?.question || '点击回复', event.threadId)
    } else if (event.type === 'ask_image_edit') {
      maybeNotifyBackground('等待局部涂抹标注', event.hint, event.threadId)
    } else if (event.type === 'ask_plan_review') {
      maybeNotifyBackground('平面识别完成，等待人工审核', event.hint, event.threadId)
    }

    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send(IPC_CHANNELS.AgentEvent, event)
    }
  })

  runtimeHost.on('crashed', () => {
    appLog.error('main', 'runtime crashed; marking live threads as errored', { live: [...liveRuntimeThreads] })
    // R5：runtime 意外退出，把所有仍在运行的会话标记为出错并通知界面
    for (const threadId of [...liveRuntimeThreads]) {
      const event: RuntimeOutbound = {
        type: 'error',
        requestId: liveRequestIds.get(threadId) ?? randomUUID(),
        threadId,
        kind: 'runtime-crashed',
        message: 'Agent runtime exited unexpectedly',
        userMessage: '智能体进程意外退出，本轮已中断。已保存的进度不会丢失，可以直接继续对话。'
      }
      store.applyRuntimeEventToTranscript(event)
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send(IPC_CHANNELS.AgentEvent, event)
      }
    }
    liveRuntimeThreads.clear()
    liveRequestIds.clear()
  })

  runtimeHost.ensureStarted()
  registerIpcHandlers()
  createMainWindow()
  applyEyedropperShortcutSetting(mainIpcDeps)
  updateService?.startAutoCheck()

  // 打包冒烟模式：完整启动链路就绪后跑首轮对话并输出 JSON 摘要退出（scripts/smoke-packaged.mjs 编排）
  if (isSmokeMode()) {
    void runSmoke({
      runtimeHost,
      getStore: () => store,
      resourcesDir: resolveResourcesDir(),
      resourceReport,
      mainWindowReady: () => Boolean(mainWindow && !mainWindow.isDestroyed())
    })
    return
  }

  tray = new Tray(buildAppIcon())
  tray.setToolTip('空间设计智能体工作台')
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: '显示主窗口', click: () => showAndFocusWindow() },
      { type: 'separator' },
      {
        label: '退出程序',
        click: () => {
          isQuitting = true
          app.quit()
        }
      }
    ])
  )
  tray.on('click', () => showAndFocusWindow())

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createMainWindow()
    else showAndFocusWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin' && !store.getGeneralSettings().closeToTray) {
    app.quit()
  }
})

let runtimeDisposedForQuit = false

app.on('before-quit', (event) => {
  isQuitting = true
  appLog.info('main', 'app quitting')
  store?.flushTranscripts()
  updateService?.dispose()
  if (!runtimeDisposedForQuit && runtimeHost?.running) {
    event.preventDefault()
    runtimeDisposedForQuit = true
    void runtimeHost.dispose().finally(() => {
      app.quit()
    })
    return
  }
  void runtimeHost?.dispose()
})

app.on('will-quit', () => {
  globalShortcut.unregisterAll()
  disposeAllComputePools()
  calibrationService?.cancelAll()
})
