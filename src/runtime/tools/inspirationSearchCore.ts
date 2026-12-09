import { existsSync, readFileSync, statSync } from 'node:fs'
import { isAbsolute, join, resolve } from 'node:path'
import type { InspirationHit, InspirationIndexRecord } from '@shared/protocol'
import { isPathWithinRoot } from '@shared/workspacePaths'
import { decodeVector } from './clipVectors'

export const INSPIRATION_INDEX_FILES = ['inspiration-index.json', 'inspiration-index-v2.json']

export function resolveSafeInspirationPath(folder: string, relative: unknown): string | null {
  if (typeof relative !== 'string' || !relative.trim()) return null
  const raw = relative.trim().replace(/\\/g, '/')
  const abs = isAbsolute(raw) ? resolve(raw) : resolve(folder, raw)
  return isPathWithinRoot(folder, abs) ? abs : null
}

interface LoadedIndex {
  mtimeMs: number
  records: InspirationIndexRecord[]
}

const indexCache = new Map<string, LoadedIndex>()

/**
 * 解码后的向量按记录对象缓存：索引记录本身已按 mtime 缓存，同一份索引内的记录对象稳定，
 * 重复查询（以及同一条记录同时参与文本/图像相似度）只解码一次 Base64。
 * 记录随索引缓存淘汰后由 GC 一并回收，不需要额外失效逻辑。
 */
const vectorCache = new WeakMap<
  InspirationIndexRecord,
  { text: Float32Array | null; image: Float32Array | null }
>()

export function inspirationVectors(rec: InspirationIndexRecord): {
  text: Float32Array | null
  image: Float32Array | null
} {
  const cached = vectorCache.get(rec)
  if (cached) return cached
  const decoded = { text: decodeVector(rec.textVector), image: decodeVector(rec.imageVector) }
  vectorCache.set(rec, decoded)
  return decoded
}

function parseIndexFile(indexPath: string): InspirationIndexRecord[] {
  const parsed = JSON.parse(readFileSync(indexPath, 'utf8')) as {
    records?: InspirationIndexRecord[]
  }
  return Array.isArray(parsed.records)
    ? parsed.records.filter(
        (r) => r && typeof r.title === 'string' && (r.kind === 'recipe' || r.kind === 'asset')
      )
    : []
}

function loadIndexFile(indexPath: string): InspirationIndexRecord[] | null {
  try {
    const mtimeMs = statSync(indexPath).mtimeMs
    const cached = indexCache.get(indexPath)
    if (cached && cached.mtimeMs === mtimeMs) return cached.records
    const records = parseIndexFile(indexPath)
    indexCache.set(indexPath, { mtimeMs, records })
    return records
  } catch {
    return null
  }
}

/** 新索引优先；旧 v2 仅在新索引缺失时兜底。每个文件独立缓存，坏文件不影响另一个索引。 */
export function loadInspirationIndex(folder: string): InspirationIndexRecord[] | null {
  for (const name of INSPIRATION_INDEX_FILES) {
    const indexPath = join(folder, name)
    if (!existsSync(indexPath)) continue
    const records = loadIndexFile(indexPath)
    if (records !== null) return records
  }
  return null
}

export function tokenizeInspirationQuery(query: string): string[] {
  const cleaned = query
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\-./]/gu, ' ')
    .trim()
  const words = cleaned.split(/\s+/).filter(Boolean)
  const grams = new Set<string>(words)
  for (const w of words) {
    if (/[一-鿿]/.test(w) && w.length >= 2) {
      for (let i = 0; i <= w.length - 2; i++) grams.add(w.slice(i, i + 2))
      if (w.length >= 3) {
        for (let i = 0; i <= w.length - 3; i++) grams.add(w.slice(i, i + 3))
      }
    }
  }
  return [...grams]
}

export function scoreInspirationRecord(
  rec: InspirationIndexRecord,
  tokens: string[],
  rawQuery: string
): number {
  const title = rec.title.toLowerCase()
  const tags = (rec.tags ?? []).join(' ').toLowerCase()
  const meta = `${rec.style ?? ''} ${rec.buildingType ?? ''}`.toLowerCase()
  const prompt = (rec.prompt ?? '').toLowerCase()
  let score = 0
  const q = rawQuery.toLowerCase()
  if (title.includes(q)) score += 20
  if (tags.includes(q)) score += 12
  for (const t of tokens) {
    const w = t.length >= 3 ? 3 : 1
    if (title.includes(t)) score += w * 2
    if (tags.includes(t)) score += w * 2
    if (meta.includes(t)) score += w
    if (prompt.includes(t)) score += w
  }
  return score
}

export function toInspirationHit(
  folder: string,
  rec: InspirationIndexRecord,
  score: number
): InspirationHit {
  let filePath: string | undefined
  if (rec.localPath) {
    const abs = resolveSafeInspirationPath(folder, rec.localPath)
    if (abs && existsSync(abs)) filePath = abs
  }
  let channels: Record<string, string> | undefined
  if (rec.channels && filePath) {
    const resolved: Record<string, string> = {}
    for (const [name, relPath] of Object.entries(rec.channels)) {
      const abs = resolveSafeInspirationPath(filePath, relPath)
      if (abs && existsSync(abs)) resolved[name] = abs
    }
    if (Object.keys(resolved).length > 0) channels = resolved
  }
  return {
    id: rec.id,
    kind: rec.kind,
    title: rec.title,
    score: Math.round(score * 10) / 10,
    ...(rec.style ? { style: rec.style } : {}),
    ...(rec.buildingType ? { buildingType: rec.buildingType } : {}),
    ...(rec.prompt ? { prompt: rec.prompt.slice(0, 600) } : {}),
    ...(filePath ? { filePath } : {}),
    ...(channels ? { channels } : {}),
    ...(rec.resolutions && rec.resolutions.length > 0 ? { resolutions: rec.resolutions } : {}),
    ...(rec.sourceUrl ? { sourceUrl: rec.sourceUrl } : {}),
    source: rec.source,
    tags: rec.tags ?? []
  }
}
