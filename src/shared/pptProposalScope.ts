import type { PptAlign, PptOperation, PptOperationKind, PptReference } from './protocolPpt'

/** AI 提案（ppt_workbench suggest）允许的操作类型；与工具 schema 保持单一来源 */
export const PPT_PROPOSAL_OPS = ['update_text', 'update_style', 'add_note'] as const
const ALLOWED_OPS = new Set<string>(PPT_PROPOSAL_OPS)
/** 必须绑定到具体元素的操作；add_note 是页面级操作，需要页面级引用授权 */
const ELEMENT_LEVEL_OPS = new Set<string>(['update_text', 'update_style'])
const ALIGNS = new Set<string>(['left', 'center', 'right', 'justify'])

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

/**
 * 操作是否落在选中的引用范围内：
 * - 页面引用（slide）：允许该页上的任意提案操作；
 * - 元素引用（element）：只允许绑定到该元素的元素级操作（update_text / update_style），
 *   缺少 elementId 或页面级操作（add_note）一律越界。
 */
export function isPptOperationWithinScope(
  op: PptOperation,
  references: readonly PptReference[]
): boolean {
  if (references.length === 0) return true
  return references.some((ref) => {
    if (!isRecord(ref) || ref.slideId !== op.slideId) return false
    if (ref.kind === 'slide') return true
    if (ref.kind !== 'element') return false
    if (!ELEMENT_LEVEL_OPS.has(op.op)) return false
    return (
      typeof op.elementId === 'string' &&
      op.elementId.length > 0 &&
      op.elementId === ref.elementId
    )
  })
}

/** 解析并校验提案携带的选区范围；未提供返回 []，格式非法返回 null */
export function normalizePptScopeReferences(raw: unknown): PptReference[] | null {
  if (raw === undefined) return []
  if (!Array.isArray(raw)) return null
  const refs: PptReference[] = []
  for (const item of raw) {
    if (!isRecord(item)) return null
    if (item.kind === 'slide' && typeof item.slideId === 'string' && item.slideId.trim()) {
      refs.push({ kind: 'slide', slideId: item.slideId })
      continue
    }
    if (
      item.kind === 'element' &&
      typeof item.slideId === 'string' &&
      item.slideId.trim() &&
      typeof item.elementId === 'string' &&
      item.elementId.trim()
    ) {
      refs.push({ kind: 'element', slideId: item.slideId, elementId: item.elementId })
      continue
    }
    return null
  }
  return refs
}

export type PptProposalValidation =
  | { ok: true; operations: PptOperation[]; scopeReferences: PptReference[] }
  | { ok: false; error: string }

/**
 * 校验 AI 提案的操作结构与选区范围（生成时与接受 IPC 共用）：
 * 只允许 update_text / update_style / add_note；元素级操作必须带 elementId；
 * 提案带选区范围时，每条操作都必须落在范围内。
 */
export function validatePptProposal(
  proposal: { operations?: unknown; scopeReferences?: unknown },
  options?: { requireScope?: boolean }
): PptProposalValidation {
  const rawOps = proposal?.operations
  if (!Array.isArray(rawOps) || rawOps.length === 0) {
    return { ok: false, error: '提案没有可应用的编辑操作' }
  }
  if (rawOps.length > 80) {
    return { ok: false, error: '提案操作数量超出上限（最多 80 条）' }
  }

  const ops: PptOperation[] = []
  for (let i = 0; i < rawOps.length; i += 1) {
    const item = rawOps[i]
    if (!isRecord(item)) return { ok: false, error: `第 ${i + 1} 条操作格式非法` }
    const op = item.op
    if (typeof op !== 'string' || !ALLOWED_OPS.has(op)) {
      return { ok: false, error: `第 ${i + 1} 条操作类型不在 AI 提案允许范围：${String(op)}` }
    }
    if (typeof item.slideId !== 'string' || !item.slideId.trim()) {
      return { ok: false, error: `第 ${i + 1} 条操作缺少 slideId` }
    }
    if (item.elementId !== undefined && typeof item.elementId !== 'string') {
      return { ok: false, error: `第 ${i + 1} 条操作的 elementId 格式非法` }
    }
    const elementId = typeof item.elementId === 'string' ? item.elementId : undefined
    if (ELEMENT_LEVEL_OPS.has(op) && (!elementId || !elementId.trim())) {
      return { ok: false, error: `第 ${i + 1} 条操作（${op}）缺少 elementId` }
    }
    for (const field of ['text', 'colorHex', 'fontFace', 'note'] as const) {
      if (item[field] !== undefined && typeof item[field] !== 'string') {
        return { ok: false, error: `第 ${i + 1} 条操作的 ${field} 格式非法` }
      }
    }
    if (
      item.fontSizePt !== undefined &&
      (typeof item.fontSizePt !== 'number' || !Number.isFinite(item.fontSizePt))
    ) {
      return { ok: false, error: `第 ${i + 1} 条操作的 fontSizePt 格式非法` }
    }
    if (item.bold !== undefined && typeof item.bold !== 'boolean') {
      return { ok: false, error: `第 ${i + 1} 条操作的 bold 格式非法` }
    }
    if (item.align !== undefined && (typeof item.align !== 'string' || !ALIGNS.has(item.align))) {
      return { ok: false, error: `第 ${i + 1} 条操作的 align 格式非法` }
    }

    const clean: PptOperation = { op: op as PptOperationKind, slideId: item.slideId }
    if (elementId) clean.elementId = elementId
    if (typeof item.text === 'string') clean.text = item.text
    if (typeof item.colorHex === 'string') clean.colorHex = item.colorHex
    if (typeof item.fontSizePt === 'number') clean.fontSizePt = item.fontSizePt
    if (typeof item.bold === 'boolean') clean.bold = item.bold
    if (typeof item.align === 'string') clean.align = item.align as PptAlign
    if (typeof item.fontFace === 'string') clean.fontFace = item.fontFace
    if (typeof item.note === 'string') clean.note = item.note
    ops.push(clean)
  }

  if (options?.requireScope && proposal?.scopeReferences === undefined) {
    return { ok: false, error: '提案缺少选区范围信息，拒绝应用' }
  }
  const scopeReferences = normalizePptScopeReferences(proposal?.scopeReferences)
  if (!scopeReferences) {
    return { ok: false, error: '提案选区范围格式非法，拒绝应用' }
  }
  if (scopeReferences.length > 0) {
    for (const op of ops) {
      if (!isPptOperationWithinScope(op, scopeReferences)) {
        return {
          ok: false,
          error: `请求超出本轮允许范围（out_of_scope）：操作指向 ${op.slideId}/${op.elementId ?? '*'}，但提案仅授权了生成时的选区引用范围。`
        }
      }
    }
  }
  return { ok: true, operations: ops, scopeReferences }
}
