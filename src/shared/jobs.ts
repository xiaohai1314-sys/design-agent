/**
 * 统一任务账本（Job Ledger）的共享类型：主进程 JobManager 负责持久化与广播，
 * 渲染端 JobDock 汇总展示所有长任务（可恢复、可观测、可取消、幂等）。
 */
export type JobStatus = 'pending' | 'running' | 'succeeded' | 'failed' | 'cancelled' | 'interrupted'

export interface JobRecord {
  id: string
  /** 任务类型：calibration-build / inspiration-rebuild / clip-download / regulation-corpus … */
  kind: string
  title: string
  status: JobStatus
  /** 0–100；无法估算时为 undefined（前端显示不确定进度） */
  progress?: number
  /** 当前步骤文案 */
  step?: string
  error?: string
  artifactPath?: string
  /** 幂等键：同类型同输入重复提交时复用进行中的任务 */
  idempotencyKey?: string
  /** 是否提供取消入口（true 时 JobDock 显示停止按钮） */
  cancellable: boolean
  createdAt: number
  updatedAt: number
  finishedAt?: number
}

export const JOB_TERMINAL_STATUSES: ReadonlySet<JobStatus> = new Set([
  'succeeded',
  'failed',
  'cancelled',
  'interrupted'
])
