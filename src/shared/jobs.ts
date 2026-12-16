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
  /**
   * 可续跑任务的输入参数（JSON 可序列化，超 64KB 会被账本丢弃）：
   * 启动时据此重放中断任务，没有输入的旧记录只如实展示为「上次未完成」。
   */
  input?: unknown
  inputOmitted?: boolean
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

/**
 * 运行时进程（utilityProcess）上报长任务生命周期的消息：主进程镜像进账本后
 * 由 JobDock 统一展示（运行时进程自己碰不到 userData 的账本文件）。
 * jobId 由运行时按「任务类型 + 输入」生成稳定值，主进程以它为幂等键。
 */
export interface RuntimeJobEvent {
  type: 'job-event'
  action: 'start' | 'update' | 'finish'
  jobId: string
  kind: string
  title: string
  step?: string
  progress?: number
  status?: Extract<JobStatus, 'succeeded' | 'failed' | 'cancelled'>
  error?: string
  /** 创建时声明可取消；主进程镜像方负责为返回的 Job 登记取消器 */
  cancellable?: boolean
}
