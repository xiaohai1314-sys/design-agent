import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { Worker } from 'node:worker_threads'
import type { CadPreviewResult, ModelPreviewResult } from '@shared/ipc'

interface PendingTask {
  resolve: (result: unknown) => void
  reject: (error: Error) => void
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

/**
 * 轻量 compute worker 池：把 CPU 密集任务从 Electron 主线程移出。
 * 当前承载 DXF 解析、三维模型转换与 CLIP 向量推理。
 */
class ComputePool {
  private worker: Worker | null = null
  private seq = 0
  private readonly pending = new Map<number, PendingTask>()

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
      if (msg.ok) task.resolve(msg.result)
      else task.reject(new Error(msg.error ?? '计算任务失败'))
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

  private failAll(error: Error): void {
    for (const task of this.pending.values()) task.reject(error)
    this.pending.clear()
  }

  private request<T>(message: Record<string, unknown>): Promise<T> {
    let worker: Worker
    try {
      worker = this.ensureWorker()
    } catch (err) {
      // 同步抛出让调用方更难处理（拿不到 Promise），统一转成 rejected promise
      return Promise.reject(err instanceof Error ? err : new Error(String(err)))
    }
    const id = ++this.seq
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (result: unknown) => void, reject })
      try {
        worker.postMessage({ id, ...message })
      } catch (err) {
        this.pending.delete(id)
        reject(err instanceof Error ? err : new Error(String(err)))
      }
    })
  }

  parseDxf(path: string): Promise<CadPreviewResult> {
    return this.request<CadPreviewResult>({ kind: 'dxf', path })
  }

  convertModel(filePath: string, cacheDir: string): Promise<ModelPreviewResult> {
    return this.request<ModelPreviewResult>({ kind: 'model', filePath, cacheDir })
  }

  /** 返回 base64 编码的 Float32 向量，与索引存储格式一致 */
  clipEmbedText(modelDir: string, text: string): Promise<string> {
    return this.request<string>({ kind: 'clip-text', modelDir, text })
  }

  clipEmbedImage(modelDir: string, path: string): Promise<string> {
    return this.request<string>({ kind: 'clip-image', modelDir, path })
  }

  /** 应用退出时终止 worker；下次调用会重新拉起 */
  dispose(): void {
    const worker = this.worker
    this.worker = null
    if (!worker) return
    this.failAll(new Error('compute worker 已关闭'))
    void worker.terminate()
  }
}

let pool: ComputePool | null = null

export function getComputePool(): ComputePool {
  if (!pool) pool = new ComputePool()
  return pool
}
