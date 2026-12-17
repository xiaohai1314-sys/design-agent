import { randomUUID } from 'node:crypto'
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { JOB_TERMINAL_STATUSES, type JobRecord, type JobStatus, type RuntimeJobEvent } from '@shared/jobs'
import type { SubagentStreamEvent } from '@shared/subagentTypes'

const MAX_JOBS = 100
const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000
const BROADCAST_THROTTLE_MS = 250
/** 单条账本记录落盘上限：超过时丢弃 input（续跑能力让位于账本体积） */
const MAX_PERSIST_BYTES = 64 * 1024

export interface JobReport {
  progress?: number
  step?: string
  artifactPath?: string
}

/**
 * 统一任务账本：所有 ≥30 秒的长任务都从这里创建 Job，状态持久化到
 * `<userData>/jobs/<id>.json`，并通过 onChange 广播给渲染端 JobDock。
 *
 * 语义约定：
 * - 恢复：启动时把上次退出仍停在 pending/running 的任务标为 interrupted（如实展示，不假装还在跑）；
 * - 幂等：同 kind + idempotencyKey 且未终态的任务直接复用，不重复执行；
 * - 取消：只有声明 cancellable 的任务才接受 cancel，取消后由执行壳落定 cancelled 终态。
 */
export class JobManager {
  private readonly jobs = new Map<string, JobRecord>()
  private readonly cancellers = new Map<string, () => void>()
  private readonly controllers = new Map<string, AbortController>()
  private broadcastTimer: NodeJS.Timeout | null = null

  constructor(
    private readonly dir: string,
    private readonly onChanged?: (jobs: JobRecord[]) => void
  ) {}

  /** 启动时载入账本并落定上次遗留的未完成任务 */
  load(): void {
    try {
      mkdirSync(this.dir, { recursive: true })
      for (const name of readdirSync(this.dir)) {
        if (!name.endsWith('.json')) continue
        try {
          const rec = JSON.parse(readFileSync(join(this.dir, name), 'utf8')) as JobRecord
          if (!rec?.id) continue
          if (!JOB_TERMINAL_STATUSES.has(rec.status)) {
            rec.status = 'interrupted'
            rec.error = rec.inputOmitted ? '任务输入超过 64 KiB，无法自动恢复，请重新提交' : rec.error ?? '应用上次退出时任务尚未完成'
            rec.finishedAt = rec.finishedAt ?? Date.now()
            rec.updatedAt = Date.now()
            rec.cancellable = false
            this.persist(rec)
          }
          this.jobs.set(rec.id, rec)
        } catch {
          // 损坏的账本文件跳过，不影响启动
        }
      }
      this.prune()
      this.broadcastNow()
    } catch {
      // 账本载入失败不阻断应用启动
    }
  }

  list(): JobRecord[] {
    return [...this.jobs.values()].sort((a, b) => b.updatedAt - a.updatedAt)
  }

  /** 进行中的任务数（更新安装前保护用） */
  countActive(): number {
    let n = 0
    for (const job of this.jobs.values()) {
      if (job.status === 'running' || job.status === 'pending') n++
    }
    return n
  }

  get(id: string): JobRecord | undefined {
    return this.jobs.get(id)
  }

  /** 幂等查询：同 kind + key 且未终态的任务 */
  findActiveByIdempotency(kind: string, key: string): JobRecord | undefined {
    for (const job of this.jobs.values()) {
      if (job.kind === kind && job.idempotencyKey === key && !JOB_TERMINAL_STATUSES.has(job.status)) {
        return job
      }
    }
    return undefined
  }

  create(params: {
    kind: string
    title: string
    idempotencyKey?: string
    cancellable?: boolean
    /** 可续跑任务的输入参数：持久化后供启动时重放（超过 64KB 会在落盘时丢弃） */
    input?: unknown
  }): JobRecord {
    const now = Date.now()
    const rec: JobRecord = {
      id: randomUUID(),
      kind: params.kind,
      title: params.title,
      status: 'running',
      cancellable: Boolean(params.cancellable),
      ...(params.idempotencyKey ? { idempotencyKey: params.idempotencyKey } : {}),
      ...(params.input !== undefined ? { input: params.input } : {}),
      createdAt: now,
      updatedAt: now
    }
    this.jobs.set(rec.id, rec)
    this.persist(rec)
    this.broadcast()
    return rec
  }

  /** 启动续跑：把 interrupted 任务重新置为 running（保留 id 与 input），由调用方执行 */
  resume(id: string, opts?: { cancellable?: boolean }): JobRecord | undefined {
    const rec = this.jobs.get(id)
    if (!rec || rec.status !== 'interrupted') return undefined
    rec.status = 'running'
    rec.cancellable = Boolean(opts?.cancellable)
    rec.error = undefined
    rec.finishedAt = undefined
    rec.updatedAt = Date.now()
    this.persist(rec)
    this.broadcast()
    return rec
  }

  report(id: string, patch: JobReport): void {
    const rec = this.jobs.get(id)
    if (!rec || JOB_TERMINAL_STATUSES.has(rec.status)) return
    if (patch.progress !== undefined) {
      rec.progress = Math.max(0, Math.min(100, Math.round(patch.progress)))
    }
    if (patch.step !== undefined) rec.step = patch.step.slice(0, 200)
    if (patch.artifactPath !== undefined) rec.artifactPath = patch.artifactPath
    rec.updatedAt = Date.now()
    this.persist(rec)
    this.broadcast()
  }

  finish(
    id: string,
    status: Extract<JobStatus, 'succeeded' | 'failed' | 'cancelled'>,
    opts?: { error?: string; artifactPath?: string }
  ): JobRecord | undefined {
    const rec = this.jobs.get(id)
    if (!rec) return undefined
    rec.status = status
    rec.updatedAt = Date.now()
    rec.finishedAt = rec.updatedAt
    rec.cancellable = false
    if (status === 'succeeded') rec.progress = 100
    if (opts?.error !== undefined) rec.error = opts.error.slice(0, 500)
    if (opts?.artifactPath !== undefined) rec.artifactPath = opts.artifactPath
    // 终态后取消器/控制器不再需要（外部任务如子代理不会再响应取消）
    this.cancellers.delete(id)
    this.controllers.delete(id)
    this.persist(rec)
    this.broadcast()
    return rec
  }

  registerCanceller(id: string, cancel: () => void): void {
    this.cancellers.set(id, cancel)
  }

  /** 取消任务：只有 cancellable 且登记了取消器（或执行壳持有 signal）时生效 */
  cancel(id: string): boolean {
    const rec = this.jobs.get(id)
    if (!rec || JOB_TERMINAL_STATUSES.has(rec.status) || !rec.cancellable) return false
    const canceller = this.cancellers.get(id)
    const controller = this.controllers.get(id)
    if (!canceller && !controller) return false
    try {
      canceller?.()
    } catch {
      // 取消器自身的异常不能吞掉后续 abort
    }
    controller?.abort()
    // 终态由执行壳在 catch 里按 signal.aborted 落定；不响应中止的任务保持 running（如实）
    return true
  }

  /**
   * 统一执行壳：幂等命中直接复用 → 创建 → 执行 → 落终态。
   * execute 抛错时原样上抛（调用方照常处理），账本里落 failed / cancelled。
   */
  async track<T>(params: {
    kind: string
    title: string
    idempotencyKey?: string
    cancellable?: boolean
    /** 可续跑任务的输入参数（见 JobRecord.input） */
    input?: unknown
    registerCanceller?: (jobId: string) => void
    execute: (ctx: { jobId: string; report: (p: JobReport) => void; signal: AbortSignal }) => Promise<T>
    artifactOf?: (result: T) => string | undefined
  }): Promise<{ job: JobRecord; result?: T; reused: boolean }> {
    if (params.idempotencyKey) {
      const active = this.findActiveByIdempotency(params.kind, params.idempotencyKey)
      if (active) return { job: active, reused: true }
    }
    const controller = new AbortController()
    const job = this.create({
      kind: params.kind,
      title: params.title,
      idempotencyKey: params.idempotencyKey,
      cancellable: params.cancellable,
      input: params.input
    })
    this.controllers.set(job.id, controller)
    params.registerCanceller?.(job.id)
    try {
      const result = await params.execute({
        jobId: job.id,
        report: (p) => this.report(job.id, p),
        signal: controller.signal
      })
      this.finish(job.id, 'succeeded', { artifactPath: params.artifactOf?.(result) })
      return { job: this.get(job.id)!, result, reused: false }
    } catch (err) {
      const aborted = controller.signal.aborted
      this.finish(job.id, aborted ? 'cancelled' : 'failed', {
        error: err instanceof Error ? err.message : String(err)
      })
      throw err
    } finally {
      this.controllers.delete(job.id)
      this.cancellers.delete(job.id)
    }
  }

  /**
   * 镜像运行时进程上报的长任务事件（如文档索引重建、后台子代理）：
   * jobId 作为幂等键；返回当前 Job 记录，便于调用方为可取消任务登记取消器。
   */
  applyRuntimeJobEvent(ev: RuntimeJobEvent): JobRecord | undefined {
    const key = `runtime:${ev.jobId}`
    const active = this.findActiveByIdempotency(ev.kind, key)
    if (ev.action === 'start') {
      if (active) return active
      const rec = this.create({
        kind: ev.kind,
        title: ev.title,
        idempotencyKey: key,
        cancellable: ev.cancellable
      })
      if (ev.step) this.report(rec.id, { step: ev.step })
      return rec
    }
    if (!active) return undefined
    if (ev.action === 'update') {
      this.report(active.id, { step: ev.step, progress: ev.progress })
      return active
    }
    return this.finish(active.id, ev.status ?? 'succeeded', { error: ev.error })
  }

  /**
   * 后台子代理事件镜像进账本：运行中可在 JobDock 取消（cancelTask 由调用方注入，
   * 通常发 cancel_async_task 给运行时）；工具调用作为当前步骤展示，终态如实落定。
   */
  applySubagentEvent(params: {
    threadId: string
    parentToolCallId: string
    stream: SubagentStreamEvent
    cancelTask: (taskId: string) => void
  }): void {
    const { stream } = params
    const jobId = `async-subagent:${params.threadId}:${params.parentToolCallId}`
    if (stream.type === 'tool') {
      this.applyRuntimeJobEvent({
        type: 'job-event',
        action: 'update',
        jobId,
        kind: 'async-subagent',
        title: '后台子任务',
        step: `调用 ${stream.name}`
      })
      return
    }
    if (stream.type !== 'status') return
    const running = stream.status === 'running'
    const event: RuntimeJobEvent = running
      ? {
          type: 'job-event',
          action: 'start',
          jobId,
          kind: 'async-subagent',
          title: stream.description?.trim() || '后台子任务',
          cancellable: Boolean(stream.taskId)
        }
      : {
          type: 'job-event',
          action: 'finish',
          jobId,
          kind: 'async-subagent',
          title: stream.description?.trim() || '后台子任务',
          status:
            stream.status === 'completed'
              ? 'succeeded'
              : stream.status === 'failed'
                ? 'failed'
                : 'cancelled',
          ...(stream.error ? { error: stream.error } : {})
        }
    const rec = this.applyRuntimeJobEvent(event)
    if (running && rec && stream.taskId) {
      const taskId = stream.taskId
      this.registerCanceller(rec.id, () => params.cancelTask(taskId))
    }
  }

  /** 清理过期终态任务与超量旧记录 */
  private prune(): void {
    const now = Date.now()
    const all = this.list()
    const doomed: JobRecord[] = []
    for (const job of all) {
      const terminal = JOB_TERMINAL_STATUSES.has(job.status)
      if (terminal && now - job.updatedAt > MAX_AGE_MS) doomed.push(job)
    }
    const remaining = all.filter((j) => !doomed.includes(j))
    for (const job of remaining.slice(MAX_JOBS)) {
      if (JOB_TERMINAL_STATUSES.has(job.status)) doomed.push(job)
    }
    for (const job of doomed) {
      this.jobs.delete(job.id)
      try {
        rmSync(this.filePath(job.id), { force: true })
      } catch {
        // ignore
      }
    }
  }

  private filePath(id: string): string {
    return join(this.dir, `${id}.json`)
  }

  /** 原子写：先写临时文件再 rename，进程中途被杀不会留下半截 JSON。
   *  超过上限的记录丢弃 input（续跑能力让位于账本体积），其余字段照常落盘。 */
  private persist(rec: JobRecord): void {
    try {
      mkdirSync(this.dir, { recursive: true })
      const target = this.filePath(rec.id)
      const tmp = `${target}.tmp`
      let payload: JobRecord = rec
      if (rec.input !== undefined && Buffer.byteLength(JSON.stringify(rec) + '\n', 'utf8') > MAX_PERSIST_BYTES) {
        const { input: _dropped, ...rest } = rec
        payload = { ...rest, inputOmitted: true }
      }
      writeFileSync(tmp, `${JSON.stringify(payload)}\n`, 'utf8')
      renameSync(tmp, target)
    } catch {
      // 账本落盘失败不影响任务本身
    }
  }

  private broadcast(): void {
    if (!this.onChanged) return
    if (this.broadcastTimer) return
    this.broadcastTimer = setTimeout(() => {
      this.broadcastTimer = null
      this.onChanged?.(this.list())
    }, BROADCAST_THROTTLE_MS)
    this.broadcastTimer.unref?.()
  }

  private broadcastNow(): void {
    if (this.broadcastTimer) {
      clearTimeout(this.broadcastTimer)
      this.broadcastTimer = null
    }
    this.onChanged?.(this.list())
  }
}
