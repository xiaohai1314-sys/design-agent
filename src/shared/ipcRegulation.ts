/** 规范库 / 文档知识库的共享类型。由 ipc.ts 统一转出。 */
import type { RegulationLoadWarning } from './regulationLoadDiagnostics'

export interface RegulationStatsResult {
  folderPath: string
  fileCount: number
  chunkCount: number
  sampleFiles: string[]
  /** 规范库里最新的文件修改时间（ISO），用于提示用户资料是否可能过期 */
  updatedAt?: string
}

/** 规范库语料包清单（按标准聚合条文：名称/编号/效力/条数，卡片展示用统计一并带上） */
export interface RegulationDocumentRow {
  filePath: string
  title: string
  standardCode: string
  status: string
  statusLabel: string
  pageCount: number
  indexStatus: string
  fileSize: number
  fileMtime: number
  /** 索引报告里的说明（如扫描件无文本层、需外部转可搜索 PDF） */
  warningText?: string
  /** 强制性条文数 */
  mandatoryCount?: number
  /** 带条文说明的条数 */
  explanationCount?: number
  /** 表格原图张数 */
  tableImageCount?: number
  /** 语料载体（JSON / HTML / MD），同标准多载体时并列 */
  carriers?: string[]
}

export interface RegulationDocumentListResult {
  documents: RegulationDocumentRow[]
  /** 未加载文件的可见诊断（无数据块 HTML / 无结构 MD / 解析失败 / 0 条），无则省略 */
  warnings?: RegulationLoadWarning[]
  error?: string
}

/** 文档知识库索引摘要（每文件 chunk 数与失败原因，不含正文） */
export interface DocumentIndexSummaryEntry {
  file: string
  path: string
  chunks: number
  size: number
  mtimeMs: number
  error?: string
  truncated?: string
}

export interface DocumentIndexSummary {
  folder: string
  builtAt: string
  files: DocumentIndexSummaryEntry[]
  truncated?: string
}

/** 规范语义索引（混合检索）状态：模型下载、侧车索引与构建进度 */
export interface RegulationSemanticStatus {
  modelReady: boolean
  modelDir: string
  downloading: { file: string; downloadedBytes: number; totalBytes: number } | null
  building: { phase: string; done: number; total: number } | null
  index: { ready: boolean; count: number; builtAt?: string; model?: string }
  error?: string
}

export interface RegulationSemanticBuildResult {
  ok: boolean
  count: number
  embedded: number
  reused: number
  error?: string
}
