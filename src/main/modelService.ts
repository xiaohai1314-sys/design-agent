import { mkdirSync } from 'node:fs'
import type { ModelPreviewResult } from '@shared/ipc'
import { getComputePool } from './computePool'
import { convertModelToGlb } from './modelConvert'

/** 三维模型预览：转换下沉到 compute worker，主进程只做转发 */
export class ModelPreviewService {
  constructor(private readonly cacheDir: string) {
    mkdirSync(this.cacheDir, { recursive: true })
  }

  async prepare(filePath: string): Promise<ModelPreviewResult> {
    try {
      return await getComputePool().convertModel(filePath, this.cacheDir)
    } catch {
      // worker 不可用（如 tsx 单测或异常打包）时回退主进程转换，功能不中断
      return convertModelToGlb(filePath, this.cacheDir)
    }
  }
}
