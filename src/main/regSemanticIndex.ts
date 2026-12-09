import { createHash } from 'node:crypto'
import { mkdirSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  REG_SEMANTIC_MANIFEST_FILE,
  REG_SEMANTIC_SNIPPET_CHARS,
  REG_SEMANTIC_VECTORS_FILE,
  REG_SEMANTIC_VERSION,
  regSemanticKey,
  semanticIndexDirName,
  type RegSemanticBuildProgress,
  type RegSemanticEntry,
  type RegSemanticManifest
} from '@shared/regSemantic'
import { TEXT_EMBED_DIM, TEXT_EMBED_MODEL_ID } from '@shared/textEmbedModel'
import { textEmbedMany } from './textEmbedCompute'
import { loadRegulationChunks } from './regulationClauseService'
import { loadRegSemanticIndex, readRegSemanticStatus, invalidateRegSemanticCache } from '../runtime/tools/regSemanticStore'

const EMBED_BATCH = 16

export interface RegSemanticPaths {
  dir: string
  manifestPath: string
  vectorsPath: string
}

export function regSemanticPaths(userData: string, folder: string): RegSemanticPaths {
  const dir = join(userData, 'reg-semantic', semanticIndexDirName(folder))
  return {
    dir,
    manifestPath: join(dir, REG_SEMANTIC_MANIFEST_FILE),
    vectorsPath: join(dir, REG_SEMANTIC_VECTORS_FILE)
  }
}

export interface RegSemanticBuildState {
  running: boolean
  phase: RegSemanticBuildProgress['phase'] | 'idle'
  done: number
  total: number
  error?: string
}

let buildState: RegSemanticBuildState = { running: false, phase: 'idle', done: 0, total: 0 }

export function getRegSemanticBuildState(): RegSemanticBuildState {
  return { ...buildState }
}

export interface BuildRegSemanticOptions {
  userData: string
  folder: string
  modelDir: string
  onProgress?: (progress: RegSemanticBuildProgress) => void
}

export interface BuildRegSemanticResult {
  ok: boolean
  count: number
  embedded: number
  reused: number
  error?: string
}

/**
 * 构建/增量更新语义侧车：
 * 直接读规范库目录里的整理语料包（JSON / HTML 底本）→ 按正文哈希复用旧向量 → 只嵌入新增/变更条。
 */
export async function buildRegSemanticIndex(
  options: BuildRegSemanticOptions
): Promise<BuildRegSemanticResult> {
  if (buildState.running) return { ok: false, count: 0, embedded: 0, reused: 0, error: '语义索引正在构建中' }
  buildState = { running: true, phase: 'export', done: 0, total: 0 }
  const report = (phase: RegSemanticBuildProgress['phase'], done: number, total: number): void => {
    buildState = { running: true, phase, done, total }
    options.onProgress?.({ phase, done, total })
  }
  const paths = regSemanticPaths(options.userData, options.folder)
  try {
    mkdirSync(paths.dir, { recursive: true })
    report('export', 0, 0)
    const chunks = await loadRegulationChunks(options.folder)
    const unique = new Map<string, (typeof chunks)[number]>()
    for (const chunk of chunks) {
      const key = regSemanticKey({
        sourceFile: chunk.sourceFile ?? '',
        pageNo: chunk.pageNo ?? 0,
        clauseId: chunk.clauseId,
        cite: chunk.cite
      })
      if (!unique.has(key)) unique.set(key, chunk)
    }
    const list = [...unique.entries()].filter(([, chunk]) => chunk.text.trim().length > 0)
    if (list.length === 0) {
      throw new Error('语料里没有可嵌入的正文（请确认规范库目录里有整理好的语料包）')
    }

    const previous = loadRegSemanticIndex(paths.dir)
    const oldByKey = new Map(previous?.manifest.entries.map((entry) => [entry.key, entry]) ?? [])
    const vectors = new Float32Array(list.length * TEXT_EMBED_DIM)
    const entries: RegSemanticEntry[] = []
    const pending: Array<{ index: number; text: string; key: string; hash: string }> = []
    let reused = 0

    list.forEach(([key, chunk], index) => {
      const hash = createHash('sha1').update(chunk.text).digest('hex')
      const old = oldByKey.get(key)
      if (old && old.hash === hash && previous) {
        vectors.set(previous.vectors.subarray(old.offset, old.offset + TEXT_EMBED_DIM), index * TEXT_EMBED_DIM)
        reused += 1
      } else {
        pending.push({ index, text: chunk.text, key, hash })
      }
      entries.push({
        key,
        sourceFile: chunk.sourceFile ?? '',
        pageNo: chunk.pageNo ?? 0,
        clauseId: chunk.clauseId,
        cite: chunk.cite,
        standardName: chunk.standardName,
        standardNo: chunk.standardNo,
        validityStatus: chunk.validityStatus,
        isMandatory: Boolean(chunk.isMandatory),
        hash,
        offset: index * TEXT_EMBED_DIM,
        text: chunk.text.slice(0, REG_SEMANTIC_SNIPPET_CHARS)
      })
    })

    report('embed', 0, pending.length)
    for (let start = 0; start < pending.length; start += EMBED_BATCH) {
      const batch = pending.slice(start, start + EMBED_BATCH)
      const embedded = await textEmbedMany(
        options.modelDir,
        batch.map((item) => item.text)
      )
      batch.forEach((item, i) => {
        const vec = embedded[i]
        if (vec && vec.length === TEXT_EMBED_DIM) {
          vectors.set(vec, item.index * TEXT_EMBED_DIM)
        }
      })
      report('embed', Math.min(pending.length, start + batch.length), pending.length)
    }

    report('write', 0, 1)
    writeFileSync(paths.vectorsPath, Buffer.from(vectors.buffer, vectors.byteOffset, vectors.byteLength))
    const manifest: RegSemanticManifest = {
      version: REG_SEMANTIC_VERSION,
      model: TEXT_EMBED_MODEL_ID,
      dim: TEXT_EMBED_DIM,
      count: entries.length,
      builtAt: new Date().toISOString(),
      entries
    }
    const tmpManifest = `${paths.manifestPath}.tmp`
    writeFileSync(tmpManifest, JSON.stringify(manifest), 'utf8')
    renameSync(tmpManifest, paths.manifestPath)
    invalidateRegSemanticCache()
    report('write', 1, 1)
    buildState = { running: false, phase: 'idle', done: 0, total: 0 }
    return { ok: true, count: entries.length, embedded: pending.length, reused }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    buildState = { running: false, phase: 'idle', done: 0, total: 0, error: message }
    return { ok: false, count: 0, embedded: 0, reused: 0, error: message }
  }
}

export function getRegSemanticStatus(userData: string, folder: string) {
  if (!folder) return { ready: false, count: 0 }
  return readRegSemanticStatus(regSemanticPaths(userData, folder).dir)
}
