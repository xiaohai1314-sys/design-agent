import { readFileSync } from 'node:fs'
import { parentPort } from 'node:worker_threads'
import type { ClipEngine } from '../runtime/tools/clipEngine'
import { decodeDxfBuffer, parseDxfPreview } from './cadParse'
import { convertModelToGlb } from './modelConvert'
import { encodeVector, isClipModelReady } from '../runtime/tools/clipVectors'

interface RequestBase {
  id: number
}

type Request =
  | (RequestBase & { kind: 'dxf'; path: string })
  | (RequestBase & { kind: 'model'; filePath: string; cacheDir: string })
  | (RequestBase & { kind: 'clip-text'; modelDir: string; text: string })
  | (RequestBase & { kind: 'clip-image'; modelDir: string; path: string })
  | (RequestBase & { kind: 'clip-both'; modelDir: string; text: string; path?: string })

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

async function handle(msg: Request): Promise<unknown> {
  switch (msg.kind) {
    case 'dxf':
      return parseDxfPreview(decodeDxfBuffer(readFileSync(msg.path)))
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
      // 一次前向同时出文本与图像向量（embedBoth）：索引重建省掉一次双塔推理
      const engine = await loadClipEngine(msg.modelDir)
      const { decodeImage, imageToTensor } = await import('../runtime/tools/clipEngine')
      const pixelValues = msg.path ? imageToTensor(decodeImage(readFileSync(msg.path))) : undefined
      const both = await engine.embedBoth({ text: msg.text, pixelValues })
      return {
        ...(both.text ? { text: encodeVector(both.text) } : {}),
        ...(both.image ? { image: encodeVector(both.image) } : {})
      }
    }
    default:
      throw new Error(`未知的计算任务：${(msg as { kind?: string }).kind ?? '（空）'}`)
  }
}

// compute worker：承接主进程的 CPU 密集任务，避免阻塞 Electron 主线程
parentPort?.on('message', (msg: Request) => {
  if (!msg || typeof msg.id !== 'number') return
  void handle(msg)
    .then((result) => parentPort?.postMessage({ id: msg.id, ok: true, result }))
    .catch((err) =>
      parentPort?.postMessage({
        id: msg.id,
        ok: false,
        error: err instanceof Error ? err.message : String(err)
      })
    )
})
