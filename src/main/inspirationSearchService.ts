import type { InspirationHit } from '@shared/protocol'
import { cosine, decodeVector, isClipModelReady } from '../runtime/tools/clipVectors'
import {
  loadInspirationIndex,
  scoreInspirationRecord,
  toInspirationHit,
  tokenizeInspirationQuery
} from '../runtime/tools/inspirationSearchCore'
import { clipEmbedText } from './clipCompute'

export interface LocalInspirationSearchResult {
  ok: boolean
  folder?: string
  indexTotal: number
  total: number
  vectorUsed: boolean
  hits: InspirationHit[]
  error?: string
}

export async function searchLocalInspiration(params: {
  folder?: string
  clipModelDir?: string
  query: string
  kind?: 'recipe' | 'asset'
  limit?: number
}): Promise<LocalInspirationSearchResult> {
  const folder = typeof params.folder === 'string' ? params.folder.trim() : ''
  const q = typeof params.query === 'string' ? params.query.trim().slice(0, 500) : ''
  const limit = Number.isFinite(params.limit)
    ? Math.max(1, Math.min(60, Math.floor(params.limit!)))
    : 24
  if (!folder) {
    return {
      ok: false,
      indexTotal: 0,
      total: 0,
      vectorUsed: false,
      hits: [],
      error: '尚未配置本地灵感/素材库目录（可在「设置 → 本地规范知识库」配置）'
    }
  }
  const records = loadInspirationIndex(folder)
  if (!records) {
    return {
      ok: false,
      folder,
      indexTotal: 0,
      total: 0,
      vectorUsed: false,
      hits: [],
      error: '目录内尚无可用灵感索引（inspiration-index.json），请先在设置页点击「重建索引」'
    }
  }
  const filtered = params.kind ? records.filter((r) => r.kind === params.kind) : records
  if (!q) {
    return {
      ok: true,
      folder,
      indexTotal: records.length,
      total: filtered.length,
      vectorUsed: false,
      hits: filtered.slice(0, limit).map((rec) => toInspirationHit(folder, rec, 0))
    }
  }

  let queryVec: Float32Array | null = null
  const hasVectors = filtered.some((rec) => Boolean(decodeVector(rec.textVector) || decodeVector(rec.imageVector)))
  const clipDir = params.clipModelDir?.trim() ?? ''
  if (hasVectors && clipDir && isClipModelReady(clipDir)) {
    try {
      queryVec = await clipEmbedText(clipDir, q)
    } catch {
      queryVec = null
    }
  }

  const tokens = tokenizeInspirationQuery(q)
  const scored: Array<{ rec: (typeof filtered)[number]; score: number }> = []
  let vectorUsed = false
  for (const rec of filtered) {
    const kw = scoreInspirationRecord(rec, tokens, q)
    let semCos = -1
    if (queryVec) {
      const tv = decodeVector(rec.textVector)
      if (tv) semCos = Math.max(semCos, cosine(queryVec, tv))
      const iv = decodeVector(rec.imageVector)
      if (iv) semCos = Math.max(semCos, cosine(queryVec, iv))
    }
    const score = kw + (semCos > 0 ? 25 * semCos : 0)
    if ((kw > 0 || semCos >= 0.24) && score > 0) {
      if (semCos > 0) vectorUsed = true
      scored.push({ rec, score })
    }
  }
  scored.sort((a, b) => b.score - a.score)
  return {
    ok: true,
    folder,
    indexTotal: records.length,
    total: scored.length,
    vectorUsed,
    hits: scored.slice(0, limit).map((x) => toInspirationHit(folder, x.rec, x.score))
  }
}
