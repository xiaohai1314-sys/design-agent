import type { RegulationScope } from '@shared/protocol'

/** 本地查规范历史：只记录问题与入口，不缓存回答正文（回答仍在对话记录里） */
export interface RegulationHistoryEntry {
  id: string
  question: string
  scope: RegulationScope
  createdAt: number
}

const KEY = 'design-agent:regulation-history'
const MAX = 50

function storage(): Storage | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null
  } catch {
    return null
  }
}

export function readRegulationHistory(): RegulationHistoryEntry[] {
  const store = storage()
  if (!store) return []
  try {
    const parsed = JSON.parse(store.getItem(KEY) ?? '[]') as unknown
    if (!Array.isArray(parsed)) return []
    return parsed
      .filter((item): item is RegulationHistoryEntry => {
        if (!item || typeof item !== 'object') return false
        const entry = item as Partial<RegulationHistoryEntry>
        return (
          typeof entry.id === 'string' &&
          typeof entry.question === 'string' &&
          (entry.scope === 'comprehensive' || entry.scope === 'retrieve' || entry.scope === 'qa') &&
          typeof entry.createdAt === 'number'
        )
      })
      .slice(0, MAX)
  } catch {
    return []
  }
}

export function pushRegulationHistory(question: string, scope: RegulationScope): void {
  const text = question.trim()
  if (!text) return
  const store = storage()
  if (!store) return
  const list = readRegulationHistory().filter(
    (entry) => !(entry.question === text && entry.scope === scope)
  )
  list.unshift({
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    question: text,
    scope,
    createdAt: Date.now()
  })
  try {
    store.setItem(KEY, JSON.stringify(list.slice(0, MAX)))
  } catch {
    // 存储已满或隐私模式：历史只是便利功能，失败不影响检索
  }
}

export function clearRegulationHistory(): void {
  try {
    storage()?.removeItem(KEY)
  } catch {
    // ignore
  }
}
