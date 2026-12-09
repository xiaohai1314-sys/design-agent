import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { extname, isAbsolute, join } from 'node:path'
import type { RegulationChunk } from '@shared/protocol'
import { extractHtmlCorpusData, markdownCorpusMeta, parseMarkdownCorpus } from '@shared/markdownCorpus'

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

/** 表格原图路径解析：相对语料目录解析为绝对路径，只保留真实存在的图片文件 */
function resolveTableImages(raw: unknown, folder: string): string[] {
  if (!Array.isArray(raw)) return []
  const out: string[] = []
  for (const item of raw) {
    if (typeof item !== 'string' || !item.trim()) continue
    const p = item.trim()
    if (!/\.(png|jpe?g|webp|gif|bmp)$/i.test(p)) continue
    const resolved = isAbsolute(p) ? p : join(folder, p)
    if (existsSync(resolved)) out.push(resolved)
  }
  return out
}

/** 读单个语料包文件并返回条文记录；不是语料包（HTML 无数据块 / MD 无条文结构）返回空 */
export async function loadChunksFromFile(
  filePath: string,
  folder: string
): Promise<RegulationChunk[]> {
  const ext = extname(filePath).toLowerCase()
  const baseName = filePath.split(/[\\/]/).pop() ?? '规范文档'

  let raw: string
  try {
    raw = readFileSync(filePath, 'utf8')
  } catch {
    return []
  }

  if (ext === '.md') {
    // MD 语料包：按条文结构切分；识别不出条文结构整份跳过并留痕，不切碎硬塞
    const parsed = parseMarkdownCorpus(raw, markdownCorpusMeta(raw, baseName))
    if (!parsed) {
      console.warn(`[regulation] 跳过无条文结构的 Markdown 语料：${filePath}`)
      return []
    }
    return parsed.map((chunk) => {
      const tableImages = resolveTableImages(chunk.tableImages, folder)
      return {
        ...chunk,
        ...(tableImages.length > 0 ? { tableImages } : { tableImages: undefined }),
        sourceFile: filePath
      }
    })
  }

  const jsonText = ext === '.json' ? raw : extractHtmlCorpusData(raw)
  if (jsonText === null) return []
  try {
    const parsed = JSON.parse(jsonText) as
      | Array<Record<string, unknown>>
      | { citations?: Array<Record<string, unknown>>; chunks?: Array<Record<string, unknown>> }
    const list = Array.isArray(parsed) ? parsed : (parsed.citations ?? parsed.chunks ?? [])
    return list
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
          const resolved = isAbsolute(rawPath) ? rawPath : join(folder, rawPath)
          return existsSync(resolved) ? { sourcePdf: resolved } : {}
        })(),
        text: String(item.text ?? ''),
        ...((): { tableImages?: string[] } => {
          const tableImages = resolveTableImages(item.tableImages, folder)
          return tableImages.length > 0 ? { tableImages } : {}
        })(),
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
