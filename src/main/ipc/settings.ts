import { BrowserWindow, ipcMain } from 'electron'
import { IPC_CHANNELS, type AppGeneralSettings } from '@shared/ipc'
import type { MainIpcDeps } from './types'

/** 通用设置与窗口控制域：常规设置、最近文件、窗口最小化/最大化/关闭、任务独立窗口 */
export function registerSettingsIpc(deps: MainIpcDeps): void {
  const { store } = deps
  /** 取发起请求的窗口（主窗口或任务独立窗口），取不到再回落主窗口 */
  const senderWindow = (event: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent): BrowserWindow | null => {
    const win = BrowserWindow.fromWebContents(event.sender)
    return win && !win.isDestroyed() ? win : deps.getMainWindow()
  }

  ipcMain.handle(IPC_CHANNELS.SettingsGetGeneral, () => store.getGeneralSettings())
  ipcMain.handle(IPC_CHANNELS.SettingsSaveGeneral, (_e, next: AppGeneralSettings) => {
    const saved = store.saveGeneralSettings(next)
    const bg = deps.resolveWindowBg(saved.themeMode)
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) win.setBackgroundColor(bg)
    }
    deps.applyEyedropperShortcutSetting()
    return saved
  })
  ipcMain.handle(IPC_CHANNELS.RecentFilesList, () => store.listRecentFiles())
  ipcMain.handle(IPC_CHANNELS.RecentFilesRemove, (_e, targetPath: string) =>
    store.removeRecentFile(targetPath)
  )
  ipcMain.on(IPC_CHANNELS.WindowMinimize, (event) => senderWindow(event)?.minimize())
  ipcMain.on(IPC_CHANNELS.WindowMaximizeToggle, (event) => {
    const win = senderWindow(event)
    if (!win) return
    if (win.isMaximized()) win.unmaximize()
    else win.maximize()
  })
  ipcMain.on(IPC_CHANNELS.WindowClose, (event) => senderWindow(event)?.close())
  ipcMain.handle(IPC_CHANNELS.WindowIsMaximized, (event) => senderWindow(event)?.isMaximized() ?? false)

  // 任务独立窗口（双屏）：主窗口/任务窗口都可通过它把某个任务弹到独立窗口
  ipcMain.handle(
    IPC_CHANNELS.WindowOpenTask,
    (_event, payload: { taskId?: string; title?: string } | undefined) => {
      try {
        const taskId = payload?.taskId?.trim()
        if (!taskId) return { ok: false, error: '缺少任务 ID' }
        const task = deps.requireKnownTask(taskId)
        return deps.openTaskWindow(task.id, payload?.title?.trim() || task.title)
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) }
      }
    }
  )
  ipcMain.handle(IPC_CHANNELS.WindowFocusMain, () => {
    deps.focusMainWindow()
    return { ok: true }
  })
}
