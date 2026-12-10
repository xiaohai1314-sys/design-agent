/**
 * 规范库加载诊断：文件被跳过（0 条）时不再静默，给出可见原因。
 *
 * 口径：语料包是「HTML 人读底本（故意无 corpus-data 数据块）+ 同名 JSON」
 * 并排交付的。HTML 无数据块但同目录有同名 JSON 时，它是人读陪衬，属正常，
 * 不报警；只有无数据块且无同名 JSON 兜底的 HTML 才报警。
 */

export type RegulationLoadWarningReason =
  /** HTML 无 corpus-data 数据块，且无同名 JSON 语料文件兜底 */
  | 'html-no-corpus-data'
  /** Markdown 未识别出条文结构 */
  | 'md-no-structure'
  /** 语料 JSON / 数据块解析失败（含文件读取失败） */
  | 'parse-failed'
  /** 文件解析成功但未解析出任何条文（如 citations 为空） */
  | 'empty'

export interface RegulationLoadWarning {
  /** 相对规范库目录的路径（正斜杠），无法相对化时为文件名 */
  file: string
  reason: RegulationLoadWarningReason
  detail?: string
}

/** 诊断原因的中文说明（界面提示用） */
export const REGULATION_LOAD_WARNING_LABEL: Record<RegulationLoadWarningReason, string> = {
  'html-no-corpus-data': '无 corpus-data 数据块，且无同名 JSON 语料文件',
  'md-no-structure': 'Markdown 未识别出条文结构',
  'parse-failed': '语料 JSON 解析失败',
  empty: '未解析出条文'
}

function normalizeSeparators(p: string): string {
  return p.replace(/\\/g, '/')
}

/** 目录 + 去扩展名文件名（小写），用于同名陪衬判定 */
export function corpusBaseKey(filePath: string): string {
  const normalized = normalizeSeparators(filePath)
  const slash = normalized.lastIndexOf('/')
  const dir = slash >= 0 ? normalized.slice(0, slash) : ''
  const name = slash >= 0 ? normalized.slice(slash + 1) : normalized
  const dot = name.lastIndexOf('.')
  const base = dot > 0 ? name.slice(0, dot) : name
  return `${dir.toLowerCase()}|${base.toLowerCase()}`
}

/** 汇总文件清单里所有 .json 的同名键 */
export function companionJsonBaseKeys(files: string[]): Set<string> {
  const keys = new Set<string>()
  for (const file of files) {
    if (file.toLowerCase().endsWith('.json')) keys.add(corpusBaseKey(file))
  }
  return keys
}

/** 该文件在同目录下是否有同名 JSON 语料文件陪衬 */
export function hasCompanionJson(filePath: string, jsonBaseKeys: Set<string>): boolean {
  return jsonBaseKeys.has(corpusBaseKey(filePath))
}

/** 诊断展示路径：相对规范库目录（正斜杠），不在目录内时退回文件名 */
export function displayCorpusPath(folder: string, filePath: string): string {
  const f = normalizeSeparators(folder).replace(/\/+$/, '')
  const p = normalizeSeparators(filePath)
  if (f && p.toLowerCase().startsWith(`${f.toLowerCase()}/`)) {
    return p.slice(f.length + 1)
  }
  const slash = p.lastIndexOf('/')
  return slash >= 0 ? p.slice(slash + 1) : p
}
