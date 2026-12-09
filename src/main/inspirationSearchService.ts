import type { InspirationHit } from '@shared/protocol'
import { cosine, isClipModelReady } from '../runtime/tools/clipVectors'
import {
  inspirationVectors,
  loadInspirationIndex,
  scoreInspirationRecord,
  toInspirationHit,
  tokenizeInspirationQuery
} from '../runtime/tools/inspirationSearchCore'
import { clipEmbedImage, clipEmbedText } from './clipCompute'

export interface LocalInspirationSearchResult {
  ok: boolean
  folder?: string
  indexTotal: number
  total: number
  vectorUsed: boolean
  /** 本次是否真的用参考图算了图像相似度 */
  imageUsed: boolean
  hits: InspirationHit[]
  error?: string
}

export async function searchLocalInspiration(params: {
  folder?: string
  clipModelDir?: string
  query: string
  /** 以图搜图：参考图路径（主进程已做读路径授权） */
  imagePath?: string
  kind?: 'recipe' | 'asset'
  limit?: number
}): Promise<LocalInspirationSearchResult> {
  const folder = typeof params.folder === 'string' ? params.folder.trim() : ''
  const q = typeof params.query === 'string' ? params.query.trim().slice(0, 500) : ''
  const imagePath = typeof params.imagePath === 'string' ? params.imagePath.trim() : ''
  const limit = Number.isFinite(params.limit)
    ? Math.max(1, Math.min(60, Math.floor(params.limit!)))
    : 24
  if (!folder) {
    return {
      ok: false,
      indexTotal: 0,
      total: 0,
      vectorUsed: false,
      imageUsed: false,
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
      imageUsed: false,
      hits: [],
      error: '目录内尚无可用灵感索引（inspiration-index.json），请先在设置页点击「重建索引」'
    }
  }
  const filtered = params.kind ? records.filter((r) => r.kind === params.kind) : records
  const clipDir = params.clipModelDir?.trim() ?? ''
  const canUseClip = Boolean(clipDir && isClipModelReady(clipDir))

  let imageVec: Float32Array | null = null
  if (imagePath && canUseClip) {
    try {
      imageVec = await clipEmbedImage(clipDir, imagePath)
    } catch {
      imageVec = null
    }
  }
  if (imagePath && !imageVec) {
    return {
      ok: false,
      folder,
      indexTotal: records.length,
      total: 0,
      vectorUsed: false,
      imageUsed: false,
      hits: [],
      error: '以图搜图未生效：参考图无法解码，或本地向量模型尚未下载/加载失败'
    }
  }

  if (!q && !imageVec) {
    return {
      ok: true,
      folder,
      indexTotal: records.length,
      total: filtered.length,
      vectorUsed: false,
      imageUsed: false,
      hits: filtered.slice(0, limit).map((rec) => toInspirationHit(folder, rec, 0))
    }
  }

  let queryVec: Float32Array | null = null
  if (q) {
    const hasVectors = filtered.some((rec) => {
      const vec = inspirationVectors(rec)
      return Boolean(vec.text || vec.image)
    })
    if (hasVectors && canUseClip) {
      try {
        queryVec = await clipEmbedText(clipDir, q)
      } catch {
        queryVec = null
      }
    }
  }

  const tokens = tokenizeInspirationQuery(q)
  const scored: Array<{ rec: (typeof filtered)[number]; score: number }> = []
  let vectorUsed = false
  for (const rec of filtered) {
    const kw = scoreInspirationRecord(rec, tokens, q)
    const vec = inspirationVectors(rec)
    let semCos = -1
    if (queryVec) {
      if (vec.text) semCos = Math.max(semCos, cosine(queryVec, vec.text))
      if (vec.image) semCos = Math.max(semCos, cosine(queryVec, vec.image))
    }
    let imgCos = -1
    if (imageVec && vec.image) imgCos = cosine(imageVec, vec.image)
    const score = kw + (semCos > 0 ? 25 * semCos : 0) + (imgCos > 0 ? 30 * imgCos : 0)
    if ((kw > 0 || semCos >= 0.24 || imgCos >= 0.5) && score > 0) {
      if (semCos > 0 || imgCos > 0) vectorUsed = true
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
    imageUsed: Boolean(imageVec),
    hits: scored.slice(0, limit).map((x) => toInspirationHit(folder, x.rec, x.score))
  }
}
