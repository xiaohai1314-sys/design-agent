import { readFileSync } from 'node:fs'
import type { ClipEngine } from '../runtime/tools/clipEngine'
import { decodeVector, isClipModelReady } from '../runtime/tools/clipVectors'
import { getComputePool, WorkerUnavailableError } from './computePool'

/**
 * 主进程侧 CLIP 向量入口：优先走 compute worker；worker 不可用时才在主进程兜底。
 *
 * 兜底必须用动态导入——静态 import 会把 onnxruntime 的原生库拖进主进程启动路径，
 * 而索引重建只是设置页里的低频操作，不该为它常驻一份 377MB 模型的运行时。
 */

async function fallbackEngine(modelDir: string): Promise<ClipEngine | null> {
  if (!isClipModelReady(modelDir)) return null
  const { getClipEngine } = await import('../runtime/tools/clipEngine')
  return getClipEngine(modelDir)
}

export async function clipEmbedText(modelDir: string, text: string): Promise<Float32Array> {
  try {
    const vec = decodeVector(await getComputePool().clipEmbedText(modelDir, text))
    if (vec) return vec
  } catch (err) {
    // 只有 worker 拉不起来才回退主进程；单条文本推理报错不该把 ONNX 拖进主进程
    if (!(err instanceof WorkerUnavailableError)) throw err
  }
  const engine = await fallbackEngine(modelDir)
  if (!engine) throw new Error('向量模型未就绪')
  return engine.embedText(text)
}

export async function clipEmbedImage(modelDir: string, imagePath: string): Promise<Float32Array> {
  try {
    const vec = decodeVector(await getComputePool().clipEmbedImage(modelDir, imagePath))
    if (vec) return vec
  } catch (err) {
    // 坏图必须原样上抛（上层按条记错误），否则一张坏图就会击穿 worker 隔离
    if (!(err instanceof WorkerUnavailableError)) throw err
  }
  const engine = await fallbackEngine(modelDir)
  if (!engine) throw new Error('向量模型未就绪')
  return engine.embedImage(readFileSync(imagePath))
}
