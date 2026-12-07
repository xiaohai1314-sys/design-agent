import { existsSync, readFileSync, statSync } from 'node:fs'
import { isAbsolute, join, resolve } from 'node:path'
import type { InspirationHit, InspirationIndexRecord } from '@shared/protocol'
import { isPathWithinRoot } from '@shared/workspacePaths'

export const INSPIRATION_INDEX_FILES = ['inspiration-index.json', 'inspiration-index-v2.json']

export function resolveSafeInspirationPath(folder: string, relative: unknown): string | null {
  if (typeof relative !== 'string' || !relative.trim()) return null
  const raw = relative.trim().replace(/\\/g, '/')
  const abs = isAbsolute(raw) ? resolve(raw) : resolve(folder, raw)
  return isPathWithinRoot(folder, abs) ? abs : null
}

interface LoadedIndex {
  file: string
  mtimeMs: number
  records: InspirationIndexRecord[]
}

let indexCache: LoadedIndex | null = null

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

export function loadInspirationIndex(folder: string): InspirationIndexRecord[] | null {
  const candidates = INSPIRATION_INDEX_FILES.map((name) => join(folder, name)).filter((p) =>
    existsSync(p)
  )
  if (candidates.length === 0) return null
  try {
    if (candidates.length === 1) {
      const indexPath = candidates[0]
      const mtimeMs = statSync(indexPath).mtimeMs
      if (indexCache && indexCache.file === indexPath && indexCache.mtimeMs === mtimeMs) {
        return indexCache.records
      }
      const records = parseIndexFile(indexPath)
      indexCache = { file: indexPath, mtimeMs, records }
      return records
    }
    let best: { file: string; mtimeMs: number; records: InspirationIndexRecord[]; vecCount: number } | null =
      null
    for (const indexPath of candidates) {
      const mtimeMs = statSync(indexPath).mtimeMs
      if (indexCache && indexCache.file === indexPath && indexCache.mtimeMs === mtimeMs) {
        const vecCount = indexCache.records.filter((r) => r.textVector || r.imageVector).length
        if (!best || vecCount > best.vecCount) {
          best = { file: indexPath, mtimeMs, records: indexCache.records, vecCount }
        }
        continue
      }
      const records = parseIndexFile(indexPath)
      const vecCount = records.filter((r) => r.textVector || r.imageVector).length
      if (!best || vecCount > best.vecCount) best = { file: indexPath, mtimeMs, records, vecCount }
    }
    if (!best) return null
    indexCache = { file: best.file, mtimeMs: best.mtimeMs, records: best.records }
    return best.records
  } catch {
    return null
  }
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
