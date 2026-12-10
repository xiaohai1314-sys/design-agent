import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, extname, join } from 'node:path'
import type { RegulationChunk } from '@shared/protocol'
import { extractHtmlCorpusData, markdownCorpusMeta, parseMarkdownCorpus } from '@shared/markdownCorpus'
import { resolveCorpusRelative, resolveTableImages } from '@shared/regulationTableImages'
import {
  companionJsonBaseKeys,
  displayCorpusPath,
  hasCompanionJson,
  type RegulationLoadWarning
} from '@shared/regulationLoadDiagnostics'

/**
 * 运行时侧的整理语料加载（与主进程 regulationClauseService 同口径）：
 * 规范库只认语料包——.json、含 corpus-data 数据块的 .html/.htm、按条文结构
 * 整理的 .md。未整理来源（PDF / docx / 普通网页 / 散装文本）不再切分入库。
 */

/** 本地规范库的语料包文件类型 */
export function collectRegulationFiles(root: string, acc: string[] = []): string[] {
  if (!root || !existsSync(root)) return acc
  try {
    for (const entry of readdirSync(root, { withFileTypes: true })) {
      if (entry.name.startsWith('.')) continue
      const full = join(root, entry.name)
      if (entry.isDirectory()) {
        collectRegulationFiles(full, acc)
      } else if (entry.isFile()) {
        const ext = extname(entry.name).toLowerCase()
        if (['.json', '.html', '.htm', '.md'].includes(ext)) acc.push(full)
      }
    }
  } catch {
    // ignore
  }
  return acc
}

export interface LoadChunksResult {
  chunks: RegulationChunk[]
  /** 文件被跳过（0 条）时的可见诊断；正常加载或 HTML 人读陪衬时省略 */
  diagnostic?: RegulationLoadWarning
}

/** 读单个语料包文件并返回条文记录；不是语料包（HTML 无数据块 / MD 无条文结构）返回空 */
export async function loadChunksFromFile(
  filePath: string,
  folder: string
): Promise<RegulationChunk[]> {
  return (await loadChunksFromFileWithDiagnostic(filePath, folder)).chunks
}

/**
 * 带诊断的单文件加载：跳过不再静默。
 * opts.hasCompanionJson 表示同目录有同名 JSON——此时无数据块 HTML 是人读底本陪衬，不报警。
 */
export async function loadChunksFromFileWithDiagnostic(
  filePath: string,
  folder: string,
  opts?: { hasCompanionJson?: boolean }
): Promise<LoadChunksResult> {
  const ext = extname(filePath).toLowerCase()
  const baseName = filePath.split(/[\\/]/).pop() ?? '规范文档'
  const warn = (reason: RegulationLoadWarning['reason'], detail?: string): LoadChunksResult => ({
    chunks: [],
    diagnostic: {
      file: displayCorpusPath(folder, filePath),
      reason,
      ...(detail ? { detail } : {})
    }
  })

  let raw: string
  try {
    raw = readFileSync(filePath, 'utf8')
  } catch (err) {
    return warn('parse-failed', err instanceof Error ? err.message : String(err))
  }

  if (ext === '.md') {
    // MD 语料包：按条文结构切分；识别不出条文结构整份跳过并留痕，不切碎硬塞
    const parsed = parseMarkdownCorpus(raw, markdownCorpusMeta(raw, baseName))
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
    return chunks.length > 0 ? { chunks } : warn('empty')
  }

  const jsonText = ext === '.json' ? raw : extractHtmlCorpusData(raw)
  if (jsonText === null) {
    // HTML 人读底本（无数据块）：同目录有同名 JSON 时是正常陪衬，不报警
    return opts?.hasCompanionJson ? { chunks: [] } : warn('html-no-corpus-data')
  }
  try {
    const parsed = JSON.parse(jsonText) as
      | Array<Record<string, unknown>>
      | { citations?: Array<Record<string, unknown>>; chunks?: Array<Record<string, unknown>> }
    const list = Array.isArray(parsed) ? parsed : (parsed.citations ?? parsed.chunks ?? [])
    const chunks = list
      .filter((item) => item && typeof item.text === 'string' && item.text.trim())
      .map((item) => ({
        cite: String(item.cite ?? `${String(item.standardNo ?? '')}-${String(item.clauseId ?? '')}`),
        standardName: String(item.standardName ?? item.guifanName ?? ''),
        standardNo: String(item.standardNo ?? ''),
        clauseId: String(item.clauseId ?? ''),
        ...(typeof item.pageNo === 'number' ? { pageNo: item.pageNo } : {}),
        ...((): { sourcePdf?: string } => {
          // 语料里的 path 指向原始 PDF 时，只有文件真的存在才带上——否则会出现点不开的跳页入口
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
    return chunks.length > 0 ? { chunks } : warn('empty')
  } catch (err) {
    return warn('parse-failed', err instanceof Error ? err.message : String(err))
  }
}

/** 汇总一个规范库目录的加载诊断（跳过文件清单），口径与 loadChunksFromFileWithDiagnostic 一致 */
export async function collectRegulationLoadWarnings(
  folder: string
): Promise<RegulationLoadWarning[]> {
  const files = collectRegulationFiles(folder)
  const jsonKeys = companionJsonBaseKeys(files)
  const warnings: RegulationLoadWarning[] = []
  for (const file of files) {
    const { diagnostic } = await loadChunksFromFileWithDiagnostic(file, folder, {
      hasCompanionJson: hasCompanionJson(file, jsonKeys)
    })
    if (diagnostic) warnings.push(diagnostic)
  }
  return warnings
}
