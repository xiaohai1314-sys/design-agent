import type { AgentAttachment } from '@shared/protocol'
import type { FeatureFieldDraft, FeatureFormDraft } from './compose'

export const FEATURE_DRAFTS_STORAGE_KEY = 'design-agent:feature-form-drafts:v1'

type StorageLike = Pick<Storage, 'getItem' | 'setItem'>

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function sanitizeAttachment(value: unknown): AgentAttachment | null {
  if (!isRecord(value)) return null
  const { role, path, name, kind, size } = value
  if (typeof path !== 'string' || path.trim() === '') return null
  if (typeof name !== 'string') return null
  if (kind !== 'image' && kind !== 'file') return null
  const attachment: AgentAttachment = { path, name, kind }
  if (role === 'project_material' || role === 'ppt_template') attachment.role = role
  if (typeof size === 'number' && Number.isFinite(size)) attachment.size = size
  return attachment
}

function sanitizeFieldDraft(value: unknown): FeatureFieldDraft | null {
  if (!isRecord(value)) return null
  return {
    text: typeof value.text === 'string' ? value.text : '',
    attachments: Array.isArray(value.attachments)
      ? value.attachments
          .map(sanitizeAttachment)
          .filter((item): item is AgentAttachment => item !== null)
      : []
  }
}

function sanitizeDraft(value: unknown): FeatureFormDraft | null {
  if (!isRecord(value) || !isRecord(value.fields)) return null
  const fields: Record<string, FeatureFieldDraft> = {}
  for (const [code, raw] of Object.entries(value.fields)) {
    const field = sanitizeFieldDraft(raw)
    if (field) fields[code] = field
  }
  return { fields }
}

function resolveStorage(storage?: StorageLike | null): StorageLike | null {
  if (storage !== undefined) return storage
  try {
    return typeof window !== 'undefined' ? window.localStorage : null
  } catch {
    return null
  }
}

/** 读取按卡片 featureCode 分组的表单草稿；逐条校验结构，无效条目跳过，损坏或不可用时退回空草稿 */
export function loadFeatureDrafts(storage?: StorageLike | null): Record<string, FeatureFormDraft> {
  const s = resolveStorage(storage)
  if (!s) return {}
  try {
    const raw = s.getItem(FEATURE_DRAFTS_STORAGE_KEY)
    if (!raw) return {}
    const parsed: unknown = JSON.parse(raw)
    if (!isRecord(parsed)) return {}
    const drafts: Record<string, FeatureFormDraft> = {}
    for (const [code, value] of Object.entries(parsed)) {
      const draft = sanitizeDraft(value)
      if (draft) drafts[code] = draft
    }
    return drafts
  } catch {
    return {}
  }
}

/** 保存表单草稿；配额满或存储不可用时静默降级为会话内状态 */
export function saveFeatureDrafts(
  drafts: Record<string, FeatureFormDraft>,
  storage?: StorageLike | null
): void {
  const s = resolveStorage(storage)
  if (!s) return
  try {
    s.setItem(FEATURE_DRAFTS_STORAGE_KEY, JSON.stringify(drafts))
  } catch {
    // 存储不可用时保留内存草稿即可
  }
}
