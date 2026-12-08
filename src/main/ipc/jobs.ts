import { BrowserWindow, ipcMain } from 'electron'
import { IPC_CHANNELS } from '@shared/ipc'
import type { JobRecord } from '@shared/jobs'
import type { JobManager } from '../jobManager'
import type { MainIpcDeps } from './types'

/** 账本变更广播到所有窗口（index.ts 只保留一行接线） */
export function broadcastJobsToWindows(jobs: JobRecord[]): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send(IPC_CHANNELS.JobsChanged, jobs)
  }
}

/** 把校准服务的分步进度同步到账本里进行中的校准构建任务（JobDock 显示当前阶段） */
export function syncCalibrationJobStep(jobManager: JobManager, label: string): void {
  const active = jobManager
    .list()
    .find((job) => job.kind === 'calibration-build' && job.status === 'running')
  if (active) jobManager.report(active.id, { step: label })
}

/** 统一任务账本域：长任务列表、取消与变更广播 */
export function registerJobsIpc(deps: MainIpcDeps): void {
  ipcMain.handle(IPC_CHANNELS.JobsList, () => deps.jobManager.list())
  ipcMain.handle(IPC_CHANNELS.JobsCancel, (_e, id: string) => {
    if (typeof id !== 'string' || !id.trim()) return { ok: false }
    return { ok: deps.jobManager.cancel(id.trim()) }
  })
}
