import { readFileSync } from 'node:fs'
import { parentPort } from 'node:worker_threads'
import { decodeDxfBuffer, parseDxfPreview } from './cadParse'

interface DxfRequest {
  id: number
  kind: 'dxf'
  path: string
}

// compute worker：承接主进程的 CPU 密集解析（当前为 DXF），避免阻塞 Electron 主线程
parentPort?.on('message', (msg: DxfRequest) => {
  if (!msg || msg.kind !== 'dxf') return
  try {
    const text = decodeDxfBuffer(readFileSync(msg.path))
    parentPort?.postMessage({ id: msg.id, ok: true, result: parseDxfPreview(text) })
  } catch (err) {
    parentPort?.postMessage({
      id: msg.id,
      ok: false,
      error: err instanceof Error ? err.message : String(err)
    })
  }
})
