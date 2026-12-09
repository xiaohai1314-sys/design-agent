import { readFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { parentPort } from 'node:worker_threads'
import type { ClipEngine } from '../runtime/tools/clipEngine'
import { decodeDxfBuffer, localXrefResolver, parseDxfPreview } from './cadParse'
import { convertModelToGlb } from './modelConvert'
import { encodeVector, isClipModelReady } from '../runtime/tools/clipVectors'

interface RequestBase {
  id: number
}

type Request =
  | (RequestBase & { kind: 'dxf'; path: string; allowedRoots?: string[] })
  | (RequestBase & { kind: 'model'; filePath: string; cacheDir: string })
  | (RequestBase & { kind: 'clip-text'; modelDir: string; text: string })
  | (RequestBase & { kind: 'clip-image'; modelDir: string; path: string })
  | (RequestBase & { kind: 'clip-both'; modelDir: string; text: string; path?: string })
  | (RequestBase & { kind: 'text-embed'; modelDir: string; texts: string[] })

/**
 * 按需加载 CLIP 引擎：DXF / 模型转换任务不该顺带把 onnxruntime 的原生库拉进 worker。
 * 动态导入让 ONNX 只在真正做向量推理时才加载。
 */
async function loadClipEngine(modelDir: string): Promise<ClipEngine> {
  if (!isClipModelReady(modelDir)) throw new Error('向量模型未就绪')
  const { getClipEngine } = await import('../runtime/tools/clipEngine')
  const engine = await getClipEngine(modelDir)
  if (!engine) throw new Error('向量模型加载失败')
  return engine
}

/** 文本嵌入模型按需加载：不做规范检索时不必把 BGE 拉进 worker */
async function loadTextEmbedEngine(modelDir: string) {
  const { getTextEmbedEngine } = await import('../runtime/tools/textEmbedEngine')
  const engine = await getTextEmbedEngine(modelDir)
  if (!engine) throw new Error('语义模型未就绪')
  return engine
}

async function handle(msg: Request): Promise<unknown> {
  switch (msg.kind) {
    case 'dxf': {
      const readXref = (abs: string): string | null => {
        try {
          return decodeDxfBuffer(readFileSync(abs))
        } catch {
          return null
        }
      }
      return parseDxfPreview(decodeDxfBuffer(readFileSync(msg.path)), {
        resolveXref: localXrefResolver(dirname(msg.path), readXref, msg.allowedRoots ?? [])
      })
    }
    case 'model':
      return convertModelToGlb(msg.filePath, msg.cacheDir)
    case 'clip-text': {
      const engine = await loadClipEngine(msg.modelDir)
      return encodeVector(await engine.embedText(msg.text))
    }
    case 'clip-image': {
      const engine = await loadClipEngine(msg.modelDir)
      return encodeVector(await engine.embedImage(readFileSync(msg.path)))
    }
    case 'clip-both': {
      // 一次前向同时出文本与图像向量（embedBoth）：索引重建省掉一次双塔推理。
      // 图片解码/推理失败不能连累文本向量：坏图/WebP 跳过 pixelValues，照常出文本
      const engine = await loadClipEngine(msg.modelDir)
      const { decodeImage, imageToTensor } = await import('../runtime/tools/clipEngine')
      let pixelValues: Float32Array | undefined
      let imageError: string | undefined
      if (msg.path) {
        try {
          pixelValues = imageToTensor(decodeImage(readFileSync(msg.path)))
        } catch (err) {
          imageError = err instanceof Error ? err.message : String(err)
        }
      }
      const both = await engine.embedBoth({ text: msg.text, pixelValues })
      return {
        ...(both.text ? { text: encodeVector(both.text) } : {}),
        ...(both.image ? { image: encodeVector(both.image) } : {}),
        ...(imageError ? { imageError } : {})
      }
    }
    case 'text-embed': {
      const engine = await loadTextEmbedEngine(msg.modelDir)
      const vectors = await engine.embedBatch(msg.texts)
      return vectors.map((vec) => encodeVector(vec))
    }
    default:
      throw new Error(`未知的计算任务：${(msg as { kind?: string }).kind ?? '（空）'}`)
  }
}

// compute worker：承接主进程的 CPU 密集任务，避免阻塞 Electron 主线程。
// CLIP 推理串行排队：单 session 并发 run 与 half 切换存在竞态
let clipQueue: Promise<void> = Promise.resolve()

parentPort?.on('message', (msg: Request) => {
  if (!msg || typeof msg.id !== 'number') return
  const run = (): Promise<void> =>
    handle(msg)
      .then((result) => {
        parentPort?.postMessage({ id: msg.id, ok: true, result })
      })
      .catch((err) => {
        parentPort?.postMessage({
          id: msg.id,
          ok: false,
          error: err instanceof Error ? err.message : String(err)
        })
      })
  if (msg.kind.startsWith('clip') || msg.kind === 'text-embed') {
    clipQueue = clipQueue.then(run, run)
  } else {
    void run()
  }
})
