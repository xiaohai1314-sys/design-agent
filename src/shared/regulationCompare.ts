import type { RegulationChunk } from './protocol'

export type RegulationCompareMatch = 'mapped' | 'same-clause' | 'keyword' | 'none'

export interface NumericFact {
  /** 原始写法（含单位），用于界面直接展示 */
  raw: string
  value: number
  unit?: string
}

/** 标准号归一：去空白、去书名号、统一大写，便于 GB 55037-2022 与 GB55037-2022 对齐 */
export function normalizeStandardNo(value: string): string {
  return value
    .toUpperCase()
    .replace(/[《》]/g, '')
    .replace(/\s+/g, '')
}

/** 从「GB 55037-2022《建筑防火通用规范》」里拆出标准号 */
const STANDARD_NO_RE =
  /(?:GB|DB\d{2}|JGJ|CJJ|CECS|T\/[A-Z]+)\s*\/?\s*T?\s*\d{2,5}(?:[-—]\d{4})?/i

export function standardNoFromSupersededBy(value?: string): string | null {
  if (!value) return null
  const match = STANDARD_NO_RE.exec(value)
  return match ? match[0].replace(/\s+/g, ' ').trim() : null
}

/** 从「GB 55037-2022《建筑防火通用规范》」里拆出标准名 */
export function standardNameFromSupersededBy(value?: string): string | null {
  if (!value) return null
  const match = /《([^》]+)》/.exec(value)
  return match ? match[1].trim() : null
}

export function normalizeClauseId(value: string): string {
  return value.replace(/[\s第条款]/g, '').toLowerCase()
}

const NUMBER_RE =
  /(\d+(?:\.\d+)?)\s*(m²|㎡|平方米|m2|mm|cm|m|米|%|人|个|层|小时|h|min|分钟|kg|kN|dB|lx)?/g

/**
 * 抽取条文里的数值提示（含单位优先）。
 * 只用于「新旧对照」时快速定位可能变化的限值，不作为合规结论依据；
 * 自动抽取可能夹带条号或年份噪声，界面需标注「自动抽取」。
 */
export function extractNumericFacts(text: string): NumericFact[] {
  const cleaned = text.replace(/^\s*\d+(?:\.\d+)+\s*/, '')
  const facts: NumericFact[] = []
  const seen = new Set<string>()
  for (const match of cleaned.matchAll(NUMBER_RE)) {
    const raw = match[0].trim()
    const value = Number(match[1])
    const unit = match[2]
    // 无单位且落在年份区间：大概率是标准年份，不是限值
    if (!unit && value >= 1900 && value <= 2100) continue
    // 无单位且是纯整数小段：可能是条号残留（如 5.5.17 被拆开），跳过
    if (!unit && !raw.includes('.')) continue
    const key = `${value}|${unit ?? ''}`
    if (seen.has(key)) continue
    seen.add(key)
    facts.push({ raw, value, ...(unit ? { unit } : {}) })
    if (facts.length >= 12) break
  }
  return facts
}

const STOP_CHARS = new Set([
  '的',
  '了',
  '和',
  '与',
  '及',
  '或',
  '应',
  '不',
  '宜',
  '必',
  '须',
  '得',
  '可',
  '在',
  '为',
  '按',
  '当',
  '时',
  '其',
  '该',
  '本',
  '条',
  '款',
  '项',
  '是',
  '有',
  '无',
  '中',
  '上',
  '下',
  '内',
  '外'
])

/** 中文字符 + 二元组重叠度，足够给「疑似对应条文」排序；不追求语义理解 */
export function clauseSimilarity(a: string, b: string): number {
  const tokensOf = (text: string): Set<string> => {
    const normalized = text.replace(/[\s，。；：、（）()《》【】,.;:!?！？]/g, '')
    const set = new Set<string>()
    for (const ch of normalized) {
      if (!STOP_CHARS.has(ch)) set.add(ch)
    }
    for (let i = 0; i < normalized.length - 1; i++) {
      const bigram = normalized.slice(i, i + 2)
      if (!STOP_CHARS.has(bigram[0]) && !STOP_CHARS.has(bigram[1])) set.add(bigram)
    }
    return set
  }
  const left = tokensOf(a)
  const right = tokensOf(b)
  if (left.size === 0 || right.size === 0) return 0
  let intersection = 0
  for (const token of left) {
    if (right.has(token)) intersection += 1
  }
  return intersection / Math.sqrt(left.size * right.size)
}

/**
 * 在继任标准候选条文里挑对应条：优先语料标注的条款级映射，其次同条号，再次文本相近。
 * 返回空数组时由调用方明确提示「未定位到对应条文」，不能假装已对照。
 */
export function pickSuccessorClauses(
  current: RegulationChunk,
  candidates: RegulationChunk[],
  limit = 3
): { clauses: RegulationChunk[]; match: RegulationCompareMatch } {
  if (current.successorClauses !== undefined) {
    const mappedIds = current.successorClauses.map(normalizeClauseId).filter(Boolean)
    // 空数组 = 已逐条核查无对应条文：直接返回 none，不再按文本相近猜测（猜测会把无关条文当对应条）
    if (mappedIds.length === 0) return { clauses: [], match: 'none' }
    const mapped = candidates.filter((candidate) =>
      mappedIds.includes(normalizeClauseId(candidate.clauseId))
    )
    if (mapped.length > 0) {
      // 标注映射是整理语料时逐条核对的对应关系，不按候选上限截断
      return { clauses: mapped, match: 'mapped' }
    }
    // 标注了对应条但本地未加载到（继任标准缺失对应条）时，回落同条号/文本相近
  }
  const targetClause = normalizeClauseId(current.clauseId)
  // PDF 语料的条号常是 P1/P2（按页切块），跨标准没有可比性，不能拿 P1 当同条号
  if (targetClause && !/^p\d+$/.test(targetClause)) {
    const sameClause = candidates.filter(
      (candidate) => normalizeClauseId(candidate.clauseId) === targetClause
    )
    if (sameClause.length > 0) {
      return { clauses: sameClause.slice(0, limit), match: 'same-clause' }
    }
  }
  const scored = candidates
    .map((candidate) => ({ candidate, score: clauseSimilarity(current.text, candidate.text) }))
    .filter((entry) => entry.score >= 0.18)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((entry) => entry.candidate)
  if (scored.length > 0) return { clauses: scored, match: 'keyword' }
  return { clauses: [], match: 'none' }
}
