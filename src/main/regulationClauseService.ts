import { existsSync, readdirSync, statSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { dirname, extname, join } from 'node:path'
import type {
  RegulationBookResult,
  RegulationBookStructureItem,
  RegulationChunk,
  RegulationClauseContextResult,
  RegulationCompareResult
} from '@shared/protocol'
import type { RegulationDocumentRow } from '@shared/ipc'
import {
  normalizeClauseId,
  normalizeStandardNo,
  pickSuccessorClauses,
  standardNameFromSupersededBy,
  standardNoFromSupersededBy
} from '@shared/regulationCompare'
import {
  dedupeCorpusChunks,
  extractHtmlCorpusData,
  markdownCorpusMeta,
  parseMarkdownCorpus,
  parseMarkdownStructure
} from '@shared/markdownCorpus'
import { resolveCorpusRelative, resolveTableImages } from '@shared/regulationTableImages'
import {
  companionJsonBaseKeys,
  displayCorpusPath,
  hasCompanionJson,
  type RegulationLoadWarning
} from '@shared/regulationLoadDiagnostics'

/**
 * 规范原文上下文：按 cite 在本地语料里定位条文，返回相邻条文。
 *
 * 规范库只加载整理好的语料包：.json 语料文件、含 corpus-data 数据块的
 * .html / .htm 底本（数据块内容即同一份语料 JSON）、按条文结构整理的 .md。
 * 未整理来源（扫描 PDF、随手存的网页、docx 等）不再自动入库——不是整理过的，不如不要。
 */
export class RegulationClauseService {
  private cache: {
    folder: string
    stamp: string
    chunks: RegulationChunk[]
    structureByStandard: Map<string, RegulationBookStructureItem[]>
    filesByStandard: Map<string, string[]>
    warnings: RegulationLoadWarning[]
  } | null = null

  constructor(private readonly getFolder: () => string) {}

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
      return {
        ...empty,
        error: '本地语料里没有条文记录（规范库只加载整理好的语料包：.json、含 corpus-data 数据块的 .html、按条文结构整理的 .md）'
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
      const candidates = all.filter((chunk) => normalizeStandardNo(chunk.standardNo) === targetNo)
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
          ? {
              note:
                current.successorClauses?.length === 0
                  ? '语料已逐条核查：继任标准中无直接对应条文，去向见条文提示。'
                  : '本地语料未定位到继任标准中的对应条文；请按标准号查阅原文。'
            }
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
    // 标注了条款级映射的旧条文优先：只列明确对应本条的，不混入同标准其他被替代条文
    const exact = all
      .filter(
        (chunk) =>
          chunk.supersededBy &&
          normalizeStandardNo(chunk.supersededBy).includes(currentNo) &&
          (chunk.successorClauses ?? []).some(
            (id) => normalizeClauseId(id) === normalizeClauseId(current.clauseId)
          )
      )
      .sort((a, b) => compareClause(a.clauseId, b.clauseId))
    if (exact.length > 0) {
      return {
        ok: true,
        cite: current.cite,
        current,
        superseded: exact,
        note: '以下旧条文已在语料中标注对应本条。'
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

  /** 规范库列表：按语料包文件聚合（名称 / 编号 / 效力 / 条数），供规范库列表页展示 */
  async documents(): Promise<RegulationDocumentRow[]> {
    const folder = this.getFolder().trim()
    if (!folder || !existsSync(folder)) return []
    const chunks = await this.load(folder)
    // 按标准聚合（一行一本）：同标准多载体合并，载体清单与统计供卡片展示
    const byStandard = new Map<string, RegulationChunk[]>()
    for (const chunk of chunks) {
      const key = normalizeStandardNo(chunk.standardNo) || chunk.sourceFile || ''
      if (!key) continue
      const list = byStandard.get(key) ?? []
      list.push(chunk)
      byStandard.set(key, list)
    }
    const carrierOf = (filePath: string): string => {
      const ext = extname(filePath).toLowerCase()
      if (ext === '.json') return 'JSON'
      if (ext === '.md') return 'MD'
      return 'HTML'
    }
    const carrierRank = (filePath: string): number =>
      filePath.toLowerCase().endsWith('.json') ? 0 : filePath.toLowerCase().endsWith('.md') ? 2 : 1
    const rows: RegulationDocumentRow[] = []
    for (const [key, list] of byStandard) {
      const files = [...(this.cache?.filesByStandard.get(key) ?? [])].sort(
        (a, b) => carrierRank(a) - carrierRank(b)
      )
      const filePath = files[0] ?? list[0].sourceFile ?? ''
      let fileSize = 0
      let fileMtime = 0
      for (const f of files.length > 0 ? files : [filePath]) {
        try {
          const s = statSync(f)
          fileSize += s.size
          fileMtime = Math.max(fileMtime, s.mtimeMs)
        } catch {
          // 文件刚被替换/删除时统计失败，清单仍给出条文聚合信息
        }
      }
      const first = list[0]
      const tableImages = new Set<string>()
      for (const c of list) for (const img of c.tableImages ?? []) tableImages.add(img)
      rows.push({
        filePath,
        title: first.standardName || first.standardNo || filePath,
        standardCode: first.standardNo,
        status: first.validityStatus,
        statusLabel: first.validityStatus,
        pageCount: list.length,
        indexStatus: 'ok',
        fileSize,
        fileMtime,
        mandatoryCount: list.filter((c) => c.isMandatory).length,
        explanationCount: list.filter((c) => c.explanation).length,
        tableImageCount: tableImages.size,
        carriers: [...new Set(files.map(carrierOf))]
      })
    }
    return rows.sort((a, b) => b.fileMtime - a.fileMtime)
  }

  private async load(folder: string): Promise<RegulationChunk[]> {
    const files = collectCorpusFiles(folder)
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
    const data = await loadCorpusData(folder)
    this.cache = {
      folder,
      stamp,
      chunks: data.chunks,
      structureByStandard: data.structureByStandard,
      filesByStandard: data.filesByStandard,
      warnings: data.warnings
    }
    return data.chunks
  }

  /** 未加载文件的可见诊断（跳过不再静默），供规范库列表页提示 */
  async loadWarnings(): Promise<RegulationLoadWarning[]> {
    const folder = this.getFolder().trim()
    if (!folder || !existsSync(folder)) return []
    await this.load(folder)
    return this.cache?.warnings ?? []
  }

  /** 整本阅读：某部规范的全部条文（条号序）与章/节目录结构 */
  async book(standardNo: string): Promise<RegulationBookResult> {
    const empty: RegulationBookResult = {
      ok: false,
      standardNo,
      standardName: '',
      structure: [],
      clauses: []
    }
    const folder = this.getFolder().trim()
    if (!folder || !existsSync(folder)) return { ...empty, error: '规范库目录尚未配置' }
    const normalized = normalizeStandardNo(standardNo)
    if (!normalized) return { ...empty, error: '缺少标准号' }
    const all = await this.load(folder)
    const clauses = all
      .filter((c) => normalizeStandardNo(c.standardNo) === normalized)
      .sort((a, b) => compareClause(a.clauseId, b.clauseId))
    if (clauses.length === 0) return { ...empty, error: '本地语料未找到该标准' }
    return {
      ok: true,
      standardNo: clauses[0].standardNo,
      standardName: clauses[0].standardName,
      structure: this.cache?.structureByStandard.get(normalized) ?? [],
      clauses
    }
  }
}

/** 加载一个规范库目录里的全部整理语料（语义索引构建等主进程消费者共用） */
export async function loadRegulationChunks(folder: string): Promise<RegulationChunk[]> {
  return (await loadCorpusData(folder)).chunks
}

/** 加载语料条文与各标准的章/节目录结构（整本阅读用） */
export async function loadCorpusData(folder: string): Promise<{
  chunks: RegulationChunk[]
  structureByStandard: Map<string, RegulationBookStructureItem[]>
  filesByStandard: Map<string, string[]>
  warnings: RegulationLoadWarning[]
}> {
  const files = collectCorpusFiles(folder)
  const jsonKeys = companionJsonBaseKeys(files)
  // 逐文件异步读取：避免主线程同步读大 JSON 语料（最长阻塞可达秒级）
  const groups = await Promise.all(
    files.map((file) => parseCorpusFile(file, folder, hasCompanionJson(file, jsonKeys)))
  )
  const warnings = groups.flatMap((g) => (g.diagnostic ? [g.diagnostic] : []))
  const structureByStandard = new Map<string, RegulationBookStructureItem[]>()
  const filesByStandard = new Map<string, string[]>()
  groups.forEach((group, i) => {
    if (group.chunks.length === 0) return
    const key = normalizeStandardNo(group.chunks[0].standardNo)
    if (!key) return
    const fileList = filesByStandard.get(key) ?? []
    fileList.push(files[i])
    filesByStandard.set(key, fileList)
    if (group.structure.length === 0) return
    const existing = structureByStandard.get(key) ?? []
    const seen = new Set(existing.map((s) => s.id))
    for (const item of group.structure) {
      if (!seen.has(item.id)) {
        seen.add(item.id)
        existing.push(item)
      }
    }
    structureByStandard.set(key, existing)
  })
  // 同一规范的 JSON/HTML/MD 多载体同目录时按 cite 去重，阅读器与语义索引只留一份
  return {
    chunks: dedupeCorpusChunks(groups.flatMap((g) => g.chunks)),
    structureByStandard,
    filesByStandard,
    warnings
  }
}

function collectCorpusFiles(root: string, acc: string[] = []): string[] {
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
      collectCorpusFiles(full, acc)
    } else if (entry.isFile()) {
      const ext = extname(entry.name).toLowerCase()
      if (ext === '.json' || ext === '.html' || ext === '.htm' || ext === '.md') acc.push(full)
    }
  }
  return acc
}

/** 表格原图路径解析：相对语料目录解析为绝对路径，只保留真实存在的图片文件 */
async function parseCorpusFile(
  filePath: string,
  folder: string,
  companionJson = false
): Promise<{
  chunks: RegulationChunk[]
  structure: RegulationBookStructureItem[]
  diagnostic?: RegulationLoadWarning
}> {
  const warn = (
    reason: RegulationLoadWarning['reason'],
    detail?: string
  ): { chunks: RegulationChunk[]; structure: RegulationBookStructureItem[]; diagnostic: RegulationLoadWarning } => ({
    chunks: [],
    structure: [],
    diagnostic: {
      file: displayCorpusPath(folder, filePath),
      reason,
      ...(detail ? { detail } : {})
    }
  })
  try {
    const raw = await readFile(filePath, 'utf8')
    const ext = extname(filePath).toLowerCase()
    if (ext === '.md') {
      // MD 语料包：按条文结构切分；识别不出条文结构整份跳过并留痕，不切碎硬塞
      const base = filePath.split(/[\\/]/).pop() ?? ''
      const parsed = parseMarkdownCorpus(raw, markdownCorpusMeta(raw, base))
      if (!parsed) {
        console.warn(`[regulation] 跳过无条文结构的 Markdown 语料：${filePath}`)
        return warn('md-no-structure')
      }
      const chunks = parsed.map((chunk) => {
        const tableImages = resolveTableImages(chunk.tableImages, folder, dirname(filePath))
        return {
          ...chunk,
          ...(tableImages.length > 0 ? { tableImages } : { tableImages: undefined }),
          sourceFile: filePath
        }
      })
      return chunks.length > 0
        ? { chunks, structure: parseMarkdownStructure(raw) }
        : warn('empty')
    }
    const jsonText = ext === '.json' ? raw : extractHtmlCorpusData(raw)
    if (jsonText === null) {
      // HTML 人读底本（无数据块）：同目录有同名 JSON 时是正常陪衬，不报警
      return companionJson ? { chunks: [], structure: [] } : warn('html-no-corpus-data')
    }
    const parsed = JSON.parse(jsonText) as
      | Array<Record<string, unknown>>
      | {
          citations?: Array<Record<string, unknown>>
          chunks?: Array<Record<string, unknown>>
          structure?: unknown
        }
    const list = Array.isArray(parsed) ? parsed : (parsed.citations ?? parsed.chunks ?? [])
    const structure: RegulationBookStructureItem[] = Array.isArray(parsed)
      ? []
      : Array.isArray(parsed.structure)
        ? parsed.structure
            .filter(
              (s): s is { id: string; title: string } =>
                !!s &&
                typeof s === 'object' &&
                typeof (s as { id?: unknown }).id === 'string' &&
                typeof (s as { title?: unknown }).title === 'string'
            )
            .map((s) => ({ id: s.id, title: s.title }))
        : []
    const chunks = list
      .filter((item) => item && typeof item.text === 'string' && item.text.trim())
      .map((item) => ({
        cite: String(item.cite ?? `${String(item.standardNo ?? '')}-${String(item.clauseId ?? '')}`),
        standardName: String(item.standardName ?? item.guifanName ?? ''),
        standardNo: String(item.standardNo ?? ''),
        clauseId: String(item.clauseId ?? ''),
        ...(typeof item.pageNo === 'number' ? { pageNo: item.pageNo } : {}),
        ...((): { sourcePdf?: string } => {
          // 语料里的 path 指向原始 PDF 时，只有文件真的存在才带上——否则界面上会出现点不开的按钮
          const rawPath = typeof item.path === 'string' ? item.path.trim() : ''
          if (!rawPath || !rawPath.toLowerCase().endsWith('.pdf')) return {}
          const resolved = resolveCorpusRelative(rawPath, folder, dirname(filePath))
          return resolved ? { sourcePdf: resolved } : {}
        })(),
        text: String(item.text ?? ''),
        ...((): { tableImages?: string[] } => {
          const tableImages = resolveTableImages(item.tableImages, folder, dirname(filePath))
          return tableImages.length > 0 ? { tableImages } : {}
        })(),
        ...(typeof item.explanation === 'string' ? { explanation: item.explanation } : {}),
        validityStatus: String(item.validityStatus ?? '现行'),
        ...(typeof item.supersededBy === 'string' ? { supersededBy: item.supersededBy } : {}),
        ...((): { successorClauses?: string[] } => {
          // 数组（含空数组）原样保留：空数组是「已核查无对应」的标注，不能当未标注丢弃
          if (!Array.isArray(item.successorClauses)) return {}
          const ids = item.successorClauses.filter(
            (v): v is string => typeof v === 'string' && v.trim().length > 0
          )
          return { successorClauses: ids }
        })(),
        ...(typeof item.warningText === 'string' ? { warningText: item.warningText } : {}),
        isMandatory: Boolean(item.isMandatory),
        sourceFile: filePath
      }))
    return chunks.length > 0 ? { chunks, structure } : warn('empty')
  } catch (err) {
    return warn('parse-failed', err instanceof Error ? err.message : String(err))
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
