import { decodeVector } from '../runtime/tools/clipVectors'
import { getComputePool, WorkerUnavailableError } from './computePool'

/**
 * 主进程侧批量文本嵌入：优先走 compute worker（与 CLIP/DXF/模型转换隔离），
 * worker 不可用时才动态导入引擎在主进程兜底——索引重建是低频操作，
 * 不该为它把 ONNX 原生库拖进主进程启动路径。
 */
export async function textEmbedMany(
  modelDir: string,
  texts: string[]
): Promise<Float32Array[]> {
  if (texts.length === 0) return []
  try {
    const encoded = await getComputePool('text-embed').textEmbedBatch(modelDir, texts)
    const decoded = encoded.map((item) => decodeVector(item))
    if (decoded.every((vec): vec is Float32Array => Boolean(vec))) return decoded
  } catch (err) {
    if (!(err instanceof WorkerUnavailableError)) throw err
  }
  const { getTextEmbedEngine } = await import('../runtime/tools/textEmbedEngine')
  const engine = await getTextEmbedEngine(modelDir)
  if (!engine) throw new Error('语义模型未就绪')
  return engine.embedBatch(texts)
}
