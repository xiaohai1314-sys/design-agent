import { app, dialog, ipcMain } from 'electron'
import { IPC_CHANNELS } from '@shared/ipc'
import type { MainIpcDeps } from './types'
import {
  defaultBackupFileName,
  exportWorkspaceBackup,
  restoreWorkspaceBackup
} from '../workspaceBackup'

/** 项目数据备份：导出 / 恢复（含工作区 .design-agent 与会话数据） */
export function registerBackupIpc(deps: MainIpcDeps): void {
  ipcMain.handle(IPC_CHANNELS.BackupExport, async () => {
    const win = deps.getMainWindow()
    const options = {
      title: '导出项目数据备份',
      defaultPath: defaultBackupFileName(),
      filters: [{ name: 'ZIP 备份', extensions: ['zip'] }]
    }
    const res = win ? await dialog.showSaveDialog(win, options) : await dialog.showSaveDialog(options)
    if (res.canceled || !res.filePath) return { ok: false, canceled: true }
    const rootDirs = deps.store.listTasks().map((t) => t.rootDir)
    const out = await exportWorkspaceBackup({
      zipPath: res.filePath,
      userData: app.getPath('userData'),
      rootDirs,
      appVersion: app.getVersion()
    })
    return { ...out, path: res.filePath }
  })

  ipcMain.handle(IPC_CHANNELS.BackupImport, async () => {
    const win = deps.getMainWindow()
    const openOptions = {
      title: '恢复项目数据备份',
      properties: ['openFile' as const],
      filters: [{ name: 'ZIP 备份', extensions: ['zip'] }]
    }
    const picked = win
      ? await dialog.showOpenDialog(win, openOptions)
      : await dialog.showOpenDialog(openOptions)
    const zipPath = picked.filePaths?.[0]
    if (picked.canceled || !zipPath) return { ok: false, canceled: true }

    const confirmOptions = {
      type: 'warning' as const,
      buttons: ['取消', '开始恢复'],
      defaultId: 0,
      cancelId: 0,
      message: '恢复会覆盖当前项目数据',
      detail: '现有数据会先改名为 .pre-restore-* 保留，可手动找回。建议恢复后重启应用。'
    }
    const confirm = win
      ? await dialog.showMessageBox(win, confirmOptions)
      : await dialog.showMessageBox(confirmOptions)
    if (confirm.response !== 1) return { ok: false, canceled: true }

    const out = await restoreWorkspaceBackup({
      zipPath,
      userData: app.getPath('userData'),
      allowedRoots: deps.workspaceRoots()
    })
    return { ...out, path: zipPath }
  })
}
