import { BrowserWindow, ipcMain } from 'electron'
import { IPC_CHANNELS } from '@shared/ipc'
import type { JobRecord } from '@shared/jobs'
import type { RuntimeInbound, RuntimeOutbound } from '@shared/protocol'
import type { JobManager } from '../jobManager'
import { scheduleJobResume } from '../jobResume'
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

/**
 * 后台子代理生命周期镜像进账本：运行中可在 JobDock 取消（经 runtimeHost 发
 * cancel_async_task）；镜像逻辑本体在 JobManager（纯逻辑、可单测）。
 */
export function mirrorAsyncSubagentEvent(
  jobManager: JobManager,
  runtimeHost: { send: (msg: RuntimeInbound) => void },
  event: Extract<RuntimeOutbound, { type: 'subagent' }>
): void {
  jobManager.applySubagentEvent({
    threadId: event.threadId,
    parentToolCallId: event.parentToolCallId,
    stream: event.event,
    cancelTask: (taskId) =>
      runtimeHost.send({ type: 'cancel_async_task', threadId: event.threadId, taskId })
  })
}

/** 统一任务账本域：长任务列表、取消与变更广播（同时排程启动续跑） */
export function registerJobsIpc(deps: MainIpcDeps): void {
  ipcMain.handle(IPC_CHANNELS.JobsList, () => deps.jobManager.list())
  ipcMain.handle(IPC_CHANNELS.JobsCancel, (_e, id: string) => {
    if (typeof id !== 'string' || !id.trim()) return { ok: false }
    return { ok: deps.jobManager.cancel(id.trim()) }
  })
  scheduleJobResume(deps)
}
