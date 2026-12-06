import { existsSync } from 'node:fs'
import { join } from 'node:path'

/**
 * CLIP 向量与模型就绪判断 —— 纯函数，不引入 onnxruntime。
 *
 * 拆出来的原因：主进程的索引重建只需要编解码与文件存在性判断，
 * 不该为了这两件事把 377MB 的 ONNX 运行时静态加载进主进程。
 * 真正的推理在 compute worker（或 runtime 进程）里按需加载 clipEngine。
 */

export const CLIP_MODEL_FILE = 'model_fp16.onnx'
export const CLIP_VOCAB_FILE = 'vocab.txt'

/** 向量编解码（索引存储格式：base64 Float32） */
export function encodeVector(vec: Float32Array): string {
  return Buffer.from(vec.buffer, vec.byteOffset, vec.byteLength).toString('base64')
}

/** 解码索引里的向量；格式不对时返回 null（该条退化为纯关键词） */
export function decodeVector(b64: string | undefined): Float32Array | null {
  if (!b64) return null
  try {
    const buf = Buffer.from(b64, 'base64')
    if (buf.byteLength === 0 || buf.byteLength % 4 !== 0) return null
    const out = new Float32Array(buf.byteLength / 4)
    for (let i = 0; i < out.length; i++) out[i] = buf.readFloatLE(i * 4)
    return out
  } catch {
    return null
  }
}

/** 余弦相似度（向量已归一化时即点积） */
export function cosine(a: Float32Array, b: Float32Array): number {
  let s = 0
  const n = Math.min(a.length, b.length)
  for (let i = 0; i < n; i++) s += a[i] * b[i]
  return s
}

export function isClipModelReady(modelDir: string | undefined): boolean {
  if (!modelDir?.trim()) return false
  return (
    existsSync(join(modelDir, CLIP_MODEL_FILE)) && existsSync(join(modelDir, CLIP_VOCAB_FILE))
  )
}
