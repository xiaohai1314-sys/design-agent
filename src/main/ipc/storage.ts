import { app, ipcMain } from 'electron'
import { IPC_CHANNELS } from '@shared/ipc'
import { clearStorageEntry, getStorageSummary } from '../storageService'

/** 存储 / 缓存管理：查看占用与清理可重建缓存（仅白名单目录） */
export function registerStorageIpc(): void {
  ipcMain.handle(IPC_CHANNELS.StorageSummary, () => getStorageSummary(app.getPath('userData')))
  ipcMain.handle(IPC_CHANNELS.StorageClear, (_e, id: string) =>
    clearStorageEntry(app.getPath('userData'), id)
  )
}
