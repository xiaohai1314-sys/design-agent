/**
 * 规范混合检索的共享类型与纯函数（主进程建索引、运行时查询共用）。
 * 向量侧车与 SQLite 索引放在不同目录：SQLite 归 reg-indexer，侧车归应用用户数据目录。
 */

export const REG_SEMANTIC_VERSION = 1
export const REG_SEMANTIC_MANIFEST_FILE = 'manifest.json'
export const REG_SEMANTIC_VECTORS_FILE = 'vectors.f32'
/** 侧车条目里保留的正文长度（向量命中不在 BM25 结果里时也要有可读片段） */
export const REG_SEMANTIC_SNIPPET_CHARS = 800

export interface RegSemanticEntry {
  /** sourceFile#pageNo#clauseId#cite 的小写归一值，与 BM25 结果对齐 */
  key: string
  sourceFile: string
  pageNo: number
  clauseId: string
  cite: string
  standardName: string
  standardNo: string
  validityStatus: string
  isMandatory: boolean
  /** 正文 SHA-1，用于增量索引 */
  hash: string
  /** 向量在 vectors.f32 里的浮点偏移（第 offset 个 float） */
  offset: number
  text: string
}

export interface RegSemanticManifest {
  version: number
  model: string
  dim: number
  count: number
  builtAt: string
  entries: RegSemanticEntry[]
}

export interface RegSemanticBuildProgress {
  phase: 'export' | 'embed' | 'write'
  done: number
  total: number
}

export interface RegSemanticIndexStatus {
  ready: boolean
  count: number
  builtAt?: string
  model?: string
}

/** 目录名用确定性短哈希：语料目录移动后侧车不会串库 */
export function semanticIndexDirName(folder: string): string {
  const normalized = folder.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
  // FNV-1a 32 位 ×2，足够避免用户本机少量规范库目录冲突，且不依赖 node:crypto
  let h1 = 0x811c9dc5
  let h2 = 0x01000193
  for (let i = 0; i < normalized.length; i++) {
    const c = normalized.charCodeAt(i)
    h1 ^= c
    h1 = Math.imul(h1, 0x01000193) >>> 0
    h2 = (Math.imul(h2 ^ c, 0x85ebca6b) + i) >>> 0
  }
  return `${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}`
}

export function regSemanticKey(input: {
  sourceFile: string
  pageNo: number
  clauseId: string
  cite: string
}): string {
  return [
    input.sourceFile.replace(/\\/g, '/').toLowerCase(),
    String(input.pageNo),
    input.clauseId.trim().toLowerCase(),
    input.cite.trim().toLowerCase()
  ].join('#')
}

/**
 * Reciprocal Rank Fusion：多路召回按名次融合，不依赖各引擎分数量纲。
 * 同一 key 在前面的列表里出现过时保留前面的对象（BM25 的片段与元数据更完整）。
 */
export function fuseRrf<T>(lists: T[][], keyOf: (item: T) => string, k = 60): T[] {
  const scores = new Map<string, number>()
  const items = new Map<string, T>()
  for (const list of lists) {
    list.forEach((item, index) => {
      const key = keyOf(item)
      scores.set(key, (scores.get(key) ?? 0) + 1 / (k + index + 1))
      if (!items.has(key)) items.set(key, item)
    })
  }
  return [...scores.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([key]) => items.get(key))
    .filter((item): item is T => Boolean(item))
}
