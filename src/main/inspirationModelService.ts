import {
  createReadStream,
  createWriteStream,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
  type Dirent
} from 'node:fs'
import type { WriteStream } from 'node:fs'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import type {
  ClipModelDownloadProgress,
  ClipModelStatus,
  InspirationIndexRecord,
  InspirationRebuildProgress,
  InspirationRebuildResult
} from '@shared/protocol'
import {
  CLIP_MODEL_FILES,
  CLIP_MODEL_ID,
  CLIP_MODEL_TOTAL_BYTES,
  clipDownloadUrl,
  resolveClipMirrorBase
} from '@shared/clipModel'
import { encodeVector, isClipModelReady } from '../runtime/tools/clipVectors'
import { clipEmbedBoth } from './clipCompute'
import { assertSafeResultUrl } from '../runtime/tools/resultDownloadGuard'

/**
 * 灵感库向量模型管理 + 应用内重建索引（设置页「本地规范知识库」页签的后端）。
 *
 * - 模型管理：Chinese-CLIP ViT-B/16 ONNX（Xenova 转换版，MIT）不打包进安装包，
 *   首次使用时从 HuggingFace 原始来源下载到 userData 模型目录，之后完全离线。
 * - 重建索引：扫描灵感库目录内的三类来源（与离线生成器 build-inspiration-index-v2.mjs 同口径）：
 *   ① catalog.json（素材库清单）→ asset；② dataset-photo-render.jsonl（+ dataset-clean.jsonl /
 *   typed_indices.json / imgs/）→ recipe；③ 散文件（图片→recipe、模型/HDRI→asset，贴图目录合并为一条 asset）。
 *   模型就绪时同步算文本/图像向量写入索引；未就绪时只写关键词元数据并在结果里注明。
 */
const INDEX_OUT = 'inspiration-index.json'
const MAX_REPORTED_ERRORS = 50

// ---------------------------------------------------------------- 模型状态 / 下载
interface DownloadState {
  dir: string
  file: string
  downloadedBytes: number
  totalBytes: number
}

let downloadState: DownloadState | null = null
let downloadInFlight: Promise<ClipModelStatus> | null = null
let downloadAbort: AbortController | null = null
let downloadGeneration = 0
let downloadAborted = false
let rebuildInFlight: Promise<InspirationRebuildResult> | null = null
let vectorFailureCount = 0

export function cancelClipModelDownload(): boolean {
  if (!downloadAbort) return false
  downloadGeneration += 1
  downloadAborted = true
  downloadAbort.abort()
  downloadAbort = null
  downloadState = null
  return true
}

export function getClipModelStatus(modelDir: string): ClipModelStatus {
  const dir = modelDir?.trim() ?? ''
  const files = CLIP_MODEL_FILES.map((spec) => {
    const p = dir ? join(dir, spec.name) : ''
    const present = Boolean(p) && existsSync(p)
    return {
      name: spec.name,
      present,
      ...(present ? { sizeBytes: statSync(p).size } : {})
    }
  })
  const requiredOk = CLIP_MODEL_FILES.filter((f) => f.required).every((spec) => {
    const s = files.find((f) => f.name === spec.name)
    return Boolean(s?.present) && (s?.sizeBytes ?? 0) >= spec.expectedBytes * 0.99
  })
  const downloading = downloadState && downloadState.dir === dir ? downloadState : null
  return {
    state: downloading ? 'downloading' : requiredOk ? 'ready' : 'missing',
    modelDir: dir,
    files,
    sizeBytes: files.reduce((sum, f) => sum + (f.sizeBytes ?? 0), 0),
    ...(downloading
      ? {
          download: {
            file: downloading.file,
            downloadedBytes: downloading.downloadedBytes,
            totalBytes: downloading.totalBytes
          }
        }
      : {})
  }
}

/** 模型权重较大，Windows 上刚关闭的句柄可能仍被占用；删除失败时重试。 */
async function removeWithRetry(filePath: string): Promise<void> {
  await new Promise<void>((resolve) => {
    let retries = 0
    const tryRemove = (): void => {
      try {
        rmSync(filePath, { force: true })
        resolve()
      } catch {
        if (retries++ < 5) setTimeout(tryRemove, 100)
        else resolve()
      }
    }
    tryRemove()
  })
}

async function sha256OfFile(filePath: string): Promise<string> {
  const hash = createHash('sha256')
  await new Promise<void>((resolve, reject) => {
    const stream = createReadStream(filePath)
    stream.on('data', (chunk) => hash.update(chunk))
    stream.once('error', reject)
    stream.once('end', () => resolve())
  })
  return hash.digest('hex')
}

async function waitForClose(stream: WriteStream): Promise<void> {
  await new Promise<void>((resolve) => {
    if (stream.closed) return resolve()
    stream.once('close', resolve)
  })
}

export async function downloadClipModel(
  input:
    | string
    | { modelDir: string; mirror?: 'huggingface' | 'hf-mirror' | 'custom'; customUrl?: string },
  onProgress?: (p: ClipModelDownloadProgress) => void
): Promise<ClipModelStatus> {
  const opts = typeof input === 'string' ? { modelDir: input } : input
  const dir = opts.modelDir?.trim() ?? ''
  if (!dir) throw new Error('向量模型目录为空')
  if (downloadInFlight) {
    if (downloadAborted) await downloadInFlight.catch(() => undefined)
    else return downloadInFlight
  }
  const generation = downloadGeneration
  downloadAborted = false
  const masterAbort = new AbortController()
  downloadAbort = masterAbort
  const customBase =
    process.env.DESIGN_AGENT_CLIP_MODEL_BASE?.trim() ||
    resolveClipMirrorBase(opts.mirror, opts.customUrl)
  downloadInFlight = (async () => {
    mkdirSync(dir, { recursive: true })
    let completedBytes = 0
    try {
      for (const spec of CLIP_MODEL_FILES) {
        if (masterAbort.signal.aborted) throw new Error('已取消下载向量模型')
        const dest = join(dir, spec.name)
        if (existsSync(dest) && statSync(dest).size >= spec.expectedBytes * 0.99) {
          const existingDigest = await sha256OfFile(dest).catch(() => '')
          if (existingDigest === spec.sha256) {
            completedBytes += spec.expectedBytes
            continue
          }
          rmSync(dest, { force: true })
        }
        const url = clipDownloadUrl(spec.url, customBase)
        let curUrl = url
        let resp: Response | undefined
        let fetchError: unknown
        for (let redirectCount = 0; redirectCount <= 5; redirectCount++) {
          assertSafeResultUrl(curUrl)
          const connectAbort = new AbortController()
          const onMasterAbort = (): void => connectAbort.abort()
          masterAbort.signal.addEventListener('abort', onMasterAbort, { once: true })
          const connectTimer = setTimeout(() => connectAbort.abort(), 30000)
          try {
            resp = await mainFetch(curUrl, { signal: connectAbort.signal, redirect: 'manual' })
            fetchError = undefined
          } catch (err: unknown) {
            resp = undefined
            fetchError = err
          } finally {
            clearTimeout(connectTimer)
            masterAbort.signal.removeEventListener('abort', onMasterAbort)
          }
          if (fetchError) break
          const status = resp?.status ?? 0
          if (status >= 300 && status < 400) {
            const location = resp?.headers.get('location')
            if (!location || redirectCount === 5) {
              fetchError = new Error(`下载地址重定向次数过多或缺少 Location（HTTP ${status}）`)
              break
            }
            let next: URL
            try {
              next = new URL(location, curUrl)
            } catch {
              fetchError = new Error(`下载地址返回非法重定向地址：${location.slice(0, 160)}`)
              break
            }
            if (next.protocol !== 'https:') {
              fetchError = new Error(`重定向地址协议不允许：${next.protocol}`)
              break
            }
            curUrl = next.toString()
            continue
          }
          break
        }
        if (fetchError) {
          if (masterAbort.signal.aborted) throw new Error('已取消下载向量模型')
          throw new Error(
            `连接下载地址失败（${spec.name}）：${fetchError instanceof Error ? fetchError.message : String(fetchError)}（可在下方切换国内镜像 hf-mirror.com 后重试）`
          )
        }
        if (!resp?.ok || !resp.body) {
          throw new Error(`下载 ${spec.name} 失败（HTTP ${resp?.status ?? 0}）：请检查网络或切换镜像源后重试`)
        }
        const total = Number(resp.headers.get('content-length')) || spec.expectedBytes
        const hardLimit = spec.expectedBytes + 1024 * 1024
        if (total > hardLimit || Number(resp.headers.get('content-length')) > hardLimit) {
          throw new Error(`下载 ${spec.name} 体积异常（声明 ${total} bytes，超过上限 ${hardLimit} bytes）`)
        }
        downloadState = { dir, file: spec.name, downloadedBytes: 0, totalBytes: total }
        const tmp = `${dest}.part`
        let streamError: Error | null = null
        const out = createWriteStream(tmp)
        const onWriteError = (err: Error): void => {
          streamError = err
        }
        out.on('error', onWriteError)
        const reader = resp.body.getReader()
        let got = 0
        const readChunk = async () => {
          let idle: NodeJS.Timeout | undefined
          let onCancel: (() => void) | undefined
          try {
            return await Promise.race([
              reader.read(),
              new Promise<never>((_, rej) => {
                idle = setTimeout(
                  () => rej(new Error(`下载 ${spec.name} 超过 60 秒没有收到数据，请检查网络后重试`)),
                  60000
                )
                onCancel = () => rej(new Error('已取消下载向量模型'))
                if (masterAbort.signal.aborted) onCancel()
                else masterAbort.signal.addEventListener('abort', onCancel, { once: true })
              })
            ])
          } finally {
            clearTimeout(idle)
            if (onCancel) masterAbort.signal.removeEventListener('abort', onCancel)
          }
        }
        try {
          for (;;) {
            const { done, value } = await readChunk()
            if (done) break
            got += value.byteLength
            if (got > hardLimit) {
              throw new Error(`下载 ${spec.name} 超过体积上限 ${hardLimit} bytes，已中止以防磁盘被打满`)
            }
            if (downloadState && downloadState.dir === dir) {
              downloadState.downloadedBytes = got
            }
            onProgress?.({
              file: spec.name,
              downloadedBytes: got,
              totalBytes: total,
              overallRatio: Math.min(1, (completedBytes + got) / CLIP_MODEL_TOTAL_BYTES)
            })
            if (!out.write(Buffer.from(value))) {
              await new Promise<void>((res, rej) => {
                const onDrain = (): void => {
                  cleanup()
                  res()
                }
                const onFail = (err: Error): void => {
                  cleanup()
                  rej(err)
                }
                const cleanup = (): void => {
                  out.off('drain', onDrain)
                  out.off('error', onFail)
                }
                out.once('drain', onDrain)
                out.once('error', onFail)
              })
            }
            if (streamError) throw streamError
          }
          await new Promise<void>((res, rej) => {
            const onFail = (err: Error): void => rej(err)
            out.once('error', onFail)
            out.end(() => {
              out.off('error', onFail)
              res()
            })
          })
          await new Promise<void>((resolve) => {
            if (out.closed) return resolve()
            out.once('close', resolve)
          })
        } catch (downloadErr) {
          void reader.cancel().catch(() => undefined)
          out.destroy()
          await waitForClose(out)
          out.off('error', onWriteError)
          await removeWithRetry(tmp)
          throw downloadErr
        }
        await waitForClose(out)
        out.off('error', onWriteError)
        const digest = await sha256OfFile(tmp).catch(() => '')
        if (digest !== spec.sha256) {
          await removeWithRetry(tmp)
          throw new Error(`下载 ${spec.name} 校验失败（SHA-256 不匹配），请重试`)
        }
        renameSync(tmp, dest)
        completedBytes += total
      }
    } finally {
      if (generation === downloadGeneration) {
        downloadState = null
        downloadInFlight = null
        downloadAborted = false
      }
      if (downloadAbort === masterAbort) downloadAbort = null
    }
    return getClipModelStatus(dir)
  })()
  return downloadInFlight
}

// ---------------------------------------------------------------- 索引重建
import { scanFolder } from './inspirationScan'
import { mainFetch } from './netFetch'
export async function rebuildInspirationIndex(params: {
  folder: string
  clipModelDir?: string
  onProgress?: (p: InspirationRebuildProgress) => void
}): Promise<InspirationRebuildResult> {
  if (rebuildInFlight) return rebuildInFlight
  rebuildInFlight = doRebuildInspirationIndex(params).finally(() => {
    rebuildInFlight = null
  })
  return rebuildInFlight
}
async function doRebuildInspirationIndex(params: {
  folder: string
  clipModelDir?: string
  onProgress?: (p: InspirationRebuildProgress) => void
}): Promise<InspirationRebuildResult> {
  const started = Date.now()
  const folder = params.folder?.trim() ?? ''
  const base: Omit<InspirationRebuildResult, 'ok' | 'elapsedMs'> = {
    folder,
    recordCount: 0,
    recipeCount: 0,
    assetCount: 0,
    textVectorCount: 0,
    imageVectorCount: 0,
    vectorsComputed: false,
    errors: [],
    errorCount: 0
  }
  const finish = (partial: Partial<InspirationRebuildResult>): InspirationRebuildResult => ({
    ...base,
    ok: false,
    ...partial,
    elapsedMs: Date.now() - started
  })
  if (!folder || !existsSync(folder) || !statSync(folder).isDirectory()) {
    return finish({ error: `灵感库目录不存在或不是文件夹：${folder || '（空）'}` })
  }
  params.onProgress?.({ phase: 'scan', done: 0, total: 0 })
  const { records, imagePaths, errors } = scanFolder(folder)
  if (records.length === 0) {
    return finish({
      errors: errors.slice(0, MAX_REPORTED_ERRORS),
      errorCount: errors.length,
      error:
        '未在该目录找到可索引的素材：需要 catalog.json（素材清单）、dataset-photo-render.jsonl（配方导出）或散放的图片/模型文件'
    })
  }
  // 向量：模型就绪才算；未就绪只写元数据并在结果里注明（vectorsComputed=false）
  const clipDir = params.clipModelDir?.trim() ?? ''
  const vectorsEnabled = isClipModelReady(clipDir)
  let textVectorCount = 0
  let imageVectorCount = 0
  vectorFailureCount = 0
  if (vectorsEnabled) {
    const textForRecord = (rec: InspirationIndexRecord): string =>
      [
        rec.title,
        (rec.tags ?? []).join(' '),
        rec.style ?? '',
        rec.buildingType ?? '',
        Object.keys(rec.channels ?? {}).join(' '),
        (rec.prompt ?? '').slice(0, 400)
      ]
        .filter(Boolean)
        .join(' ')
    // 每条记录一次 embedBoth：文本 + 图像共用一次双塔前向，避免先空跑
    // embedText（ViT 白算）再 embedImage 的 2× 推理
    for (let i = 0; i < records.length; i++) {
      if (vectorFailureCount >= 2) break
      const rec = records[i]
      const img = imagePaths[i]
      try {
        const both = await clipEmbedBoth(clipDir, textForRecord(rec), img ?? undefined)
        vectorFailureCount = 0
        if (both.text) {
          rec.textVector = encodeVector(both.text)
          textVectorCount += 1
        }
        if (both.image) {
          rec.imageVector = encodeVector(both.image)
          imageVectorCount += 1
        }
        // 坏图/WebP 解码失败：文本向量保留，图像侧单独记错误
        if (both.imageError) {
          errors.push({ path: img ?? rec.id, error: `图像向量失败：${both.imageError}` })
        }
      } catch (err) {
        vectorFailureCount += 1
        errors.push({
          path: img ?? rec.id,
          error: vectorFailureCount >= 2
            ? `图文向量连续失败，已停止后续向量化（最后错误：${err instanceof Error ? err.message : String(err)}）`
            : `图文向量失败：${err instanceof Error ? err.message : String(err)}`
        })
        if (vectorFailureCount >= 2) {
          errors.push({ path: clipDir, error: 'CLIP 模型连续加载/推理失败，本次索引仅含关键词元数据' })
        }
      }
      if ((i + 1) % 25 === 0 || i === records.length - 1) {
        params.onProgress?.({ phase: 'vectors', done: i + 1, total: records.length })
      }
    }
  }
  params.onProgress?.({ phase: 'write', done: records.length, total: records.length })
  // 以实际产出为准：模型文件在但加载/推理全失败时不能谎报「已算向量」
  const vectorsComputed = vectorsEnabled && textVectorCount + imageVectorCount > 0
  const index = {
    version: 2,
    generatedAt: new Date().toISOString(),
    recordCount: records.length,
    ...(vectorsComputed ? { vectorModel: CLIP_MODEL_ID, vectorDim: 512 } : {}),
    records
  }
  const outPath = join(folder, INDEX_OUT)
  const tmpPath = join(folder, `${INDEX_OUT}.${process.pid}.${Date.now()}.tmp`)
  try {
    writeFileSync(tmpPath, JSON.stringify(index), 'utf8')
    renameSync(tmpPath, outPath)
  } catch (err) {
    try { rmSync(tmpPath, { force: true }) } catch { /* 临时文件已不存在或被占用 */ }
    throw err
  }
  return finish({
    ok: true,
    recordCount: records.length,
    recipeCount: records.filter((r) => r.kind === 'recipe').length,
    assetCount: records.filter((r) => r.kind === 'asset').length,
    textVectorCount,
    imageVectorCount,
    vectorsComputed,
    errors: errors.slice(0, MAX_REPORTED_ERRORS),
    errorCount: errors.length,
    ...(vectorsComputed
      ? {}
      : {
          error: isClipModelReady(clipDir)
            ? '向量模型加载失败，本次索引仅含关键词元数据'
            : '本地向量模型未下载，本次索引仅含关键词元数据（下载模型后再次重建即可补齐向量）'
        })
  })
}
