import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  TEXT_EMBED_HF_MIRROR_BASE,
  TEXT_EMBED_MODEL_FILES,
  TEXT_EMBED_MODEL_ID,
  textEmbedDownloadUrl,
  textEmbedModelPaths
} from '@shared/textEmbedModel'
import { mainFetch } from './netFetch'

/** 模型放在用户数据目录，不随安装包分发 */
export function resolveTextEmbedModelDir(userData: string): string {
  return join(userData, 'models', TEXT_EMBED_MODEL_ID)
}

export interface TextEmbedDownloadState {
  file: string
  downloadedBytes: number
  totalBytes: number
}

let downloadState: TextEmbedDownloadState | null = null
let downloadInFlight: Promise<{ ok: boolean; error?: string }> | null = null

export function getTextEmbedDownloadState(): TextEmbedDownloadState | null {
  return downloadState ? { ...downloadState } : null
}

/** 主进程只做文件存在性检查，避免把 onnxruntime 拖进启动路径 */
export function getTextEmbedModelReady(dir: string): boolean {
  const { model, vocab } = textEmbedModelPaths(dir)
  try {
    return (
      existsSync(model) &&
      statSync(model).size > 1_000_000 &&
      existsSync(vocab) &&
      statSync(vocab).size > 1000
    )
  } catch {
    return false
  }
}

async function downloadOne(
  dir: string,
  spec: (typeof TEXT_EMBED_MODEL_FILES)[number],
  mirror: boolean
): Promise<void> {
  const dest = join(dir, spec.name)
  if (existsSync(dest) && statSync(dest).size === spec.expectedBytes) return
  const url = textEmbedDownloadUrl(spec.url, mirror ? TEXT_EMBED_HF_MIRROR_BASE : undefined)
  downloadState = { file: spec.name, downloadedBytes: 0, totalBytes: spec.expectedBytes }
  const resp = await mainFetch(url)
  if (!resp.ok) throw new Error(`下载 ${spec.name} 失败（HTTP ${resp.status}）`)
  const finalUrl = resp.url || url
  if (!/^https:/i.test(finalUrl)) throw new Error(`下载 ${spec.name} 被重定向到非 https 地址`)
  const buffer = Buffer.from(await resp.arrayBuffer())
  if (buffer.byteLength !== spec.expectedBytes) {
    throw new Error(`下载 ${spec.name} 大小不符（期望 ${spec.expectedBytes}，实际 ${buffer.byteLength}）`)
  }
  const digest = createHash('sha256').update(buffer).digest('hex')
  if (digest !== spec.sha256) throw new Error(`下载 ${spec.name} 校验失败（SHA-256 不匹配）`)
  const tmp = `${dest}.part`
  writeFileSync(tmp, buffer)
  renameSync(tmp, dest)
  downloadState = {
    file: spec.name,
    downloadedBytes: buffer.byteLength,
    totalBytes: spec.expectedBytes
  }
}

/**
 * 下载/补齐语义模型文件；已存在且大小正确的文件直接跳过。
 * 并发调用复用同一个下载任务，避免两份 24MB 同时写盘。
 */
export function downloadTextEmbedModel(
  dir: string,
  options: { mirror?: boolean } = {}
): Promise<{ ok: boolean; error?: string }> {
  if (downloadInFlight) return downloadInFlight
  downloadInFlight = (async () => {
    try {
      mkdirSync(dir, { recursive: true })
      for (const spec of TEXT_EMBED_MODEL_FILES) {
        await downloadOne(dir, spec, Boolean(options.mirror))
      }
      if (!getTextEmbedModelReady(dir)) throw new Error('模型文件不完整，请重试')
      return { ok: true }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    } finally {
      downloadState = null
      downloadInFlight = null
    }
  })()
  return downloadInFlight
}
