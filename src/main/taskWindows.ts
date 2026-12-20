import { app, BrowserWindow, shell, type NativeImage } from 'electron'
import { join } from 'node:path'
import { IPC_CHANNELS } from '@shared/ipc'
import { taskWindowTitle, withTaskWindowQuery } from '@shared/taskWindow'
import { isSafeExternalUrl } from './security'
import { installTextContextMenu } from './textContextMenu'
import { isSmokeMode } from './smokeMode'

/** 任务独立窗口（双屏）：taskId → BrowserWindow；关闭后从表里移除 */
const taskWindows = new Map<string, BrowserWindow>()

/** 禁止窗口内导航与新开窗口；外部 http/https/mailto 交给系统浏览器 */
export function hardenWindowNavigation(win: BrowserWindow): void {
  win.webContents.setWindowOpenHandler((details) => {
    // S3：只把 http / https / mailto 交给系统打开，file:、ms-msdt: 等协议一律拒绝
    if (isSafeExternalUrl(details.url)) void shell.openExternal(details.url)
    return { action: 'deny' }
  })
  win.webContents.on('will-navigate', (event, url) => {
    // 窗口不允许被导航到其他页面（例如点击了模型输出中的链接）
    if (url === win.webContents.getURL()) return
    event.preventDefault()
    if (isSafeExternalUrl(url)) void shell.openExternal(url)
  })
}

/** 关闭指定任务的独立窗口（任务被删除时联动关闭） */
export function closeTaskWindow(taskId: string): void {
  const win = taskWindows.get(taskId)
  if (win && !win.isDestroyed()) win.close()
  taskWindows.delete(taskId)
}

/** 关闭全部任务独立窗口（非托盘模式下关闭主窗口时联动，确保应用能正常退出） */
export function closeAllTaskWindows(): void {
  for (const win of [...taskWindows.values()]) {
    if (!win.isDestroyed()) win.close()
  }
  taskWindows.clear()
}

/** 在独立窗口（双屏）打开任务：同任务只开一个窗口，已存在则置前 */
export function openTaskWindow(options: {
  taskId: string
  title?: string
  backgroundColor: string
  icon?: NativeImage
}): { ok: boolean; error?: string } {
  const { taskId, title, backgroundColor, icon } = options
  const existing = taskWindows.get(taskId)
  if (existing && !existing.isDestroyed()) {
    if (existing.isMinimized()) existing.restore()
    existing.show()
    existing.focus()
    return { ok: true }
  }
  const win = new BrowserWindow({
    width: 1180,
    height: 820,
    minWidth: 920,
    minHeight: 620,
    frame: false,
    show: !isSmokeMode(),
    title: taskWindowTitle(title),
    icon,
    backgroundColor,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      // 打包版禁用 DevTools；开发模式保留调试能力
      devTools: !app.isPackaged
    }
  })
  taskWindows.set(taskId, win)
  installTextContextMenu(win)
  win.on('maximize', () => {
    if (!win.isDestroyed()) win.webContents.send(IPC_CHANNELS.WindowMaximizeChanged, true)
  })
  win.on('unmaximize', () => {
    if (!win.isDestroyed()) win.webContents.send(IPC_CHANNELS.WindowMaximizeChanged, false)
  })
  win.on('closed', () => {
    taskWindows.delete(taskId)
  })
  hardenWindowNavigation(win)
  if (!app.isPackaged && process.env.ELECTRON_RENDERER_URL) {
    void win.loadURL(withTaskWindowQuery(process.env.ELECTRON_RENDERER_URL, taskId))
  } else {
    void win.loadFile(join(__dirname, '../renderer/index.html'), { query: { taskWindow: taskId } })
  }
  return { ok: true }
}
