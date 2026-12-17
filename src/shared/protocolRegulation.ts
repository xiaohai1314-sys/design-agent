/** 规范条文与新旧对照的协议类型（从 protocol.ts 拆出，控制其 800 行预算） */

export interface RegulationChunk {
  cite: string
  standardName: string
  standardNo: string
  clauseId: string
  pageNo?: number
  /** 条文所在 PDF 的本机路径（语料里给了 path 且文件存在时才有，用于跳页看原文版面） */
  sourcePdf?: string
  /** 条文表格原图的本机路径（语料包 tables/ 下，加载时已解析为绝对路径且确认文件存在） */
  tableImages?: string[]
  text: string
  explanation?: string
  validityStatus: string
  supersededBy?: string
  /**
   * 继任标准中已标注的对应条号（语料包条款级新旧映射；对照时优先于同条号/文本相近定位）。
   * 空数组表示已逐条核查、继任标准无直接对应条文（对照不再按文本相近猜测）；缺省表示语料未做映射。
   */
  successorClauses?: string[]
  warningText?: string
  /** 同条号缺少版本区分且正文冲突：不得作为已核准证据引用 */
  versionConflict?: boolean
  isMandatory?: boolean
  sourceFile?: string
}

export type RegulationCompareMatch = 'mapped' | 'same-clause' | 'keyword' | 'none'

export interface RegulationCompareSuccessor {
  standardNo: string
  standardName: string
  /** 继任标准里疑似对应的条文；match=none 时为空 */
  clauses: RegulationChunk[]
  match: RegulationCompareMatch
}

/** 规范目录结构项：章（id 如 "4"）/节（id 如 "4.1"）标题，供整本阅读的目录树 */
export interface RegulationBookStructureItem {
  id: string
  title: string
}

/** 整本阅读：某部规范的全部条文（按条号排序）与目录结构 */
export interface RegulationBookResult {
  ok: boolean
  standardNo: string
  standardName: string
  structure: RegulationBookStructureItem[]
  clauses: RegulationChunk[]
  error?: string
}

/** 新旧条文对照：旧条给继任候选，新条给被它替代的旧条 */
export interface RegulationCompareResult {
  ok: boolean
  cite: string
  current: RegulationChunk | null
  successor?: RegulationCompareSuccessor
  superseded?: RegulationChunk[]
  note?: string
  error?: string
}

/** 证据登记里的一条条文：身份与效力字段 + 是否已二次核验 */
export interface RegulationEvidenceClause {
  cite: string
  standardName: string
  standardNo: string
  clauseId: string
  validityStatus: string
  isMandatory: boolean
  supersededBy?: string
  verified: boolean
}

/** 证据登记结果：逐子问的条文覆盖与缺口，供引用抽屉展示证据状态 */
export interface RegulationEvidenceData {
  kind: 'regulation_evidence'
  status: 'accepted' | 'review_evidence' | 'unverified'
  questionType: string
  coverage: Array<{
    question: string
    gapReason?: string
    clauses: RegulationEvidenceClause[]
  }>
  warnings: string[]
  issues: string[]
}
