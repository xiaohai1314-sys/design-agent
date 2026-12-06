import { join } from 'node:path'
import { Worker } from 'node:worker_threads'
import type { CadPreviewResult } from '@shared/ipc'

interface PendingTask {
  resolve: (result: CadPreviewResult) => void
  reject: (error: Error) => void
}

interface WorkerReply {
  id: number
  ok: boolean
  result?: CadPreviewResult
  error?: string
}

/**
 * 轻量 compute worker 池：把 CPU 密集解析从 Electron 主线程移出。
 * 当前承载 DXF 解析；后续 3D/CLIP/缩略图可复用同一 worker 消息协议。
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
      if (msg.ok && msg.result) task.resolve(msg.result)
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

  parseDxf(path: string): Promise<CadPreviewResult> {
    const worker = this.ensureWorker()
    const id = ++this.seq
    return new Promise<CadPreviewResult>((resolve, reject) => {
      this.pending.set(id, { resolve, reject })
      worker.postMessage({ id, kind: 'dxf', path })
    })
  }

  /** 应用退出时终止 worker；下次调用会重新拉起 */
  dispose(): void {
    this.worker?.terminate()
    this.worker = null
    this.pending.clear()
  }
}

let pool: ComputePool | null = null

export function getComputePool(): ComputePool {
  if (!pool) pool = new ComputePool()
  return pool
}
