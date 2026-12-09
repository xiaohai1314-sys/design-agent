import { existsSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import {
  REG_SEMANTIC_MANIFEST_FILE,
  REG_SEMANTIC_VECTORS_FILE,
  REG_SEMANTIC_VERSION,
  type RegSemanticEntry,
  type RegSemanticIndexStatus,
  type RegSemanticManifest
} from '@shared/regSemantic'
import { TEXT_EMBED_DIM, TEXT_EMBED_MODEL_ID } from '@shared/textEmbedModel'

interface LoadedIndex {
  manifest: RegSemanticManifest
  vectors: Float32Array
}

let cache: { dir: string; stamp: string; loaded: LoadedIndex } | null = null

/** 索引刚写完时主动失效：同一次重建里文件大小可能不变，单靠 mtime 有极小概率读到旧缓存 */
export function invalidateRegSemanticCache(): void {
  cache = null
}

/** 读取侧车索引；文件变更按 mtime/size 失效缓存 */
export function loadRegSemanticIndex(dir: string | undefined): LoadedIndex | null {
  if (!dir) return null
  const manifestPath = join(dir, REG_SEMANTIC_MANIFEST_FILE)
  const vectorsPath = join(dir, REG_SEMANTIC_VECTORS_FILE)
  try {
    if (!existsSync(manifestPath) || !existsSync(vectorsPath)) return null
    const manifestStat = statSync(manifestPath)
    const vectorsStat = statSync(vectorsPath)
    const stamp = `${manifestStat.size}:${manifestStat.mtimeMs}:${vectorsStat.size}:${vectorsStat.mtimeMs}`
    if (cache && cache.dir === dir && cache.stamp === stamp) return cache.loaded
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as RegSemanticManifest
    if (
      manifest.version !== REG_SEMANTIC_VERSION ||
      manifest.dim !== TEXT_EMBED_DIM ||
      manifest.model !== TEXT_EMBED_MODEL_ID ||
      !Array.isArray(manifest.entries)
    ) {
      return null
    }
    const bytes = manifest.count * TEXT_EMBED_DIM * 4
    const buffer = readFileSync(vectorsPath)
    if (buffer.byteLength < bytes) return null
    const copy = buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + bytes)
    const vectors = new Float32Array(copy)
    const loaded = { manifest, vectors }
    cache = { dir, stamp, loaded }
    return loaded
  } catch {
    return null
  }
}

/** 余弦相似度 top-K（向量在写入时已 L2 归一化，点积即余弦） */
export function searchRegSemantic(
  dir: string | undefined,
  queryVector: Float32Array,
  topK = 30
): Array<{ entry: RegSemanticEntry; score: number }> {
  const loaded = loadRegSemanticIndex(dir)
  if (!loaded || queryVector.length !== TEXT_EMBED_DIM) return []
  const { manifest, vectors } = loaded
  const scored: Array<{ entry: RegSemanticEntry; score: number }> = []
  for (const entry of manifest.entries) {
    let dot = 0
    const base = entry.offset
    for (let i = 0; i < TEXT_EMBED_DIM; i++) dot += queryVector[i] * vectors[base + i]
    scored.push({ entry, score: dot })
  }
  scored.sort((a, b) => b.score - a.score)
  return scored.slice(0, Math.max(1, topK))
}

export function readRegSemanticStatus(dir: string | undefined): RegSemanticIndexStatus {
  const loaded = loadRegSemanticIndex(dir)
  return loaded
    ? {
        ready: true,
        count: loaded.manifest.count,
        builtAt: loaded.manifest.builtAt,
        model: loaded.manifest.model
      }
    : { ready: false, count: 0 }
}
