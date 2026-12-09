import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { Worker } from 'node:worker_threads'
import type { CadPreviewResult, ModelPreviewResult } from '@shared/ipc'

interface PendingTask {
  resolve: (result: unknown) => void
  reject: (error: Error) => void
  timer: NodeJS.Timeout
}

interface WorkerReply {
  id: number
  ok: boolean
  result?: unknown
  error?: string
}

/**
 * worker 根本拉不起来（如 tsx 单测里没有 computeWorker.js、打包缺文件）。
 * 只有这一种情况允许调用方回退到主进程同步重算；
 * 任务本身报错（坏文件、坏图片）必须原样上抛，否则会为一张坏图把 ONNX 拖进主进程。
 */
export class WorkerUnavailableError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'WorkerUnavailableError'
  }
}

/** 空闲多久释放 worker：CLIP 的 ONNX 会话常驻堆很贵，用完一段时间没人再要就还回去 */
const IDLE_RELEASE_MS = 120_000
const DEFAULT_TASK_TIMEOUT_MS = 120_000

/**
 * 轻量 compute worker 池：把 CPU 密集任务从 Electron 主线程移出。
 * 当前承载 DXF 解析、三维模型转换与 CLIP 向量推理。
 *
 * 隔离与回收：
 * - 按池分组（general = DXF/模型转换；clip = 向量推理），索引重建这类长任务
 *   不会把预览解析排在身后；
 * - 每个任务有超时，超时即销毁重建 worker（单 worker 被挂死任务占住时后续
 *   任务会永远排队）；
 * - 空闲 2 分钟自动 terminate，下次调用再拉起。
 */
class ComputePool {
  private worker: Worker | null = null
  private seq = 0
  private readonly pending = new Map<number, PendingTask>()
  private idleTimer: NodeJS.Timeout | null = null

  private ensureWorker(): Worker {
    if (this.worker) return this.worker
    let workerPath: string
    try {
      workerPath = join(__dirname, 'computeWorker.js')
    } catch {
      throw new WorkerUnavailableError('compute worker 路径无法解析（非打包运行环境）')
    }
    // 先判存在再拉起：缺文件时同步抛错，避免 Worker 的异步 'error' 被误判成任务失败
    if (!existsSync(workerPath)) {
      throw new WorkerUnavailableError(`compute worker 文件缺失：${workerPath}`)
    }
    let worker: Worker
    try {
      worker = new Worker(workerPath)
    } catch (err) {
      throw new WorkerUnavailableError(
        `compute worker 无法启动：${err instanceof Error ? err.message : String(err)}`
      )
    }
    worker.on('message', (msg: WorkerReply) => {
      const task = this.pending.get(msg.id)
      if (!task) return
      this.pending.delete(msg.id)
      clearTimeout(task.timer)
      if (msg.ok) task.resolve(msg.result)
      else task.reject(new Error(msg.error ?? '计算任务失败'))
      this.scheduleIdleRelease()
    })
    // 'error' / 'exit' 都意味着 worker 已经没了：必须把在途任务全部拒掉，否则 Promise 永久悬空。
    // 这是进程级故障而非任务报错，但也不算「拉不起来」，所以用普通 Error——不再触发主进程重算。
    worker.on('error', (err) => {
      if (this.worker === worker) this.worker = null
      this.failAll(err instanceof Error ? err : new Error(String(err)))
    })
    worker.on('exit', (code) => {
      if (this.worker === worker) this.worker = null
      this.failAll(new Error(`compute worker 已退出（code ${code}）`))
    })
    this.worker = worker
    return worker
  }

  private clearIdleTimer(): void {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer)
      this.idleTimer = null
    }
  }

  private scheduleIdleRelease(): void {
    this.clearIdleTimer()
    if (this.pending.size > 0) return
    this.idleTimer = setTimeout(() => {
      if (this.pending.size === 0) this.dispose()
    }, IDLE_RELEASE_MS)
    this.idleTimer.unref?.()
  }

  private failAll(error: Error): void {
    for (const task of this.pending.values()) {
      clearTimeout(task.timer)
      task.reject(error)
    }
    this.pending.clear()
    this.clearIdleTimer()
  }

  private request<T>(
    message: Record<string, unknown>,
    timeoutMs = DEFAULT_TASK_TIMEOUT_MS
  ): Promise<T> {
    this.clearIdleTimer()
    let worker: Worker
    try {
      worker = this.ensureWorker()
    } catch (err) {
      // 同步抛出让调用方更难处理（拿不到 Promise），统一转成 rejected promise
      return Promise.reject(err instanceof Error ? err : new Error(String(err)))
    }
    const id = ++this.seq
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        const task = this.pending.get(id)
        if (!task) return
        this.pending.delete(id)
        task.reject(new Error(`计算任务超时（${Math.round(timeoutMs / 1000)} 秒）`))
        // 挂死的任务仍占着 worker：隔离掉整个 worker，让后续任务重新拉起
        this.dispose()
      }, timeoutMs)
      this.pending.set(id, {
        resolve: (result) => {
          resolve(result as T)
          this.scheduleIdleRelease()
        },
        reject: (error) => {
          reject(error)
          this.scheduleIdleRelease()
        },
        timer
      })
      try {
        worker.postMessage({ id, ...message })
      } catch (err) {
        this.pending.delete(id)
        clearTimeout(timer)
        reject(err instanceof Error ? err : new Error(String(err)))
        this.scheduleIdleRelease()
      }
    })
  }

  parseDxf(path: string, allowedRoots: string[] = []): Promise<CadPreviewResult> {
    return this.request<CadPreviewResult>({ kind: 'dxf', path, allowedRoots }, 90_000)
  }

  convertModel(filePath: string, cacheDir: string): Promise<ModelPreviewResult> {
    return this.request<ModelPreviewResult>({ kind: 'model', filePath, cacheDir }, 180_000)
  }

  /** 返回 base64 编码的 Float32 向量，与索引存储格式一致 */
  clipEmbedText(modelDir: string, text: string): Promise<string> {
    return this.request<string>({ kind: 'clip-text', modelDir, text }, 120_000)
  }

  clipEmbedImage(modelDir: string, path: string): Promise<string> {
    return this.request<string>({ kind: 'clip-image', modelDir, path }, 120_000)
  }

  /** 文本 + 图像一次前向（embedBoth）：索引重建省掉一次 2× 双塔推理 */
  clipEmbedBoth(
    modelDir: string,
    text: string,
    path?: string
  ): Promise<{ text?: string; image?: string; imageError?: string }> {
    return this.request<{ text?: string; image?: string; imageError?: string }>(
      { kind: 'clip-both', modelDir, text, path },
      180_000
    )
  }

  /** 批量文本嵌入：返回与 texts 等长的 base64 Float32 向量数组 */
  textEmbedBatch(modelDir: string, texts: string[]): Promise<string[]> {
    return this.request<string[]>({ kind: 'text-embed', modelDir, texts }, 300_000)
  }

  /** 应用退出 / 空闲回收时终止 worker；下次调用会重新拉起 */
  dispose(): void {
    this.clearIdleTimer()
    const worker = this.worker
    this.worker = null
    if (!worker) return
    this.failAll(new Error('compute worker 已关闭'))
    void worker.terminate()
  }
}

type PoolKind = 'general' | 'clip' | 'text-embed'
const pools = new Map<PoolKind, ComputePool>()

export function getComputePool(kind: PoolKind = 'general'): ComputePool {
  let pool = pools.get(kind)
  if (!pool) {
    pool = new ComputePool()
    pools.set(kind, pool)
  }
  return pool
}

/** 应用退出时释放所有池 */
export function disposeAllComputePools(): void {
  for (const pool of pools.values()) pool.dispose()
}
