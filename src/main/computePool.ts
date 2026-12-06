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
 * 轻量 compute worker 池：把 CPU 密集任务从 Electron 主线程移出。
 * 当前承载 DXF 解析、三维模型转换与 CLIP 向量推理。
 */
class ComputePool {
  private worker: Worker | null = null
  private seq = 0
  private readonly pending = new Map<number, PendingTask>()

  private ensureWorker(): Worker {
    if (this.worker) return this.worker
    const worker = new Worker(join(__dirname, 'computeWorker.js'))
    worker.on('message', (msg: WorkerReply) => {
      const task = this.pending.get(msg.id)
      if (!task) return
      this.pending.delete(msg.id)
      if (msg.ok) task.resolve(msg.result)
      else task.reject(new Error(msg.error ?? '计算任务失败'))
    })
    worker.on('error', (err) => this.failAll(err instanceof Error ? err : new Error(String(err))))
    worker.on('exit', () => {
      if (this.worker === worker) this.worker = null
    })
    this.worker = worker
    return worker
  }

  private failAll(error: Error): void {
    for (const task of this.pending.values()) task.reject(error)
    this.pending.clear()
    this.worker = null
  }

  private request<T>(message: Record<string, unknown>): Promise<T> {
    const worker = this.ensureWorker()
    const id = ++this.seq
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (result: unknown) => void, reject })
      worker.postMessage({ id, ...message })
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
