import type { RegulationChunk } from './protocolRegulation'

/** 工具结果与人工交互载荷类型（原 protocol.ts 拆分，由 protocol.ts 统一转出）。 */
export interface GenerateImageToolData {
  kind: 'generate_image'
  prompt: string
  imagePath: string
  /** 一次调用产出多张（batch>1）时的全部成图路径；imagePath 恒等于首张，兼容旧消费方 */
  imagePaths?: string[]
  referenceImagePath?: string
  /** 实际出图的渠道名（多渠道降级链中命中的渠道） */
  channelName?: string
  /** 实际出图的模型名 */
  model?: string
  /** 实际命中的渠道 id（「再来一张」据此恢复单次渠道） */
  channelId?: string
  /** 出图参数（「再来一张」据此恢复画幅/种子/负向词/重绘强度） */
  size?: string
  seed?: number
  negativePrompt?: string
  strength?: number
}

export interface RegulationToolData {
  kind: 'regulation_chunks'
  queriesUsed: string[]
  total: number
  retrievedChunks: RegulationChunk[]
}

/** 二次条文核验：按 cite 回查正文 / 效力 / 替代关系，可选带该页版面图 */
export interface RegulationClauseVerificationData {
  kind: 'regulation_clause_verification'
  verified: Array<RegulationChunk & { found: true; pageImage?: string }>
  missing: string[]
}

/** 规范原文阅读：按 cite 定位条文，返回同标准的前后各 N 条 */
export interface RegulationClauseContextResult {
  ok: boolean
  cite: string
  standardNo: string
  standardName: string
  clauseId: string
  current: RegulationChunk | null
  before: RegulationChunk[]
  after: RegulationChunk[]
  error?: string
}

export interface TodoItem {
  content: string
  status: 'pending' | 'in_progress' | 'completed'
}

export interface WriteTodosToolData {
  kind: 'write_todos'
  todos: TodoItem[]
}

export type ImageEditAnswer =
  | { action: 'confirm'; imagePath: string; maskPath?: string }
  | { action: 'cancel' }

/**
 * 平面人工审核的回复：确认时带回编辑后的整份 plan.json；reextract 表示按新的图层用途重新识别
 * （layers：用途 → 图层名列表，用途取 wall / door / window / column / room / axis / stair / railing）。
 */
export type PlanReviewAnswer =
  | { action: 'confirm'; plan: Record<string, unknown> }
  | { action: 'cancel' }
  | { action: 'reextract'; layers: Record<string, string[]> }

export interface PlanReviewToolData {
  kind: 'review_plan'
  planPath: string
  result: 'confirmed' | 'cancelled' | 'reextract'
  revisions?: string[]
}
