import { existsSync, readdirSync, statSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { extname, isAbsolute, join } from 'node:path'
import type {
  RegulationChunk,
  RegulationClauseContextResult,
  RegulationCompareResult
} from '@shared/protocol'
import {
  normalizeStandardNo,
  pickSuccessorClauses,
  standardNameFromSupersededBy,
  standardNoFromSupersededBy
} from '@shared/regulationCompare'

const execFileAsync = promisify(execFile)

/**
 * 规范原文上下文：按 cite 在本地语料里定位条文，返回相邻条文。
 *
 * 优先读 JSON 语料；PDF / Markdown 语料由 reg-indexer 建到条文级，JSON 未命中时
 * 回退查 SQLite 索引（neighbors），让「PDF 第 N 页」和相邻条文对索引语料同样可用。
 */
export class RegulationClauseService {
  private cache: { folder: string; stamp: string; chunks: RegulationChunk[] } | null = null

  constructor(
    private readonly getFolder: () => string,
    private readonly options: { exePath?: string } = {}
  ) {}

  async context(cite: string, radius = 2): Promise<RegulationClauseContextResult> {
    const empty: RegulationClauseContextResult = {
      ok: false,
      cite,
      standardNo: '',
      standardName: '',
      clauseId: '',
      current: null,
      before: [],
      after: []
    }
    const folder = this.getFolder().trim()
    if (!folder || !existsSync(folder)) {
      return { ...empty, error: '规范库目录未配置或不存在' }
    }

    const chunks = await this.load(folder)
    if (chunks.length === 0) {
      const indexed = await this.contextFromIndex(folder, cite, radius)
      if (indexed) return indexed
      return {
        ...empty,
        // PDF 语料其实已由 reg-indexer 建到条文级，只是本服务只读 JSON 语料。
        // 不能直接说「用 PDF 第 N 页按钮」——未核实引用没有本轮检索结果兜底时，
        // 阅读器里根本没有这个按钮，那句话会把用户指向不存在的控件。
        error:
          '本地语料里没有该条文的 JSON 记录（当前规范库是 PDF 索引）；如条文来自本轮检索结果，可用「PDF 第 N 页」查看原文版面，否则请重新检索核实后再作答'
      }
    }

    const target = compactCite(cite)
    const current =
      chunks.find((c) => compactCite(c.cite) === target) ??
      chunks.find(
        (c) =>
          c.standardNo &&
          (compactCite(`${c.standardNo}-${c.clauseId}`) === target ||
            compactCite(`${c.standardNo}${c.clauseId}`) === target)
      )
    if (!current) {
      const indexed = await this.contextFromIndex(folder, cite, radius)
      if (indexed) return indexed
      return { ...empty, error: `未在本地语料中找到条文：${cite}` }
    }

    const siblings = chunks
      .filter((c) => c.standardNo === current.standardNo)
      .sort((a, b) => compareClause(a.clauseId, b.clauseId))
    const index = siblings.findIndex((c) => c.cite === current.cite)
    const from = index < 0 ? 0 : index

    return {
      ok: true,
      cite: current.cite,
      standardNo: current.standardNo,
      standardName: current.standardName,
      clauseId: current.clauseId,
      current,
      before: siblings.slice(Math.max(0, from - radius), from),
      after: siblings.slice(from + 1, from + 1 + radius)
    }
  }

  /** PDF 索引语料：查 reg-indexer 的条文级邻居；失败或未命中返回 null，由调用方给原错误 */
  private async contextFromIndex(
    folder: string,
    cite: string,
    radius: number
  ): Promise<RegulationClauseContextResult | null> {
    const exe = this.options.exePath
    if (!exe || !existsSync(exe)) return null
    const dbPath = join(folder, '.design-agent-reg-index.db')
    if (!existsSync(dbPath)) return null
    try {
      const { stdout } = await execFileAsync(
        exe,
        ['neighbors', '--db', dbPath, '--cite', cite, '--radius', String(radius)],
        { timeout: 5000, encoding: 'utf8', windowsHide: true, maxBuffer: 8 * 1024 * 1024 }
      )
      const parsed = JSON.parse(stdout) as {
        found?: boolean
        chunks?: Array<Record<string, unknown>>
      }
      if (!parsed.found || !Array.isArray(parsed.chunks)) return null
      const mapped = parsed.chunks.map(mapIndexChunk)
      const target = compactCite(cite)
      const index = mapped.findIndex((c) => compactCite(c.cite) === target)
      if (index < 0) return null
      const current = mapped[index]
      return {
        ok: true,
        cite: current.cite,
        standardNo: current.standardNo,
        standardName: current.standardName,
        clauseId: current.clauseId,
        current,
        before: mapped.slice(0, index),
        after: mapped.slice(index + 1)
      }
    } catch {
      return null
    }
  }

  /**
   * 新旧条文对照：
   * - 旧条（带 supersededBy）：按继任标准号找候选条文，优先同条号、其次文本相近；
   * - 新条：反向列出本地语料里被它替代的旧条文。
   * 只做「候选定位」，不把候选当成已核验的对应关系。
   */
  async compare(cite: string): Promise<RegulationCompareResult> {
    const folder = this.getFolder().trim()
    if (!folder || !existsSync(folder)) {
      return { ok: false, cite, current: null, error: '规范库目录未配置或不存在' }
    }
    const ctx = await this.context(cite)
    const current = ctx.current
    if (!current) {
      return {
        ok: false,
        cite,
        current: null,
        error: ctx.error ?? `未在本地语料中找到条文：${cite}`
      }
    }

    const all = await this.load(folder)
    const successorNo = standardNoFromSupersededBy(current.supersededBy)
    if (successorNo) {
      const targetNo = normalizeStandardNo(successorNo)
      let candidates = all.filter((chunk) => normalizeStandardNo(chunk.standardNo) === targetNo)
      if (candidates.length === 0) {
        candidates = await this.queryIndex(folder, current.text, successorNo, 6)
      }
      const picked = pickSuccessorClauses(current, candidates)
      const standardName =
        candidates[0]?.standardName || standardNameFromSupersededBy(current.supersededBy) || ''
      return {
        ok: true,
        cite: current.cite,
        current,
        successor: {
          standardNo: successorNo,
          standardName,
          clauses: picked.clauses,
          match: picked.match
        },
        ...(picked.match === 'none'
          ? { note: '本地语料未定位到继任标准中的对应条文；请按标准号查阅原文。' }
          : {})
      }
    }

    const currentNo = normalizeStandardNo(current.standardNo)
    if (!currentNo) {
      return {
        ok: true,
        cite: current.cite,
        current,
        note: '当前条文缺少标准号，无法反查被它替代的旧条文。'
      }
    }
    const superseded = all
      .filter(
        (chunk) => chunk.supersededBy && normalizeStandardNo(chunk.supersededBy).includes(currentNo)
      )
      .sort((a, b) => {
        const byStandard = a.standardNo.localeCompare(b.standardNo, 'zh-CN')
        return byStandard !== 0 ? byStandard : compareClause(a.clauseId, b.clauseId)
      })
      .slice(0, 20)
    if (superseded.length > 0) {
      return { ok: true, cite: current.cite, current, superseded }
    }
    return {
      ok: true,
      cite: current.cite,
      current,
      note: '当前条文没有可对照的新旧版本信息（未标注替代关系）。'
    }
  }

  /** 按标准号 + 文本在 reg-indexer 里找继任候选（PDF 索引语料用） */
  private async queryIndex(
    folder: string,
    query: string,
    standard: string,
    limit: number
  ): Promise<RegulationChunk[]> {
    const exe = this.options.exePath
    if (!exe || !existsSync(exe)) return []
    const dbPath = join(folder, '.design-agent-reg-index.db')
    if (!existsSync(dbPath)) return []
    try {
      const { stdout } = await execFileAsync(
        exe,
        [
          'query',
          '--folder',
          folder,
          '--db',
          dbPath,
          '--q',
          query,
          '--standard',
          standard,
          '--limit',
          String(limit)
        ],
        { timeout: 15000, encoding: 'utf8', windowsHide: true, maxBuffer: 8 * 1024 * 1024 }
      )
      const parsed = JSON.parse(stdout) as { chunks?: Array<Record<string, unknown>> }
      return (parsed.chunks ?? []).map(mapIndexChunk)
    } catch {
      return []
    }
  }

  private async load(folder: string): Promise<RegulationChunk[]> {
    const files = collectJsonFiles(folder)
    const stamp = files
      .map((file) => {
        try {
          const s = statSync(file)
          return `${file}:${s.size}:${s.mtimeMs}`
        } catch {
          return `${file}:?`
        }
      })
      .join('|')
    if (this.cache && this.cache.folder === folder && this.cache.stamp === stamp) {
      return this.cache.chunks
    }
    // 逐文件异步读取：避免主线程同步读大 JSON 语料（最长阻塞可达秒级）
    const groups = await Promise.all(files.map((file) => parseJsonFile(file, folder)))
    const chunks: RegulationChunk[] = groups.flat()
    this.cache = { folder, stamp, chunks }
    return chunks
  }
}

function mapIndexChunk(item: Record<string, unknown>): RegulationChunk {
  const sourceFile = typeof item.sourceFile === 'string' ? item.sourceFile : ''
  return {
    cite: String(item.cite ?? ''),
    standardName: String(item.standardName ?? ''),
    standardNo: String(item.standardNo ?? ''),
    clauseId: String(item.clauseId ?? ''),
    ...(typeof item.pageNo === 'number' ? { pageNo: item.pageNo } : {}),
    ...(sourceFile.toLowerCase().endsWith('.pdf') && existsSync(sourceFile)
      ? { sourcePdf: sourceFile }
      : {}),
    text: String(item.text ?? ''),
    ...(typeof item.explanation === 'string' && item.explanation
      ? { explanation: item.explanation }
      : {}),
    validityStatus: String(item.validityStatus ?? ''),
    ...(typeof item.supersededBy === 'string' && item.supersededBy
      ? { supersededBy: item.supersededBy }
      : {}),
    ...(typeof item.warningText === 'string' && item.warningText
      ? { warningText: item.warningText }
      : {}),
    isMandatory: Boolean(item.isMandatory),
    ...(sourceFile ? { sourceFile } : {})
  }
}

function collectJsonFiles(root: string, acc: string[] = []): string[] {
  let entries
  try {
    entries = readdirSync(root, { withFileTypes: true })
  } catch {
    return acc
  }
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue
    const full = join(root, entry.name)
    if (entry.isDirectory()) {
      collectJsonFiles(full, acc)
    } else if (entry.isFile() && extname(entry.name).toLowerCase() === '.json') {
      acc.push(full)
    }
  }
  return acc
}

async function parseJsonFile(filePath: string, folder: string): Promise<RegulationChunk[]> {
  try {
    const parsed = JSON.parse(await readFile(filePath, 'utf8')) as
      | Array<Record<string, unknown>>
      | { citations?: Array<Record<string, unknown>>; chunks?: Array<Record<string, unknown>> }
    const list = Array.isArray(parsed)
      ? parsed
      : (parsed.citations ?? parsed.chunks ?? [])
    return list
      .filter((item) => item && typeof item.text === 'string' && item.text.trim())
      .map((item) => ({
        cite: String(item.cite ?? `${String(item.standardNo ?? '')}-${String(item.clauseId ?? '')}`),
        standardName: String(item.standardName ?? item.guifanName ?? ''),
        standardNo: String(item.standardNo ?? ''),
        clauseId: String(item.clauseId ?? ''),
        ...(typeof item.pageNo === 'number' ? { pageNo: item.pageNo } : {}),
        ...((): { sourcePdf?: string } => {
          // 语料里的 path 指向原始 PDF 时，只有文件真的存在才带上——否则界面上会出现点不开的按钮
          const raw = typeof item.path === 'string' ? item.path.trim() : ''
          if (!raw || !raw.toLowerCase().endsWith('.pdf')) return {}
          const resolved = isAbsolute(raw) ? raw : join(folder, raw)
          return existsSync(resolved) ? { sourcePdf: resolved } : {}
        })(),
        text: String(item.text ?? ''),
        ...(typeof item.explanation === 'string' ? { explanation: item.explanation } : {}),
        validityStatus: String(item.validityStatus ?? '现行'),
        ...(typeof item.supersededBy === 'string' ? { supersededBy: item.supersededBy } : {}),
        ...(typeof item.warningText === 'string' ? { warningText: item.warningText } : {}),
        isMandatory: Boolean(item.isMandatory),
        sourceFile: filePath
      }))
  } catch {
    return []
  }
}

function compactCite(value: string): string {
  return value.replace(/[\s第条]/g, '').toLowerCase()
}

function clauseOrder(id: string): (number | string)[] {
  return id
    .split(/[.\-]/)
    .filter(Boolean)
    .map((seg) => (/^\d+$/.test(seg) ? Number(seg) : seg))
}

function compareClause(a: string, b: string): number {
  const pa = clauseOrder(a)
  const pb = clauseOrder(b)
  const n = Math.min(pa.length, pb.length)
  for (let i = 0; i < n; i++) {
    const x = pa[i]
    const y = pb[i]
    if (typeof x === 'number' && typeof y === 'number') {
      if (x !== y) return x - y
    } else {
      const sx = String(x)
      const sy = String(y)
      if (sx !== sy) return sx < sy ? -1 : 1
    }
  }
  return pa.length - pb.length
}
