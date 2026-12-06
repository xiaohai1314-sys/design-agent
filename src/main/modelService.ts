import { mkdirSync } from 'node:fs'
import type { ModelPreviewResult } from '@shared/ipc'
import { getComputePool, WorkerUnavailableError } from './computePool'
import { convertModelToGlb } from './modelConvert'

/** 三维模型预览：转换下沉到 compute worker，主进程只做转发 */
export class ModelPreviewService {
  constructor(private readonly cacheDir: string) {
    mkdirSync(this.cacheDir, { recursive: true })
  }

  async prepare(filePath: string): Promise<ModelPreviewResult> {
    try {
      return await getComputePool().convertModel(filePath, this.cacheDir)
    } catch (err) {
      if (!(err instanceof WorkerUnavailableError)) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) }
      }
      // worker 拉不起来（如 tsx 单测或异常打包）时回退主进程转换，功能不中断
      return convertModelToGlb(filePath, this.cacheDir)
    }
  }
}
