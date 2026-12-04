import { ipcMain } from 'electron'
import { IPC_CHANNELS, type AppGeneralSettings } from '@shared/ipc'
import type { MainIpcDeps } from './types'

/** 通用设置与窗口控制域：常规设置、最近文件、窗口最小化/最大化/关闭 */
export function registerSettingsIpc(deps: MainIpcDeps): void {
  const { store } = deps

  ipcMain.handle(IPC_CHANNELS.SettingsGetGeneral, () => store.getGeneralSettings())
  ipcMain.handle(IPC_CHANNELS.SettingsSaveGeneral, (_e, next: AppGeneralSettings) => {
    const saved = store.saveGeneralSettings(next)
    const bg = deps.resolveWindowBg(saved.themeMode)
    const mainWindow = deps.getMainWindow()
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.setBackgroundColor(bg)
    }
    deps.applyEyedropperShortcutSetting()
    return saved
  })
  ipcMain.handle(IPC_CHANNELS.RecentFilesList, () => store.listRecentFiles())
  ipcMain.handle(IPC_CHANNELS.RecentFilesRemove, (_e, targetPath: string) =>
    store.removeRecentFile(targetPath)
  )
  ipcMain.on(IPC_CHANNELS.WindowMinimize, () => deps.getMainWindow()?.minimize())
  ipcMain.on(IPC_CHANNELS.WindowMaximizeToggle, () => {
    const mainWindow = deps.getMainWindow()
    if (!mainWindow) return
    if (mainWindow.isMaximized()) mainWindow.unmaximize()
    else mainWindow.maximize()
  })
  ipcMain.on(IPC_CHANNELS.WindowClose, () => deps.getMainWindow()?.close())
  ipcMain.handle(IPC_CHANNELS.WindowIsMaximized, () => deps.getMainWindow()?.isMaximized() ?? false)
}
