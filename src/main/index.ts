import {
  app,
  BrowserWindow,
  clipboard,
  ClipboardItem,
  desktopCapturer,
  dialog,
  globalShortcut,
  ipcMain,
  Menu,
  nativeImage,
  nativeTheme,
  Notification,
  screen,
  shell,
  Tray
} from 'electron'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { basename, dirname, extname, join, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import {
  IPC_CHANNELS,
  type AppGeneralSettings,
  type CcSwitchCandidate,
  type DiagnosticEntry,
  type EyedropperCapturePayload,
  type ModelSettingsState,
  type PriceLibraryImportResult,
  type PriceLibraryMetaInput,
  type PriceLibraryStats,
  type ProjectMeta,
  type SendMessagePayload,
  type SkillSyncStateInfo,
  type WorkspaceEntry
} from '@shared/ipc'
import type { ProjectProfile } from '@shared/projectProfile'
import type {
  AgentAttachment,
  AgentDecision,
  AskAnswer,
  ImageChannelTestLevel,
  ImageEditAnswer,
  PlanReviewAnswer,
  ImageGenChannel,
  ModelProviderProfile,
  PermissionMode,
  PptOperation,
  PptProposal,
  RuntimeInbound,
  RuntimeMcpServerSpec,
  RuntimeOutbound,
  UpdateState
} from '@shared/protocol'
import { LocalAppStore } from './store'
import { AgentRuntimeHost } from './runtimeHost'
import { CadPreviewService } from './cadService'
import { CalibrationService } from './calibrationService'
import { ModelPreviewService } from './modelService'
import { McpConnectorManager } from './mcpManager'
import { UpdateService } from './updateService'
import { applyPptProposalToFile } from './pptPatcher'
import { PptEditService } from './pptEditService'
import { discoverCcSwitchCandidates, fetchChannelModels, testModelProfileConnection, testVisionProfileConnection } from './ccSwitchService'
import { testImageChannelConnection } from './imageChannelTestService'
import {
  downloadClipModel,
  getClipModelStatus,
  rebuildInspirationIndex
} from './inspirationModelService'
import { discoverSkills } from '../runtime/prompts'
import { SkillSyncService } from './skillSyncService'
import { RegulationCorpusService } from './regulationCorpusService'
import { RegulationClauseService } from './regulationClauseService'
import { importPriceLibraryFile, readPriceLibraryStatsFromPath } from './priceLibrary'
import {
  capturePreEditSnapshot,
  listFileSnapshots,
  restoreFileSnapshot
} from '@shared/fileSnapshots'
import { isPathWithinRoot, resolvePathWithinRoot, samePath } from '@shared/workspacePaths'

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

// ---------------- S1：发给界面的模型配置只带脱敏后的 Key ----------------
const MASKED_KEY_PREFIX = '••••••••'

function maskKey(key: string): string {
  return key ? `${MASKED_KEY_PREFIX}${key.slice(-4)}` : ''
}

function isMaskedKey(value: unknown): boolean {
  return typeof value === 'string' && value.startsWith(MASKED_KEY_PREFIX)
}

// ---------------- S5：CC Switch 候选的真实 Key 只保留在主进程 ----------------
let ccSwitchCandidatesCache: CcSwitchCandidate[] = []

function discoverCcSwitch(): Promise<{ candidates: CcSwitchCandidate[]; error?: string }> {
  const py = join(resolveResourcesDir(), 'runtime', 'python', 'python.exe')
  return discoverCcSwitchCandidates(existsSync(py) ? py : 'python')
}

async function resolveCcSwitchKey(uid: string): Promise<string> {
  let hit = ccSwitchCandidatesCache.find((c) => c.uid === uid)
  if (!hit?.apiKey) {
    const res = await discoverCcSwitch()
    ccSwitchCandidatesCache = res.candidates ?? []
    hit = ccSwitchCandidatesCache.find((c) => c.uid === uid)
  }
  return hit?.apiKey ?? ''
}

/** 补齐带 ccUid 但 Key 为空的条目：Key 从主进程缓存取，不经过界面 */
async function resolveCcSwitchEntry<T extends { apiKey: string; ccUid?: string }>(item: T): Promise<T> {
  if (!item.ccUid) return item
  if (item.apiKey && !isMaskedKey(item.apiKey)) return item
  const key = await resolveCcSwitchKey(item.ccUid)
  return key ? { ...item, apiKey: key } : item
}

async function fillCcSwitchKeys(settings: ModelSettingsState): Promise<ModelSettingsState> {
  const profiles = await Promise.all(settings.profiles.map(resolveCcSwitchEntry))
  const imageGen = settings.imageGen
    ? {
        ...(await resolveCcSwitchEntry(settings.imageGen)),
        channels: await Promise.all((settings.imageGen.channels ?? []).map(resolveCcSwitchEntry))
      }
    : settings.imageGen
  return { ...settings, profiles, imageGen }
}

function maskSecrets<T>(value: T): T {
  if (Array.isArray(value)) return value.map((v) => maskSecrets(v)) as unknown as T
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = k === 'apiKey' && typeof v === 'string' ? maskKey(v) : maskSecrets(v)
    }
    return out as T
  }
  return value
}

/** 界面回传的配置里，仍是脱敏值的 Key 用当前保存的真实值替换（数组按 id 对应，没有 id 时按位置） */
function restoreSecrets<T>(next: T, current: unknown): T {
  if (Array.isArray(next)) {
    const curArr = Array.isArray(current) ? current : []
    return next.map((item, idx) => {
      const id = item && typeof item === 'object' ? (item as { id?: unknown }).id : undefined
      const match =
        id !== undefined
          ? curArr.find((c) => c && typeof c === 'object' && (c as { id?: unknown }).id === id)
          : curArr[idx]
      return restoreSecrets(item, match)
    }) as unknown as T
  }
  if (next && typeof next === 'object') {
    const cur = current && typeof current === 'object' ? (current as Record<string, unknown>) : {}
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(next as Record<string, unknown>)) {
      if (k === 'apiKey' && isMaskedKey(v)) {
        out[k] = typeof cur.apiKey === 'string' ? cur.apiKey : ''
      } else {
        out[k] = restoreSecrets(v, cur[k])
      }
    }
    return out as T
  }
  return next
}

// ---------------- S2 / S3：打开文件与外链的安全限制 ----------------
const BLOCKED_OPEN_EXTS = new Set([
  '.exe', '.com', '.bat', '.cmd', '.ps1', '.psm1', '.psd1', '.vbs', '.vbe', '.js', '.jse', '.wsf', '.wsh',
  '.msi', '.msp', '.scr', '.lnk', '.url', '.reg', '.hta', '.cpl', '.jar', '.pif', '.application',
  '.appref-ms', '.gadget', '.msc', '.scf', '.inf', '.sct', '.chm', '.sh'
])

function isSafeExternalUrl(raw: string): boolean {
  try {
    const url = new URL(raw)
    return url.protocol === 'http:' || url.protocol === 'https:' || url.protocol === 'mailto:'
  } catch {
    return false
  }
}
let cadService: CadPreviewService
let calibrationService: CalibrationService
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

function isApprovedPickedFolder(folderPath: string): boolean {
  return [...pickedFolders].some((picked) => samePath(picked, folderPath))
}

function assertWorkspaceRoot(rootDir: string | undefined): string {
  if (!rootDir?.trim()) throw new Error('缺少工作区根目录')
  const candidate = resolve(rootDir)
  if (!workspaceRoots().some((root) => isPathWithinRoot(root, candidate))) {
    throw new Error(`工作区未获用户选择或登记：${candidate}`)
  }
  return candidate
}

function assertKnownProjectId(projectId: string | null | undefined): string | null | undefined {
  if (projectId !== null && projectId !== undefined) {
    if (!projectId.trim() || !store.listProjects().some((project) => project.id === projectId)) {
      throw new Error(`项目未登记：${projectId}`)
    }
  }
  return projectId
}

function requireKnownProjectId(projectId: string): string {
  if (!projectId?.trim() || !store.listProjects().some((project) => project.id === projectId)) {
    throw new Error(`项目未登记：${projectId}`)
  }
  return projectId
}

function requireKnownTask(threadId: string) {
  if (!threadId?.trim()) throw new Error('缺少任务标识')
  const task = store.getTask(threadId)
  if (!task) throw new Error(`任务未登记：${threadId}`)
  return task
}

function assertWorkspacePath(targetPath: string, rootDir: string | undefined): string {
  return resolvePathWithinRoot(assertWorkspaceRoot(rootDir), targetPath)
}

function assertWritableWorkspacePath(targetPath: string): string {
  const candidate = resolve(targetPath)
  for (const root of workspaceRoots()) {
    if (isPathWithinRoot(root, candidate)) return resolvePathWithinRoot(root, candidate)
  }
  throw new Error(`写入目标不在已登记工作区内：${candidate}`)
}

function isApprovedModelFolder(folderPath: string): boolean {
  if (!folderPath?.trim()) return false
  const candidate = resolve(folderPath)
  return (
    [...pickedModelFolders].some((picked) => isPathWithinRoot(picked, candidate)) ||
    workspaceRoots().some((root) => isPathWithinRoot(root, candidate))
  )
}

function assertAuthorizedModelFolder(
  folderPath: string | undefined,
  configuredPath?: string
): string {
  if (!folderPath?.trim()) throw new Error('缺少模型或素材库目录')
  const candidate = resolve(folderPath)
  if (
    !(configuredPath?.trim() && samePath(configuredPath, candidate)) &&
    !isApprovedModelFolder(candidate)
  ) {
    throw new Error(`模型或素材库目录必须是已配置、已选择或位于工作区内的目录：${candidate}`)
  }
  return candidate
}

/** 平面审核回复来自渲染进程：确认时的 plan 必须是对象、不超过 8MB；重新识别的图层表只收字符串数组 */
function sanitizePlanReviewAnswer(raw: PlanReviewAnswer): PlanReviewAnswer {
  if (raw?.action === 'confirm') {
    const plan = raw.plan
    if (!plan || typeof plan !== 'object' || Array.isArray(plan)) throw new Error('审核结果不是有效的 plan.json')
    if (JSON.stringify(plan).length > 8 * 1024 * 1024) throw new Error('审核结果超过 8MB')
    return { action: 'confirm', plan }
  }
  if (raw?.action === 'reextract') {
    const roles = ['wall', 'door', 'window', 'column', 'room', 'axis', 'stair', 'railing', 'ground', 'canopy', 'trim']
    const layers: Record<string, string[]> = {}
    for (const role of roles) {
      const names = (raw.layers ?? {})[role]
      if (Array.isArray(names)) {
        layers[role] = names.filter((n): n is string => typeof n === 'string' && n.length > 0 && n.length < 256).slice(0, 64)
      }
    }
    return { action: 'reextract', layers }
  }
  return { action: 'cancel' }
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

/** 读取工作区里运行时落盘的结构化错误诊断（最多 20 条，新的在前） */function readRecentDiagnostics(rootDir: string): DiagnosticEntry[] {
  const historyPath = join(rootDir, '.design-agent', 'diagnostics', 'errors.jsonl')
  try {
    if (!existsSync(historyPath) || statSync(historyPath).size > 2 * 1024 * 1024) return []
    const entries: DiagnosticEntry[] = []
    for (const line of readFileSync(historyPath, 'utf8').split('\n')) {
      const text = line.trim()
      if (!text) continue
      try {
        entries.push(JSON.parse(text) as DiagnosticEntry)
      } catch {
        // 跳过损坏行
      }
    }
    return entries.slice(-20).reverse()
  } catch {
    return []
  }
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
  const readRoots = [
    ...workspaceRoots(),
    ...store.getLibraryFolders(),
    ...skillsRoots(),
    ...extraDirs,
    globalCanvasAssetsDir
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

// —— 全局取色器（Alt+F2）：截取光标所在显示器，开一个全屏覆盖窗让用户取色 ——
const EYEDROPPER_ACCELERATOR = 'Alt+F2'
let eyedropperWindow: BrowserWindow | null = null
let eyedropperCapture: EyedropperCapturePayload | null = null
let eyedropperShortcutRegistered = false
let eyedropperShortcutError: string | null = null

async function openEyedropper(): Promise<void> {
  if (eyedropperWindow && !eyedropperWindow.isDestroyed()) {
    eyedropperWindow.focus()
    return
  }
  try {
    const cursor = screen.getCursorScreenPoint()
    const display = screen.getDisplayNearestPoint(cursor)
    const scaleFactor = display.scaleFactor || 1
    const sources = await desktopCapturer.getSources({
      types: ['screen'],
      thumbnailSize: {
        width: Math.round(display.size.width * scaleFactor),
        height: Math.round(display.size.height * scaleFactor)
      },
      fetchWindowIcons: false
    })
    const source = sources.find((s) => s.display_id === String(display.id)) ?? sources[0]
    if (!source || source.thumbnail.isEmpty()) {
      console.warn('[eyedropper] 没有可用的屏幕截图')
      return
    }
    eyedropperCapture = {
      dataUrl: source.thumbnail.toDataURL(),
      display: {
        id: display.id,
        width: display.size.width,
        height: display.size.height,
        scaleFactor,
        bounds: display.bounds
      },
      cursor: { x: cursor.x - display.bounds.x, y: cursor.y - display.bounds.y }
    }

    const win = new BrowserWindow({
      x: display.bounds.x,
      y: display.bounds.y,
      width: display.size.width,
      height: display.size.height,
      frame: false,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      hasShadow: false,
      show: false,
      backgroundColor: '#000000',
      webPreferences: {
        preload: join(__dirname, '../preload/index.js'),
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false
      }
    })
    eyedropperWindow = win
    win.setAlwaysOnTop(true, 'screen-saver')
    win.setBounds(display.bounds)
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    win.webContents.on('will-navigate', (event) => event.preventDefault())
    win.on('closed', () => {
      eyedropperWindow = null
      eyedropperCapture = null
    })
    win.once('ready-to-show', () => {
      win.show()
      win.focus()
    })
    if (!app.isPackaged && process.env.ELECTRON_RENDERER_URL) {
      const base = process.env.ELECTRON_RENDERER_URL.replace(/\/+$/, '')
      void win.loadURL(`${base}/?eyedropper=1`)
    } else {
      void win.loadFile(join(__dirname, '../renderer/index.html'), { query: { eyedropper: '1' } })
    }
  } catch (err) {
    console.warn('[eyedropper] 打开失败', err)
    eyedropperCapture = null
  }
}

function closeEyedropper(): void {
  if (eyedropperWindow && !eyedropperWindow.isDestroyed()) {
    eyedropperWindow.close()
  }
  eyedropperWindow = null
  eyedropperCapture = null
}

function unregisterEyedropperShortcut(): void {
  try {
    if (globalShortcut.isRegistered(EYEDROPPER_ACCELERATOR)) {
      globalShortcut.unregister(EYEDROPPER_ACCELERATOR)
    }
  } catch {
    // ignore
  }
  eyedropperShortcutRegistered = false
}

/** 按设置里的开关注册/取消全局取色器快捷键；注册失败的原因记录到 eyedropperShortcutError，供设置页展示 */
function applyEyedropperShortcutSetting(): void {
  unregisterEyedropperShortcut()
  eyedropperShortcutError = null
  const enabled = store.getGeneralSettings().eyedropperShortcutEnabled
  if (!enabled) return
  try {
    const ok = globalShortcut.register(EYEDROPPER_ACCELERATOR, () => {
      void openEyedropper()
    })
    eyedropperShortcutRegistered = ok
    if (!ok) {
      eyedropperShortcutError = `快捷键 ${EYEDROPPER_ACCELERATOR} 可能已被其他应用占用，注册失败`
      console.warn(`[eyedropper] 全局快捷键 ${EYEDROPPER_ACCELERATOR} 注册失败（可能被其他应用占用）`)
    }
  } catch (err) {
    eyedropperShortcutRegistered = false
    eyedropperShortcutError = err instanceof Error ? err.message : String(err)
    console.warn('[eyedropper] 注册全局快捷键失败', err)
  }
}

function registerIpcHandlers(): void {
  ipcMain.handle(IPC_CHANNELS.ModelsGetSettings, () => maskSecrets(store.getModelSettings()))
  ipcMain.handle(IPC_CHANNELS.ModelsSaveSettings, async (_e, incoming: ModelSettingsState) => {
    const current = store.getModelSettings()
    const settings = restoreSecrets(await fillCcSwitchKeys(incoming), current)
    const requestedFolders: Array<[string | undefined, string | undefined]> = [
      [settings.regulation?.folderPath, current.regulation?.folderPath],
      [settings.inspiration?.folderPath, current.inspiration?.folderPath],
      [settings.inspiration?.clipModelDir, current.inspiration?.clipModelDir]
    ]
    for (const [folder, configuredPath] of requestedFolders) {
      if (!folder?.trim()) continue
      if (
        !configuredPath?.trim() ||
        (!samePath(configuredPath, folder) && !isApprovedModelFolder(folder))
      ) {
        throw new Error(`模型设置目录必须通过系统文件夹选择器选中：${folder}`)
      }
    }
    return maskSecrets(store.saveModelSettings(settings))
  })
  ipcMain.handle(IPC_CHANNELS.ModelsDiscoverCcSwitch, async () => {
    const res = await discoverCcSwitch()
    ccSwitchCandidatesCache = res.candidates ?? []
    // 回传界面时抹掉真实 Key，只保留“是否存在”与脱敏展示值
    return {
      ...res,
      candidates: ccSwitchCandidatesCache.map((c) => ({
        ...c,
        apiKey: '',
        hasKey: Boolean(c.apiKey?.trim())
      }))
    }
  })
  // 界面回传的是脱敏 Key：视觉模型不在 profiles 里，要单独按 vision 配置回填
  const restoreTestProfile = async (
    profile: ModelSettingsState['profiles'][number]
  ): Promise<ModelProviderProfile> => {
    let target = profile
    if (profile.ccUid && (!profile.apiKey || isMaskedKey(profile.apiKey))) {
      const key = await resolveCcSwitchKey(profile.ccUid)
      if (key) target = { ...profile, apiKey: key }
    }
    const savedSettings = store.getModelSettings()
    const savedSource =
      profile.id === 'vision'
        ? savedSettings.vision
        : savedSettings.profiles.find((p) => p.id === profile.id)
    return restoreSecrets(target, savedSource)
  }
  ipcMain.handle(
    IPC_CHANNELS.ModelsTestConnection,
    async (_e, profile: ModelSettingsState['profiles'][number]) =>
      testModelProfileConnection(await restoreTestProfile(profile))
  )
  ipcMain.handle(
    IPC_CHANNELS.ModelsTestVision,
    async (_e, profile: ModelSettingsState['profiles'][number]) =>
      testVisionProfileConnection(await restoreTestProfile(profile))
  )
  ipcMain.handle(
    IPC_CHANNELS.ModelsTestImageChannel,
    (_e, channel: ImageGenChannel, level: ImageChannelTestLevel) => {
      const saved = store.getModelSettings().imageGen as { channels?: ImageGenChannel[]; apiKey?: string } | undefined
      const savedChannel = saved?.channels?.find((c) => c.id === channel.id) ?? { apiKey: saved?.apiKey ?? '' }
      return testImageChannelConnection(restoreSecrets(channel, savedChannel), level)
    }
  )
  ipcMain.handle(
    IPC_CHANNELS.ModelsFetchModelList,
    async (
      _e,
      payload: {
        id?: string
        ccUid?: string
        baseUrl: string
        apiKey: string
        protocol?: 'openai' | 'anthropic'
        authStyle?: import('@shared/protocol').AnthropicAuthStyle
        source?: 'llm' | 'image'
      }
    ) => {
      let apiKey = payload.apiKey ?? ''
      if (payload.ccUid && (!apiKey || isMaskedKey(apiKey))) {
        const key = await resolveCcSwitchKey(payload.ccUid)
        if (key) apiKey = key
      }
      if (!apiKey || isMaskedKey(apiKey)) {
        const savedSettings = store.getModelSettings()
        if (payload.source === 'image') {
          const img = savedSettings.imageGen as { channels?: ImageGenChannel[]; apiKey?: string } | undefined
          const ch = payload.id ? img?.channels?.find((c) => c.id === payload.id) : undefined
          apiKey = ch?.apiKey || img?.apiKey || apiKey
        } else if (payload.id) {
          const prof = savedSettings.profiles.find((p) => p.id === payload.id)
          if (prof?.apiKey) apiKey = prof.apiKey
        }
      }
      return fetchChannelModels({
        baseUrl: payload.baseUrl,
        apiKey,
        protocol: payload.protocol,
        authStyle: payload.authStyle
      })
    }
  )
  ipcMain.handle(IPC_CHANNELS.ModelsGetClipModelStatus, (_e, modelDir: string) =>
    getClipModelStatus(
      assertAuthorizedModelFolder(modelDir, store.getModelSettings().inspiration?.clipModelDir)
    )
  )
  ipcMain.handle(IPC_CHANNELS.ModelsDownloadClipModel, (e, modelDir: string) =>
    downloadClipModel(
      assertAuthorizedModelFolder(modelDir, store.getModelSettings().inspiration?.clipModelDir),
      (p) => {
        if (!e.sender.isDestroyed()) {
          e.sender.send(IPC_CHANNELS.ModelsClipModelDownloadProgress, p)
        }
      }
    )
  )
  ipcMain.handle(
    IPC_CHANNELS.ModelsRebuildInspirationIndex,
    (e, payload: { folder: string; clipModelDir?: string }) =>
      rebuildInspirationIndex({
        folder: assertAuthorizedModelFolder(
          payload.folder,
          store.getModelSettings().inspiration?.folderPath
        ),
        clipModelDir: payload.clipModelDir
          ? assertAuthorizedModelFolder(
              payload.clipModelDir,
              store.getModelSettings().inspiration?.clipModelDir
            )
          : undefined,
        onProgress: (p) => {
          if (!e.sender.isDestroyed()) {
            e.sender.send(IPC_CHANNELS.ModelsInspirationRebuildProgress, p)
          }
        }
      })
  )

  // updateService 在 whenReady 里先于本函数创建，这里只是防御
  const updateFallback = (): UpdateState => ({ status: 'disabled', currentVersion: app.getVersion() })
  ipcMain.handle(IPC_CHANNELS.UpdatesGetState, () => updateService?.getState() ?? updateFallback())
  ipcMain.handle(IPC_CHANNELS.UpdatesCheck, () => updateService?.check() ?? updateFallback())
  ipcMain.handle(IPC_CHANNELS.UpdatesDownload, () => updateService?.download() ?? updateFallback())
  ipcMain.handle(IPC_CHANNELS.UpdatesInstall, () => {
    updateService?.install()
  })

  ipcMain.handle(IPC_CHANNELS.AgentGetPermissionMode, () => store.getPermissionMode())
  ipcMain.handle(IPC_CHANNELS.AgentSetPermissionMode, (_e, mode: PermissionMode) => {
    const saved = store.setPermissionMode(mode)
    runtimeHost.send({ type: 'set_permission_mode', permissionMode: saved })
    return saved
  })

  ipcMain.handle(IPC_CHANNELS.ProjectsList, () => store.listProjects())
  ipcMain.handle(IPC_CHANNELS.ProjectsCreate, (_e, payload: { name: string; folderPath: string }) => {
    const picked = isApprovedPickedFolder(payload.folderPath)
    const registered = workspaceRoots().some((root) => isPathWithinRoot(root, payload.folderPath))
    if (!picked && !registered) throw new Error('项目文件夹必须由系统文件夹选择器选中')
    return store.createProject(payload.name, resolve(payload.folderPath))
  })
  ipcMain.handle(IPC_CHANNELS.ProjectsDelete, (_e, projectId: string) => {
    store.deleteProject(requireKnownProjectId(projectId))
  })
  ipcMain.handle(IPC_CHANNELS.ProjectsReadMemory, (_e, projectId: string) =>
    store.readProjectMemory(requireKnownProjectId(projectId))
  )
  ipcMain.handle(IPC_CHANNELS.ProjectsReadCharter, (_e, rootDir: string) => {
    const root = assertWorkspaceRoot(rootDir)
    assertWorkspacePath(join(root, 'DESIGN-AGENT.md'), root)
    return store.readCharter(root)
  })
  ipcMain.handle(IPC_CHANNELS.ProjectsSaveCharter, (_e, payload: { rootDir: string; content: string }) => {
    const root = assertWorkspaceRoot(payload.rootDir)
    assertWorkspacePath(join(root, 'DESIGN-AGENT.md'), root)
    store.saveCharter(root, payload.content)
  })
  ipcMain.handle(IPC_CHANNELS.ProjectsRename, (_e, payload: { projectId: string; name: string }) =>
    store.renameProject(requireKnownProjectId(payload.projectId), payload.name)
  )
  ipcMain.handle(IPC_CHANNELS.ProjectsReadMeta, (_e, projectId: string) =>
    store.readProjectMeta(requireKnownProjectId(projectId))
  )
  ipcMain.handle(
    IPC_CHANNELS.ProjectsUpdateMeta,
    (_e, payload: { projectId: string; meta: ProjectMeta }) =>
      store.updateProjectMeta(requireKnownProjectId(payload.projectId), payload.meta)
  )
  ipcMain.handle(IPC_CHANNELS.ProjectsReadProfile, (_e, projectId: string) =>
    store.readProjectProfile(requireKnownProjectId(projectId))
  )
  ipcMain.handle(IPC_CHANNELS.ProjectsRecentDeliverables, (_e, projectId: string) =>
    store.projectRecentDeliverables(requireKnownProjectId(projectId))
  )
  ipcMain.handle(
    IPC_CHANNELS.ProjectsSaveProfile,
    (_e, payload: { projectId: string; profile: ProjectProfile }) => {
      const id = requireKnownProjectId(payload.projectId)
      const profile = payload.profile
      if (!profile || typeof profile !== 'object' || Array.isArray(profile)) {
        throw new Error('项目档案格式不合法')
      }
      if (JSON.stringify(profile).length > 2 * 1024 * 1024) throw new Error('项目档案超过 2MB')
      return store.saveProjectProfile(id, profile)
    }
  )
  ipcMain.handle(IPC_CHANNELS.SettingsGetGeneral, () => store.getGeneralSettings())
  ipcMain.handle(IPC_CHANNELS.SettingsSaveGeneral, (_e, next: AppGeneralSettings) => {
    const saved = store.saveGeneralSettings(next)
    const bg = resolveWindowBg(saved.themeMode)
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.setBackgroundColor(bg)
    }
    applyEyedropperShortcutSetting()
    return saved
  })
  ipcMain.handle(IPC_CHANNELS.RecentFilesList, () => store.listRecentFiles())
  ipcMain.handle(IPC_CHANNELS.RecentFilesRemove, (_e, targetPath: string) =>
    store.removeRecentFile(targetPath)
  )
  ipcMain.on(IPC_CHANNELS.WindowMinimize, () => mainWindow?.minimize())
  ipcMain.on(IPC_CHANNELS.WindowMaximizeToggle, () => {
    if (!mainWindow) return
    if (mainWindow.isMaximized()) mainWindow.unmaximize()
    else mainWindow.maximize()
  })
  ipcMain.on(IPC_CHANNELS.WindowClose, () => mainWindow?.close())
  ipcMain.handle(IPC_CHANNELS.WindowIsMaximized, () => mainWindow?.isMaximized() ?? false)
  ipcMain.handle(IPC_CHANNELS.TasksRename, (_e, payload: { threadId: string; title: string }) => {
    store.updateTaskTitle(requireKnownTask(payload.threadId).id, payload.title)
    return store.listTasks()
  })

  ipcMain.handle(IPC_CHANNELS.TasksList, () => store.listTasks())
  ipcMain.handle(IPC_CHANNELS.TasksSnapshots, () => store.listTaskSnapshots())
  ipcMain.handle(
    IPC_CHANNELS.TasksCreate,
    (_e, payload: { title?: string; projectId?: string | null; rootDir?: string }) => {
      if (payload.rootDir) assertWorkspaceRoot(payload.rootDir)
      return store.createTask({ ...payload, projectId: assertKnownProjectId(payload.projectId) })
    }
  )
  ipcMain.handle(IPC_CHANNELS.TasksDelete, (_e, threadId: string) => {
    const id = requireKnownTask(threadId).id
    store.deleteTask(id)
    // 通知运行时释放该会话的上下文缓存（运行中则不打扰，退出后自然回收）
    if (runtimeHost.running) runtimeHost.send({ type: 'forget_thread', threadId: id })
  })
  ipcMain.handle(
    IPC_CHANNELS.TasksBranch,
    (_e, payload: { sourceTaskId: string; turnId: string }) => {
      const source = requireKnownTask(payload.sourceTaskId)
      const created = store.branchTask(source.id, payload.turnId)
      return created ?? null
    }
  )
  ipcMain.handle(IPC_CHANNELS.TasksReadTranscript, (_e, threadId: string) => {
    const task = requireKnownTask(threadId)
    return store.reconcileTranscriptOnRead(task.id, liveRuntimeThreads.has(task.id))
  })

  ipcMain.handle(IPC_CHANNELS.SkillsList, () =>
    discoverSkills(join(resolveResourcesDir(), 'skills'), join(app.getPath('userData'), 'skills-overlay'))
  )
  ipcMain.handle(
    IPC_CHANNELS.SkillsSyncState,
    (): SkillSyncStateInfo =>
      skillSyncService?.getState() ?? { status: 'disabled', updatedFiles: [], updatedSkills: [], skippedFiles: 0 }
  )
  ipcMain.handle(
    IPC_CHANNELS.SkillsSyncNow,
    (): Promise<SkillSyncStateInfo> =>
      skillSyncService?.syncNow() ??
      Promise.resolve({ status: 'disabled', updatedFiles: [], updatedSkills: [], skippedFiles: 0 })
  )
  ipcMain.handle(IPC_CHANNELS.DiagnosticsRecent, (_e, rootDir?: string) => {
    const root = rootDir?.trim() ? assertWorkspaceRoot(rootDir) : store.getDefaultWorkspaceRoot()
    return { rootDir: root, entries: readRecentDiagnostics(root) }
  })
  ipcMain.handle(IPC_CHANNELS.RegulationStats, () => store.getRegulationStats())
  ipcMain.handle(IPC_CHANNELS.RegulationClauseContext, (_e, cite?: string) => {
    const value = typeof cite === 'string' ? cite.trim() : ''
    if (!value) {
      return {
        ok: false,
        cite: '',
        standardNo: '',
        standardName: '',
        clauseId: '',
        current: null,
        before: [],
        after: [],
        error: '缺少条文标识'
      }
    }
    regulationClauseService ??= new RegulationClauseService(() =>
      store.resolveRegulationFolder()
    )
    return regulationClauseService.context(value)
  })
  ipcMain.handle(
    IPC_CHANNELS.RegulationCorpusStatus,
    () =>
      regulationCorpusService?.getStatus() ?? {
        folderPath: store.resolveRegulationFolder(),
        source: 'bundled' as const,
        fileCount: 0,
        chunkCount: 0
      }
  )
  ipcMain.handle(IPC_CHANNELS.RegulationCorpusCheck, (_e, manifestUrl?: string) =>
    regulationCorpusService
      ? regulationCorpusService.check(manifestUrl)
      : Promise.resolve({ ok: false, manifestUrl: '', hasUpdate: false, error: '语料服务未初始化' })
  )
  ipcMain.handle(IPC_CHANNELS.RegulationCorpusUpdate, (_e, manifestUrl?: string) =>
    regulationCorpusService
      ? regulationCorpusService.update(manifestUrl)
      : Promise.resolve({ ok: false, updatedFiles: 0, removedFiles: 0, error: '语料服务未初始化' })
  )

  ipcMain.handle(IPC_CHANNELS.MemoryGetGlobalPreferences, () => {
    const path = globalPreferencesPath()
    return { path, content: existsSync(path) ? readFileSync(path, 'utf8') : '' }
  })
  ipcMain.handle(IPC_CHANNELS.MemorySaveGlobalPreferences, (_e, content: string) => {
    if (typeof content !== 'string') throw new Error('全局偏好内容不合法')
    if (content.length > 200_000) throw new Error('全局偏好内容过长（上限 200KB）')
    const path = globalPreferencesPath()
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, content, 'utf8')
    return { ok: true }
  })

  ipcMain.handle(IPC_CHANNELS.PricingGetLibrary, () => readPriceLibraryStats())
  ipcMain.handle(
    IPC_CHANNELS.PricingImportLibrary,
    async (_e, meta?: PriceLibraryMetaInput): Promise<PriceLibraryImportResult> => {
      const picked = await dialog.showOpenDialog({
        title: '选择造价单价表（Excel 或 JSON）',
        filters: [{ name: '单价表（Excel / JSON）', extensions: ['xlsx', 'json'] }],
        properties: ['openFile']
      })
      const file = picked.filePaths[0]
      if (picked.canceled || !file) return { ok: false, canceled: true }
      return importPriceLibraryFile(file, priceLibraryPath(), meta)
    }
  )
  ipcMain.handle(IPC_CHANNELS.PricingOpenFolder, async () => {
    const file = priceLibraryPath()
    if (existsSync(file)) {
      shell.showItemInFolder(file)
      return
    }
    await shell.openPath(app.getPath('userData'))
  })

  ipcMain.handle(IPC_CHANNELS.McpListConnectors, (_e, force?: boolean) => mcpManager.listConnectors(Boolean(force)))
  ipcMain.handle(
    IPC_CHANNELS.McpSetEnabled,
    (_e, payload: { name: string; enabled: boolean }) =>
      mcpManager.setEnabled(payload.name, payload.enabled)
  )
  ipcMain.handle(IPC_CHANNELS.McpCheckConnection, async (_e, name: string) => {
    const spec = mcpManager.resolveServerSpec(name)
    if (!spec) return { ok: false, reason: '本地未找到该连接器服务包或宿主插件未安装' }
    return runtimeHost.checkMcpServer(spec)
  })
  ipcMain.handle(IPC_CHANNELS.McpInstallPlugin, (_e, name: string) =>
    mcpManager.installPlugin(name)
  )
  ipcMain.handle(IPC_CHANNELS.McpCheckUpdates, () => mcpManager.checkPackageUpdates())

  ipcMain.handle(IPC_CHANNELS.CadPreviewPrepare, (_e, filePath: string) =>
    cadService.prepare(assertAuthorizedReadPath(filePath))
  )
  ipcMain.handle(IPC_CHANNELS.ModelPreviewPrepare, (_e, filePath: string) =>
    modelService.prepare(assertAuthorizedReadPath(filePath))
  )

  ipcMain.handle(
    IPC_CHANNELS.AgentSaveAnnotatedImage,
    (_e, payload: { sourcePath: string; dataUrl: string; rootDir?: string }) => {
      payload.sourcePath = assertAuthorizedReadPath(payload.sourcePath)
      const m = /^data:image\/[a-zA-Z0-9+.-]+;base64,(.+)$/.exec(payload.dataUrl)
      if (!m) throw new Error('无效的图片 DataURL')
      const root = assertWorkspaceRoot(payload.rootDir || store.getDefaultWorkspaceRoot())
      const dir = resolvePathWithinRoot(root, join(root, 'annotations'))
      mkdirSync(dir, { recursive: true })
      const base = basename(payload.sourcePath, extname(payload.sourcePath))
      const outPath = resolvePathWithinRoot(root, join(dir, `${base}_annotated_${Date.now()}.png`))
      writeFileSync(outPath, Buffer.from(m[1], 'base64'))
      return outPath
    }
  )

  ipcMain.handle(IPC_CHANNELS.AgentPickFiles, async () => {
    if (!mainWindow) return []
    const res = await dialog.showOpenDialog(mainWindow, {
      title: '选择项目参考资料或图纸附件',
      properties: ['openFile', 'multiSelections'],
      filters: [
        {
          name: '设计资料与办公文件',
          extensions: [
            'dwg',
            'dxf',
            'skp',
            '3dm',
            'obj',
            'fbx',
            'glb',
            'gltf',
            'stl',
            'blend',
            'max',
            'png',
            'jpg',
            'jpeg',
            'webp',
            'pdf',
            'pptx',
            'docx',
            'xlsx',
            'xls',
            'csv',
            'html',
            'md',
            'txt',
            'json'
          ]
        },
        { name: '所有文件', extensions: ['*'] }
      ]
    })
    if (res.canceled) return []
    const imgExts = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp', '.svg'])
    const out: AgentAttachment[] = []
    for (const p of res.filePaths) {
      try {
        const st = statSync(p)
        if (!st.isFile()) continue
        pickedFiles.add(resolve(p))
        const ext = extname(p).toLowerCase()
        out.push({
          path: p,
          name: basename(p),
          kind: imgExts.has(ext) ? 'image' : 'file',
          size: st.size
        })
      } catch {
        // ignore unreadable
      }
    }
    return out
  })

  ipcMain.handle(
    IPC_CHANNELS.AgentPickFolder,
    async (_e, purpose?: 'project' | 'library' | 'model-settings') => {
      if (!mainWindow) return null
      const res = await dialog.showOpenDialog(mainWindow, {
        title: '选择本地文件夹',
        properties: ['openDirectory', 'createDirectory']
      })
      if (res.canceled || res.filePaths.length === 0) return null
      const selected = resolve(res.filePaths[0])
      if (purpose === 'project' || purpose === 'library') pickedFolders.add(selected)
      if (purpose === 'model-settings') pickedModelFolders.add(selected)
      return selected
    }
  )

  ipcMain.handle(IPC_CHANNELS.AgentAuthorizeDroppedFile, (_e, filePath: string) => {
    const candidate = resolve(filePath)
    if (!existsSync(candidate) || !statSync(candidate).isFile()) {
      throw new Error('拖放文件不存在或不是普通文件')
    }
    pickedFiles.add(candidate)
    return candidate
  })

  // ---------------- 图纸校准台（独立全屏模式） ----------------
  const resolveCalibrationRoot = (rootDir?: string): string => {
    if (rootDir?.trim()) return assertWorkspaceRoot(rootDir)
    const fallback = join(store.getWorkspacesDir(), '_calibration')
    mkdirSync(fallback, { recursive: true })
    return fallback
  }

  ipcMain.handle(IPC_CHANNELS.CalibrationPickFiles, async () => {
    if (!mainWindow) return []
    const res = await dialog.showOpenDialog(mainWindow, {
      title: '选择待校准的 CAD 图纸（支持多选）',
      properties: ['openFile', 'multiSelections'],
      filters: [
        { name: 'CAD 图纸 (DWG / DXF)', extensions: ['dwg', 'dxf'] },
        { name: '所有文件', extensions: ['*'] }
      ]
    })
    if (res.canceled) return []
    const out: Array<{ path: string; name: string }> = []
    for (const p of res.filePaths) {
      try {
        if (!statSync(p).isFile()) continue
        const resolved = resolve(p)
        pickedFiles.add(resolved)
        out.push({ path: resolved, name: basename(resolved) })
      } catch {
        // ignore unreadable
      }
    }
    return out
  })

  ipcMain.handle(
    IPC_CHANNELS.CalibrationInspect,
    async (_e, payload: { filePath: string; rootDir?: string }) => {
      const target = assertAuthorizedReadPath(payload.filePath)
      const workRoot = resolveCalibrationRoot(payload.rootDir)
      return calibrationService.inspect(target, workRoot)
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.CalibrationLayerPreview,
    async (_e, payload: { filePath: string; frame?: string; rootDir?: string }) => {
      const target = assertAuthorizedReadPath(payload.filePath)
      const workRoot = resolveCalibrationRoot(payload.rootDir)
      return calibrationService.layerPreview(target, payload.frame, workRoot)
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.CalibrationLayerVectors,
    async (_e, payload: { filePath: string; frame?: string; layer: string; rootDir?: string }) => {
      const target = assertAuthorizedReadPath(payload.filePath)
      const workRoot = resolveCalibrationRoot(payload.rootDir)
      return calibrationService.layerVectors(target, payload.frame, payload.layer, workRoot)
    }
  )

  ipcMain.handle(IPC_CHANNELS.CalibrationListTemplates, () => calibrationService.listTemplates())

  ipcMain.handle(
    IPC_CHANNELS.CalibrationSaveTemplate,
    (_e, template: { id?: string; name: string; description?: string; roles: Record<string, string> }) =>
      calibrationService.saveTemplate(template)
  )

  ipcMain.handle(IPC_CHANNELS.CalibrationDeleteTemplate, (_e, id: string) =>
    calibrationService.deleteTemplate(id)
  )

  ipcMain.handle(
    IPC_CHANNELS.CalibrationBuild,
    async (_e, payload: import('@shared/ipc').CalibrationBuildPayload) => {
      const workRoot = resolveCalibrationRoot(payload.rootDir)
      const checkedPayload = {
        ...payload,
        planEntries: (payload.planEntries ?? []).map((e) => ({ ...e, file: assertAuthorizedReadPath(e.file) })),
        elevEntries: (payload.elevEntries ?? []).map((e) => ({ ...e, file: assertAuthorizedReadPath(e.file) }))
      }
      return calibrationService.build(checkedPayload, workRoot)
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.CalibrationApplyDecisions,
    async (
      _e,
      payload: { outputPath: string; decisions: import('@shared/ipc').CalibrationDecisionPayload }
    ) => {
      const target = assertWritableWorkspacePath(payload.outputPath)
      return calibrationService.applyDecisions(target, payload.decisions, dirname(dirname(target)))
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.CalibrationReviseFloor,
    async (
      _e,
      payload: { planPath: string; buildingPath?: string; level?: number; editedPlan: Record<string, unknown> }
    ) => {
      const target = assertWritableWorkspacePath(payload.planPath)
      const bPath = payload.buildingPath ? assertWritableWorkspacePath(payload.buildingPath) : undefined
      return calibrationService.reviseFloor(
        { ...payload, planPath: target, buildingPath: bPath },
        dirname(dirname(target))
      )
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.CalibrationReextractFloor,
    async (
      _e,
      payload: { planPath: string; buildingPath?: string; level?: number; layers: Record<string, string[]> }
    ) => {
      const target = assertWritableWorkspacePath(payload.planPath)
      const bPath = payload.buildingPath ? assertWritableWorkspacePath(payload.buildingPath) : undefined
      return calibrationService.reextractFloor(
        { ...payload, planPath: target, buildingPath: bPath },
        dirname(dirname(target))
      )
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.CalibrationExportDxf,
    async (_e, payload: { outputPath: string; levels?: string }) => {
      const target = assertWritableWorkspacePath(payload.outputPath)
      return calibrationService.exportDxf(target, dirname(dirname(target)), payload.levels)
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.CalibrationExportGlb,
    async (_e, payload: { sourcePath: string }) => {
      const source = assertWritableWorkspacePath(payload.sourcePath)
      return calibrationService.exportGlb(source, dirname(dirname(source)))
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.FilesListWorkspace,
    (_e, payload: { dirPath: string; rootDir: string }): WorkspaceEntry[] => {
      const root = assertWorkspaceRoot(payload?.rootDir)
      const dirPath = resolvePathWithinRoot(root, payload?.dirPath)
      if (!existsSync(dirPath)) return []
      try {
        const entries = readdirSync(dirPath, { withFileTypes: true })
        return entries
          .filter((item) => !item.isSymbolicLink() && item.name !== 'node_modules' && item.name !== '.git')
          .map((item) => {
            const full = join(dirPath, item.name)
            let size = 0
            let updatedAt = 0
            try {
              const st = statSync(full)
              size = st.size
              updatedAt = st.mtimeMs
            } catch {
              // ignore
            }
            return {
              name: item.name,
              path: full,
              isDirectory: item.isDirectory(),
              size,
              updatedAt
            }
          })
          .sort((a, b) => {
            if (a.isDirectory !== b.isDirectory) return a.isDirectory ? -1 : 1
            return a.name.localeCompare(b.name, 'zh-CN')
          })
      } catch {
        return []
      }
    }
  )

  ipcMain.handle(IPC_CHANNELS.FilesListLibrary, () => store.scanLocalLibrary())

  ipcMain.handle(IPC_CHANNELS.FilesAddLibraryFolder, (_e, folderPath: string) => {
    const alreadyAdded = store.getLibraryFolders().some((folder) => samePath(folder, folderPath))
    if (!isApprovedPickedFolder(folderPath) && !alreadyAdded) {
      throw new Error('文件库目录必须由系统文件夹选择器选中')
    }
    return store.addLibraryFolder(resolve(folderPath))
  })

  ipcMain.handle(IPC_CHANNELS.FilesRemoveLibraryFolder, (_e, folderPath: string) => {
    if (!store.getLibraryFolders().some((folder) => samePath(folder, folderPath))) {
      throw new Error('只能移除已添加到文件库的文件夹')
    }
    return store.removeLibraryFolder(folderPath)
  })

  ipcMain.handle(IPC_CHANNELS.FilesReadThumb, (_e, filePath: string) => {
    try {
      filePath = assertAuthorizedReadPath(filePath)
      if (!filePath || !existsSync(filePath)) return { ok: false, error: '文件不存在' }
      const st = statSync(filePath)
      const ext = extname(filePath).toLowerCase()
      if (ext === '.svg' && st.size <= 2 * 1024 * 1024) {
        const b64 = readFileSync(filePath).toString('base64')
        return { ok: true, dataUrl: `data:image/svg+xml;base64,${b64}` }
      }
      const img = nativeImage.createFromPath(filePath)
      if (!img.isEmpty()) {
        const { width, height } = img.getSize()
        const resized = width > 720 ? img.resize({ width: 720, quality: 'good' }) : img
        if (ext === '.png' || ext === '.webp' || ext === '.gif') {
          return {
            ok: true,
            width,
            height,
            dataUrl: `data:image/png;base64,${resized.toPNG().toString('base64')}`
          }
        }
        return {
          ok: true,
          width,
          height,
          dataUrl: `data:image/jpeg;base64,${resized.toJPEG(85).toString('base64')}`
        }
      }
      const fallbackMimes: Record<string, string> = {
        '.png': 'image/png',
        '.jpg': 'image/jpeg',
        '.jpeg': 'image/jpeg',
        '.webp': 'image/webp',
        '.gif': 'image/gif',
        '.bmp': 'image/bmp'
      }
      if (fallbackMimes[ext] && st.size <= 20 * 1024 * 1024) {
        return {
          ok: true,
          dataUrl: `data:${fallbackMimes[ext]};base64,${readFileSync(filePath).toString('base64')}`
        }
      }
      return { ok: false, error: '不支持缩略图解码' }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  })

  ipcMain.handle(IPC_CHANNELS.FilesReadPreview, (_e, filePath: string) => {
    filePath = assertAuthorizedReadPath(filePath)
    if (!existsSync(filePath)) throw new Error('文件不存在')
    const st = statSync(filePath)
    const ext = extname(filePath).toLowerCase()
    const imgMimes: Record<string, string> = {
      '.png': 'image/png',
      '.jpg': 'image/jpeg',
      '.jpeg': 'image/jpeg',
      '.webp': 'image/webp',
      '.gif': 'image/gif',
      '.svg': 'image/svg+xml',
      '.bmp': 'image/bmp'
    }
    if (imgMimes[ext] && st.size <= 20 * 1024 * 1024) {
      const base64 = readFileSync(filePath).toString('base64')
      return {
        kind: 'image' as const,
        mime: imgMimes[ext],
        content: `data:${imgMimes[ext]};base64,${base64}`,
        size: st.size
      }
    }
    const textExts = new Set([
      '.md',
      '.txt',
      '.json',
      '.py',
      '.rb',
      '.ms',
      '.js',
      '.ts',
      '.tsx',
      '.css',
      '.html',
      '.htm',
      '.csv',
      '.tsv',
      '.yaml',
      '.yml',
      '.xml'
    ])
    if (textExts.has(ext) && st.size <= 2 * 1024 * 1024) {
      return {
        kind: 'text' as const,
        content: readFileSync(filePath, 'utf8'),
        size: st.size
      }
    }
    return { kind: 'binary' as const, size: st.size }
  })

  ipcMain.handle(IPC_CHANNELS.FilesReadBytes, (_e, filePath: string) => {
    try {
      filePath = assertAuthorizedReadPath(filePath)
      if (!existsSync(filePath)) return { ok: false, error: '文件不存在' }
      const st = statSync(filePath)
      if (st.size > 40 * 1024 * 1024) {
        return { ok: false, error: `文件较大 (${Math.round(st.size / 1024 / 1024)}MB)，超出面板内预览上限 40MB` }
      }
      const bytes = readFileSync(filePath)
      return { ok: true, base64: bytes.toString('base64'), size: st.size }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  })

  ipcMain.handle(IPC_CHANNELS.ShellOpenPath, (_e, targetPath: string) => {
    const pluginDir = mcpManager.resolveAllowedPluginDirForOpen(targetPath)
    if (pluginDir) {
      return shell.openPath(pluginDir)
    }
    const authorized = assertAuthorizedReadPath(targetPath)
    // S2：可执行文件与脚本不直接运行（否则会绕过 execute 的审批），改为在资源管理器中定位
    if (BLOCKED_OPEN_EXTS.has(extname(authorized).toLowerCase())) {
      shell.showItemInFolder(authorized)
      return '出于安全考虑，可执行文件和脚本不会被直接打开，已在资源管理器中定位该文件。'
    }
    return shell.openPath(authorized)
  })
  ipcMain.handle(IPC_CHANNELS.ShellShowItemInFolder, (_e, targetPath: string) => {
    shell.showItemInFolder(assertAuthorizedReadPath(targetPath))
  })

  ipcMain.handle(IPC_CHANNELS.EyedropperOpen, () => openEyedropper())
  ipcMain.handle(IPC_CHANNELS.EyedropperCapture, () => eyedropperCapture)
  ipcMain.handle(IPC_CHANNELS.EyedropperPick, (_e, hex: string) => {
    const ok = typeof hex === 'string' && /^#[0-9a-f]{6}$/i.test(hex)
    if (ok) clipboard.writeText(hex.toUpperCase())
    closeEyedropper()
    mainWindow?.focus()
    return { ok }
  })
  ipcMain.handle(IPC_CHANNELS.EyedropperCancel, () => {
    closeEyedropper()
    mainWindow?.focus()
  })
  ipcMain.handle(IPC_CHANNELS.EyedropperShortcutStatus, () => ({
    accelerator: EYEDROPPER_ACCELERATOR,
    enabled: store.getGeneralSettings().eyedropperShortcutEnabled,
    registered: eyedropperShortcutRegistered,
    error: eyedropperShortcutError
  }))

  ipcMain.handle(
    IPC_CHANNELS.CanvasExportPng,
    async (
      _e,
      payload: { rect: { x: number; y: number; width: number; height: number }; suggestedName?: string }
    ) => {
      if (!mainWindow || mainWindow.isDestroyed()) return { ok: false, error: '窗口不可用' }
      const rect = payload?.rect
      if (
        !rect ||
        ![rect.x, rect.y, rect.width, rect.height].every((value) => Number.isFinite(value))
      ) {
        return { ok: false, error: '导出区域不合法' }
      }
      const [contentWidth, contentHeight] = mainWindow.getContentSize()
      const x = Math.max(0, Math.min(Math.round(rect.x), contentWidth - 1))
      const y = Math.max(0, Math.min(Math.round(rect.y), contentHeight - 1))
      const width = Math.max(1, Math.min(Math.round(rect.width), contentWidth - x))
      const height = Math.max(1, Math.min(Math.round(rect.height), contentHeight - y))
      const { canceled, filePath } = await dialog.showSaveDialog(mainWindow, {
        defaultPath: payload.suggestedName || 'AI画布.png',
        filters: [{ name: 'PNG 图片', extensions: ['png'] }]
      })
      if (canceled || !filePath) return { ok: false, canceled: true }
      const image = await mainWindow.webContents.capturePage({ x, y, width, height })
      writeFileSync(filePath, image.toPNG())
      return { ok: true, savedPath: filePath }
    }
  )

  const resolveCanvasFilePath = (scope: 'task' | 'global', rootDir?: string): string => {
    if (scope === 'task' && rootDir?.trim()) {
      const root = assertWorkspaceRoot(rootDir)
      return resolvePathWithinRoot(root, join(root, '.design-agent', 'canvas.json'))
    }
    return join(app.getPath('userData'), 'canvas', 'global.json')
  }

  ipcMain.handle(
    IPC_CHANNELS.CanvasLoad,
    (_e, payload: { scope: 'task' | 'global'; rootDir?: string }) => {
      try {
        const storagePath = resolveCanvasFilePath(payload.scope, payload.rootDir)
        if (!existsSync(storagePath)) return { ok: true, storagePath }
        if (statSync(storagePath).size > 8 * 1024 * 1024) {
          return { ok: false, error: '画布文件超过 8MB，已忽略' }
        }
        return { ok: true, raw: readFileSync(storagePath, 'utf8'), storagePath }
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) }
      }
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.CanvasSave,
    (_e, payload: { scope: 'task' | 'global'; rootDir?: string; raw: string }) => {
      try {
        if (typeof payload.raw !== 'string' || payload.raw.length > 8 * 1024 * 1024) {
          return { ok: false, error: '画布数据超出限制' }
        }
        const storagePath = resolveCanvasFilePath(payload.scope, payload.rootDir)
        mkdirSync(dirname(storagePath), { recursive: true })
        const tmpPath = `${storagePath}.${process.pid}.${Date.now()}.tmp`
        try {
          writeFileSync(tmpPath, payload.raw, 'utf8')
          renameSync(tmpPath, storagePath)
        } catch (writeErr) {
          try {
            rmSync(tmpPath, { force: true })
          } catch {
            // ignore cleanup failure
          }
          throw writeErr
        }
        return { ok: true, storagePath }
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) }
      }
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.CanvasImportAsset,
    (_e, payload: { sourcePath: string; scope: 'task' | 'global'; rootDir?: string }) => {
      try {
        const authorized = assertAuthorizedReadPath(payload.sourcePath)
        if (!existsSync(authorized)) return { ok: false, error: '源文件不存在' }
        const globalAssetsDir = join(app.getPath('userData'), 'canvas', 'assets')
        const persistentRoots = [
          ...workspaceRoots(),
          ...store.getLibraryFolders(),
          globalAssetsDir
        ]
        if (persistentRoots.some((root) => isPathWithinRoot(root, authorized))) {
          return { ok: true, path: authorized, copied: false }
        }
        const st = statSync(authorized)
        if (st.size > 40 * 1024 * 1024) {
          return { ok: false, error: '文件超过 40MB，请先把它放进当前工作区再添加到画布' }
        }
        const targetDir =
          payload.scope === 'task' && payload.rootDir?.trim()
            ? resolvePathWithinRoot(
                assertWorkspaceRoot(payload.rootDir),
                join(assertWorkspaceRoot(payload.rootDir), '.design-agent', 'canvas-assets')
              )
            : globalAssetsDir
        mkdirSync(targetDir, { recursive: true })
        const ext = extname(authorized)
        const stem = basename(authorized, ext).replace(/[<>:"/\\|?*]/g, '_').slice(0, 48) || 'asset'
        const targetPath = join(targetDir, `${stem}_${randomUUID().slice(0, 8)}${ext}`)
        copyFileSync(authorized, targetPath)
        return { ok: true, path: targetPath, copied: true }
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) }
      }
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.CanvasSavePngData,
    async (_e, payload: { dataUrl: string; suggestedName?: string }) => {
      try {
        if (!mainWindow || mainWindow.isDestroyed()) return { ok: false, error: '窗口不可用' }
        const match = /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/.exec(payload?.dataUrl ?? '')
        if (!match) return { ok: false, error: '无效的 PNG 图像数据' }
        const { canceled, filePath } = await dialog.showSaveDialog(mainWindow, {
          defaultPath: payload.suggestedName || 'AI画布_高清.png',
          filters: [{ name: 'PNG 图片', extensions: ['png'] }]
        })
        if (canceled || !filePath) return { ok: false, canceled: true }
        writeFileSync(filePath, Buffer.from(match[1], 'base64'))
        return { ok: true, savedPath: filePath }
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) }
      }
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.AgentWriteTempImage,
    (_e, payload: { base64: string; name?: string; rootDir?: string }): AgentAttachment => {
      const root = assertWorkspaceRoot(payload.rootDir || store.getDefaultWorkspaceRoot())
      const dir = resolvePathWithinRoot(root, join(root, 'uploads'))
      mkdirSync(dir, { recursive: true })
      const safeName = (payload.name || `paste_${Date.now()}.png`).replace(/[<>:"/\\|?*]/g, '_')
      const target = resolvePathWithinRoot(root, join(dir, safeName))
      const buf = Buffer.from(payload.base64, 'base64')
      writeFileSync(target, buf)
      return { path: target, name: safeName, kind: 'image', size: buf.byteLength }
    }
  )

  ipcMain.handle(IPC_CHANNELS.FilesSaveAs, async (_e, filePath: string) => {
    try {
      filePath = assertAuthorizedReadPath(filePath)
      if (!existsSync(filePath)) return { ok: false, error: '源文件不存在' }
      if (!mainWindow) return { ok: false, error: '窗口不可用' }
      const res = await dialog.showSaveDialog(mainWindow, {
        title: '文件另存为',
        defaultPath: basename(filePath)
      })
      if (res.canceled || !res.filePath) return { ok: false, canceled: true }
      copyFileSync(filePath, res.filePath)
      pickedFiles.add(resolve(res.filePath))
      return { ok: true, savedPath: res.filePath }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  })

  ipcMain.handle(IPC_CHANNELS.ClipboardWriteImage, async (_e, filePath: string) => {
    try {
      filePath = assertAuthorizedReadPath(filePath)
      if (!existsSync(filePath)) return { ok: false, error: '图片不存在' }
      const img = nativeImage.createFromPath(filePath)
      if (img.isEmpty()) return { ok: false, error: '无法解析图片格式' }
      // Electron 45 起 clipboard 改为 W3C 风格的异步 API，旧的 writeImage 已移除
      const pngBuffer = img.toPNG()
      const png = pngBuffer.buffer.slice(
        pngBuffer.byteOffset,
        pngBuffer.byteOffset + pngBuffer.byteLength
      ) as ArrayBuffer
      await clipboard.write([new ClipboardItem({ 'image/png': new Blob([png], { type: 'image/png' }) })])
      return { ok: true }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  })

  ipcMain.handle(IPC_CHANNELS.PptWorkbenchApplyProposal, (_e, proposal: PptProposal) => {
    proposal.pptPath = assertWritableWorkspacePath(proposal.pptPath)
    return applyPptProposalToFile(proposal)
  })

  ipcMain.handle(
    IPC_CHANNELS.PptWorkbenchApplyEdits,
    (_e, payload: {
      pptPath: string
      operations: PptOperation[]
      operationId?: string
      expectedRevision?: number
    }) => {
      const pptPath = assertWritableWorkspacePath(payload?.pptPath ?? '')
      if (!Array.isArray(payload?.operations) || payload.operations.length === 0) {
        return { ok: false, appliedCount: 0, canUndo: false, error: '没有要应用的编辑' }
      }
      pptEditService ??= new PptEditService(join(app.getPath('userData'), 'ppt-undo'))
      return pptEditService.apply(pptPath, payload.operations, {
        operationId: payload.operationId,
        expectedRevision: payload.expectedRevision
      })
    }
  )

  ipcMain.handle(IPC_CHANNELS.PptWorkbenchUndo, (_e, pptPath: string) => {
    const target = assertWritableWorkspacePath(pptPath)
    pptEditService ??= new PptEditService(join(app.getPath('userData'), 'ppt-undo'))
    return pptEditService.undo(target)
  })

  ipcMain.handle(
    IPC_CHANNELS.FilesSaveText,
    (_e, payload: { filePath: string; content: string; rootDir?: string }) => {
      try {
        const filePath = assertWorkspacePath(payload.filePath, payload.rootDir)
        capturePreEditSnapshot({
          targetPath: filePath,
          rootDir: payload.rootDir,
          sourceTool: 'manual_edit',
          summary: '工作台编辑器手动保存'
        })
        writeFileSync(filePath, payload.content, 'utf8')
        return { ok: true }
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) }
      }
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.FilesListSnapshots,
    (_e, payload: { filePath: string; rootDir?: string }) => {
      try {
        const filePath = assertWorkspacePath(payload.filePath, payload.rootDir)
        return listFileSnapshots({ filePath, rootDir: payload.rootDir })
      } catch {
        // 只读预览（技能 / 规范库 / 文档库）不在工作区内，没有版本历史
        return []
      }
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.FilesRestoreSnapshot,
    (_e, payload: { filePath: string; snapshotId: string; rootDir?: string }) => {
      const filePath = assertWorkspacePath(payload.filePath, payload.rootDir)
      return restoreFileSnapshot({
        filePath,
        snapshotId: payload.snapshotId,
        rootDir: payload.rootDir
      })
    }
  )

  ipcMain.handle(IPC_CHANNELS.AgentSend, async (_e, payload: SendMessagePayload) => {
    const modelSettings = store.getModelSettings()
    const targetProfileId = payload.profileId || modelSettings.activeProfileId
    const modelProfile =
      modelSettings.profiles.find((p) => p.id === targetProfileId) ?? modelSettings.profiles[0]

    if (!modelProfile || !modelProfile.apiKey.trim()) {
      return {
        ok: false,
        error: '尚未配置模型 API Key，请在右下角「请配置模型」中选择已识别的配置，或打开设置填入 API Key。'
      }
    }

    let task = store.getTask(payload.threadId)
    if (!task) {
      if (!/^[a-zA-Z0-9_-]{1,128}$/.test(payload.threadId)) {
        return { ok: false, error: '任务标识不合法，无法创建本地对话文件' }
      }
      try {
        const rootDir = payload.rootDir ? assertWorkspaceRoot(payload.rootDir) : undefined
        task = store.createTask({
          id: payload.threadId,
          title: payload.text.slice(0, 28),
          projectId: assertKnownProjectId(payload.projectId) ?? null,
          rootDir
        })
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : '任务创建失败' }
      }
    }
    assertWorkspaceRoot(task.rootDir)

    let attachments: AgentAttachment[] | undefined
    let conversationRefs = payload.conversationRefs
    try {
      attachments = payload.attachments?.map((attachment) => {
        const path = assertAuthorizedReadPath(attachment.path)
        if (!existsSync(path) || !statSync(path).isFile()) {
          throw new Error(`附件不存在或不是普通文件：${path}`)
        }
        return { ...attachment, path }
      })
      conversationRefs = payload.conversationRefs?.map((reference) => {
        const candidate = resolve(reference.path)
        const transcriptPath = store
          .listTasks()
          .map((knownTask) => store.getTranscriptPath(knownTask.id))
          .find((knownPath) => samePath(knownPath, candidate))
        if (
          !transcriptPath ||
          !isPathWithinRoot(store.getWorkspacesDir(), transcriptPath) ||
          !existsSync(transcriptPath) ||
          !statSync(transcriptPath).isFile()
        ) {
          throw new Error(`历史对话引用未通过授权校验：${candidate}`)
        }
        return { ...reference, path: transcriptPath }
      })
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : '附件路径未通过访问校验'
      }
    }

    let enabledMcpSpecs: RuntimeMcpServerSpec[] = []
    try {
      enabledMcpSpecs = await mcpManager.getEnabledSpecsWithHostState()
    } catch {
      // 连接器配置读取失败不应阻断发送，按「本轮无连接器」继续
    }
    if (attachments && attachments.length > 0) {
      store.addRecentFiles(
        attachments.map((a) => ({
          path: a.path,
          name: a.name,
          kind: a.kind,
          size: a.size
        }))
      )
    }
    const selectedMcpList =
      payload.mcp && payload.mcp.length > 0
        ? payload.mcp
        : enabledMcpSpecs.map((s) => ({ name: s.name, label: s.label }))

    const requestId = randomUUID()
    store.appendUserTurn({
      threadId: task.id,
      requestId,
      text: payload.text,
      attachments,
      annotations: payload.annotations,
      conversationRefs,
      mcp: selectedMcpList,
      sceneParam: payload.sceneParam
    })

    liveRuntimeThreads.add(task.id)
    liveRequestIds.set(task.id, requestId)
    threadModelChoice.set(task.id, { profileId: modelProfile.id, thinking: payload.thinking })
    runtimeHost.send({
      type: 'chat',
      requestId,
      threadId: task.id,
      text: payload.text,
      rootDir: task.rootDir,
      projectId: task.projectId,
      filelist: attachments?.map((a) => ({
        path: a.path,
        name: a.name,
        type: a.kind,
        size: a.size,
      role: a.role
      })),
      annotations: payload.annotations,
      conversationRefs,
      pptSelection: payload.pptSelection,
      transcriptPath: store.getTranscriptPath(task.id),
      sceneParam: payload.sceneParam,
      mcp: selectedMcpList,
      mcpServers: enabledMcpSpecs,
      thinking: payload.thinking,
      permissionMode: store.getPermissionMode(),
      modelProfile,
      imageGenConfig: modelSettings.imageGen,
      visionConfig: modelSettings.vision,
      regulationFolder: store.resolveRegulationFolder(),
      documentFolder: modelSettings.documents?.folderPath,
      inspirationFolder: modelSettings.inspiration?.folderPath,
      clipModelDir: modelSettings.inspiration?.clipModelDir,
      webSearchConfig: modelSettings.webSearch,
      profile: payload.profile ?? 'ai-scheme-v1'
    })

    return { ok: true, requestId }
  })

  const dispatchSuspendedResume = async (
    threadId: string,
    resolution: Extract<RuntimeInbound, { type: 'resume_suspended_turn' }>['resolution']
  ): Promise<void> => {
    const task = store.getTask(threadId)
    if (!task) return
    const transcript = store.readTranscript(threadId)
    const lastAssistant = [...transcript].reverse().find((t) => t.role === 'assistant')
    const requestId = lastAssistant?.requestId || randomUUID()

    const modelSettings = store.getModelSettings()
    const previousChoice = threadModelChoice.get(threadId)
    const modelProfile =
      (previousChoice && modelSettings.profiles.find((p) => p.id === previousChoice.profileId)) ??
      modelSettings.profiles.find((p) => p.id === modelSettings.activeProfileId) ??
      modelSettings.profiles[0]

    if (!modelProfile || !modelProfile.apiKey.trim()) {
      const errEvent: RuntimeOutbound = {
        type: 'error',
        requestId,
        threadId,
        kind: 'preflight',
        message: 'Missing API Key on resume',
        userMessage: '尚未配置大模型 API Key，请先点击左下角「设置」填入 Key 后重试。'
      }
      store.applyRuntimeEventToTranscript(errEvent)
      mainWindow?.webContents.send(IPC_CHANNELS.AgentEvent, errEvent)
      return
    }

    let enabledMcpSpecs: RuntimeMcpServerSpec[] = []
    try {
      enabledMcpSpecs = await mcpManager.getEnabledSpecsWithHostState()
    } catch {
      // 连接器配置读取失败不应阻断发送，按「本轮无连接器」继续
    }
    store.clearPendingInteraction(threadId)
    liveRuntimeThreads.add(threadId)
    liveRequestIds.set(threadId, requestId)
    runtimeHost.send({
      type: 'resume_suspended_turn',
      requestId,
      threadId: task.id,
      rootDir: task.rootDir,
      projectId: task.projectId,
      transcriptPath: store.getTranscriptPath(task.id),
      mcpServers: enabledMcpSpecs,
      thinking: previousChoice?.thinking ?? true,
      permissionMode: store.getPermissionMode(),
      modelProfile,
      imageGenConfig: modelSettings.imageGen,
      visionConfig: modelSettings.vision,
      regulationFolder: store.resolveRegulationFolder(),
      documentFolder: modelSettings.documents?.folderPath,
      inspirationFolder: modelSettings.inspiration?.folderPath,
      clipModelDir: modelSettings.inspiration?.clipModelDir,
      webSearchConfig: modelSettings.webSearch,
      profile: 'ai-scheme-v1',
      resolution
    })
  }

  ipcMain.handle(
    IPC_CHANNELS.AgentResume,
    (_e, payload: { threadId: string; decision: AgentDecision }) => {
      const task = requireKnownTask(payload.threadId)
      assertWorkspaceRoot(task.rootDir)
      // R10：「全部允许」只对当前这一轮生效（由 runtime 按轮处理），不再改写全局权限设置
      if (!liveRuntimeThreads.has(payload.threadId)) {
        void dispatchSuspendedResume(payload.threadId, { kind: 'interrupt', decision: payload.decision })
        return
      }
      store.clearPendingInteraction(payload.threadId)
      runtimeHost.send({
        type: 'resume',
        requestId: randomUUID(),
        threadId: payload.threadId,
        decision: payload.decision
      })
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.AgentUserAnswer,
    (_e, payload: { threadId: string; answers: AskAnswer[] }) => {
      const task = requireKnownTask(payload.threadId)
      assertWorkspaceRoot(task.rootDir)
      if (!liveRuntimeThreads.has(payload.threadId)) {
        void dispatchSuspendedResume(payload.threadId, { kind: 'ask_user', answers: payload.answers })
        return
      }
      store.clearPendingInteraction(payload.threadId)
      runtimeHost.send({
        type: 'user_answer',
        requestId: randomUUID(),
        threadId: payload.threadId,
        answers: payload.answers
      })
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.AgentImageEditAnswer,
    (_e, payload: { threadId: string; id: string; answer: ImageEditAnswer }) => {
      const task = requireKnownTask(payload.threadId)
      assertWorkspaceRoot(task.rootDir)
      const answer: ImageEditAnswer = payload.answer.action === 'confirm'
        ? { ...payload.answer, imagePath: assertWorkspacePath(payload.answer.imagePath, task.rootDir) }
        : payload.answer
      if (!liveRuntimeThreads.has(payload.threadId)) {
        void dispatchSuspendedResume(payload.threadId, {
          kind: 'ask_image_edit',
          id: payload.id,
          answer
        })
        return
      }
      store.clearPendingInteraction(payload.threadId)
      runtimeHost.send({
        type: 'image_edit_answer',
        requestId: randomUUID(),
        threadId: payload.threadId,
        id: payload.id,
        answer
      })
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.AgentPlanReviewAnswer,
    (_e, payload: { threadId: string; id: string; answer: PlanReviewAnswer }) => {
      const task = requireKnownTask(payload.threadId)
      assertWorkspaceRoot(task.rootDir)
      const answer = sanitizePlanReviewAnswer(payload.answer)
      if (!liveRuntimeThreads.has(payload.threadId)) {
        void dispatchSuspendedResume(payload.threadId, {
          kind: 'ask_plan_review',
          id: payload.id,
          answer
        })
        return
      }
      store.clearPendingInteraction(payload.threadId)
      runtimeHost.send({
        type: 'plan_review_answer',
        requestId: randomUUID(),
        threadId: payload.threadId,
        id: payload.id,
        answer
      })
    }
  )

  ipcMain.handle(IPC_CHANNELS.AgentAbort, (_e, threadId: string) => {
    const task = requireKnownTask(threadId)
    assertWorkspaceRoot(task.rootDir)
    store.clearPendingInteraction(threadId)
    if (!liveRuntimeThreads.has(threadId)) {
      store.reconcileTranscriptOnRead(threadId, false)
      const transcript = store.readTranscript(threadId)
      const lastAssistant = [...transcript].reverse().find((t) => t.role === 'assistant')
      if (lastAssistant) {
        mainWindow?.webContents.send(IPC_CHANNELS.AgentEvent, {
          type: 'aborted',
          requestId: lastAssistant.requestId,
          threadId,
          deliverables: (lastAssistant.role === 'assistant' ? lastAssistant.deliverables : undefined) ?? []
        } satisfies RuntimeOutbound)
      }
      return
    }
    runtimeHost.send({
      type: 'abort',
      requestId: randomUUID(),
      threadId
    })
  })
}

const gotSingleInstanceLock = app.requestSingleInstanceLock()
if (!gotSingleInstanceLock) {
  app.quit()
} else {
  app.on('second-instance', () => showAndFocusWindow())
}

if (gotSingleInstanceLock) app.whenReady().then(() => {
  const userData = app.getPath('userData')
  const resourcesDir = resolveResourcesDir()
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
  cadService = new CadPreviewService(join(userData, 'cache', 'cad'), skillsRoot)
  const bundledPy = join(runtimeDir, 'python', 'python.exe')
  calibrationService = new CalibrationService({
    pythonExe: existsSync(bundledPy) ? bundledPy : 'python',
    skillsRoot,
    userDataDir: userData
  })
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
    getStats: () => store.getRegulationStats(),
    regIndexerExe: join(runtimeDir, 'reg-indexer.exe'),
    pythonExe: existsSync(bundledPy) ? bundledPy : 'python'
  })

  updateService = new UpdateService()
  updateService.onChange((state) => {
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) win.webContents.send(IPC_CHANNELS.UpdatesChanged, state)
    }
  })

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
  applyEyedropperShortcutSetting()
  updateService?.startAutoCheck()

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
})
