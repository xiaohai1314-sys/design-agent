import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { nativeImage } from 'electron'
import type { ClipEngine } from '../runtime/tools/clipEngine'
import { decodeVector, isClipModelReady } from '../runtime/tools/clipVectors'
import { getComputePool, WorkerUnavailableError } from './computePool'

function isWebpPath(p: string): boolean {
  return /\.webp$/i.test(p)
}

/**
 * WebP 在 worker 线程与运行时进程里都没有解码器（只有 pngjs / jpeg-js）：
 * 主进程用 Electron nativeImage 转成临时 PNG 再送推理，返回清理函数。
 */
function prepareDecodableImage(imagePath: string): { path: string; cleanup: () => void } {
  if (!isWebpPath(imagePath)) return { path: imagePath, cleanup: () => {} }
  const img = nativeImage.createFromBuffer(readFileSync(imagePath))
  if (img.isEmpty()) throw new Error('WebP 图片解码失败')
  const dir = mkdtempSync(join(tmpdir(), 'clip-webp-'))
  const pngPath = join(dir, 'image.png')
  writeFileSync(pngPath, img.toPNG())
  return {
    path: pngPath,
    cleanup: () => {
      try {
        rmSync(dir, { recursive: true, force: true })
      } catch {
        // 临时目录清理失败不影响结果
      }
    }
  }
}

/**
 * 主进程侧 CLIP 向量入口：优先走独立的 clip compute worker（与 DXF/模型预览
 * 的 worker 隔离，索引重建不会把预览解析排在身后）；worker 不可用时才在主进程兜底。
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
    const vec = decodeVector(await getComputePool('clip').clipEmbedText(modelDir, text))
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
  const prepared = prepareDecodableImage(imagePath)
  try {
    try {
      const vec = decodeVector(await getComputePool('clip').clipEmbedImage(modelDir, prepared.path))
      if (vec) return vec
    } catch (err) {
      // 坏图必须原样上抛（上层按条记错误），否则一张坏图就会击穿 worker 隔离
      if (!(err instanceof WorkerUnavailableError)) throw err
    }
    const engine = await fallbackEngine(modelDir)
    if (!engine) throw new Error('向量模型未就绪')
    return engine.embedImage(readFileSync(prepared.path))
  } finally {
    prepared.cleanup()
  }
}

/**
 * 文本 + 图像一次前向（embedBoth）：索引重建对每条记录只跑一次双塔推理，
 * 比「先 embedText 空跑 ViT、再 embedImage 跑一遍」省一半计算。
 * 图片解码/推理失败不连累文本向量：照常返回 text，并用 imageError 说明图像侧原因。
 */
export async function clipEmbedBoth(
  modelDir: string,
  text: string,
  imagePath?: string
): Promise<{ text?: Float32Array; image?: Float32Array; imageError?: string }> {
  let prepared: { path: string; cleanup: () => void } | undefined
  if (imagePath) {
    try {
      prepared = prepareDecodableImage(imagePath)
    } catch (err) {
      // 图像转码失败不连累文本向量：只报图像侧原因
      const imageError = err instanceof Error ? err.message : String(err)
      try {
        const res = await getComputePool('clip').clipEmbedBoth(modelDir, text, undefined)
        const textVec = decodeVector(res.text)
        return { ...(textVec ? { text: textVec } : {}), imageError }
      } catch (poolErr) {
        if (!(poolErr instanceof WorkerUnavailableError)) throw poolErr
        const engine = await fallbackEngine(modelDir)
        if (!engine) throw new Error('向量模型未就绪')
        const both = await engine.embedBoth({ text })
        return { ...both, imageError }
      }
    }
  }
  const effectivePath = prepared?.path ?? imagePath
  try {
    try {
      const res = await getComputePool('clip').clipEmbedBoth(modelDir, text, effectivePath)
      const out: { text?: Float32Array; image?: Float32Array; imageError?: string } = {}
      const textVec = decodeVector(res.text)
      const imageVec = decodeVector(res.image)
      if (textVec) out.text = textVec
      if (imageVec) out.image = imageVec
      if (res.imageError) out.imageError = res.imageError
      if (out.text || out.image || !imagePath) return out
    } catch (err) {
      if (!(err instanceof WorkerUnavailableError)) throw err
    }
    // 主进程兜底：动态导入避免把 onnxruntime 拖进启动路径
    const engine = await fallbackEngine(modelDir)
    if (!engine) throw new Error('向量模型未就绪')
    const { decodeImage, imageToTensor } = await import('../runtime/tools/clipEngine')
    let pixelValues: Float32Array | undefined
    let imageError: string | undefined
    if (effectivePath) {
      try {
        pixelValues = imageToTensor(decodeImage(readFileSync(effectivePath)))
      } catch (err) {
        imageError = err instanceof Error ? err.message : String(err)
      }
    }
    const both = await engine.embedBoth({ text, pixelValues })
    return { ...both, ...(imageError ? { imageError } : {}) }
  } finally {
    prepared?.cleanup()
  }
}

