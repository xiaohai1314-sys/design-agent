/** 审图结果的用户反馈：用于统计闸门误杀率（falsePositive / 已判定总数）。 */
export type ReviewFeedbackVerdict = 'false-positive' | 'confirmed'

export interface ReviewFeedbackPayload {
  imagePath: string
  verdict: ReviewFeedbackVerdict
  issues?: string[]
  taskId?: string
  callId?: string
}

export interface ReviewFeedbackRecord extends ReviewFeedbackPayload {
  at: number
}

export interface ReviewFeedbackStats {
  /** 用户确认「确实有问题」的条数 */
  confirmed: number
  /** 用户标记为误杀的条数 */
  falsePositive: number
  /** 已反馈总数 */
  total: number
  /** 误杀率 = 误杀 / (确认 + 误杀)；没有反馈时为 null */
  falsePositiveRate: number | null
}

/**
 * 同一次审图判定的去重键：一次 review_image 调用只有一个 callId。
 * 没有 callId 的旧记录无法判断是不是同一轮，返回 null 表示不参与去重。
 */
export function reviewFeedbackKey(record: ReviewFeedbackPayload): string | null {
  return record.callId ? `call:${record.callId}` : null
}

/** 同一个 callId 只保留最后一条反馈：重复提交 / 改主意都只算一次，避免误杀率被重复记录拉偏 */
export function dedupeReviewFeedback(records: ReviewFeedbackRecord[]): ReviewFeedbackRecord[] {
  const lastIndex = new Map<string, number>()
  records.forEach((r, i) => {
    const key = reviewFeedbackKey(r)
    if (key) lastIndex.set(key, i)
  })
  return records.filter((r, i) => {
    const key = reviewFeedbackKey(r)
    return !key || lastIndex.get(key) === i
  })
}

export function computeReviewFeedbackStats(
  records: ReviewFeedbackRecord[]
): ReviewFeedbackStats {
  let confirmed = 0
  let falsePositive = 0
  for (const r of dedupeReviewFeedback(records)) {
    if (r.verdict === 'false-positive') falsePositive++
    else if (r.verdict === 'confirmed') confirmed++
  }
  const total = confirmed + falsePositive
  return {
    confirmed,
    falsePositive,
    total,
    falsePositiveRate: total === 0 ? null : falsePositive / total
  }
}

export function parseReviewFeedbackLine(line: string): ReviewFeedbackRecord | null {
  try {
    const raw = JSON.parse(line) as Record<string, unknown>
    if (typeof raw.imagePath !== 'string' || !raw.imagePath) return null
    if (raw.verdict !== 'false-positive' && raw.verdict !== 'confirmed') return null
    if (typeof raw.at !== 'number' || !Number.isFinite(raw.at)) return null
    return {
      imagePath: raw.imagePath,
      verdict: raw.verdict,
      ...(Array.isArray(raw.issues)
        ? { issues: raw.issues.filter((i): i is string => typeof i === 'string').slice(0, 20) }
        : {}),
      ...(typeof raw.taskId === 'string' ? { taskId: raw.taskId } : {}),
      ...(typeof raw.callId === 'string' ? { callId: raw.callId } : {}),
      at: raw.at
    }
  } catch {
    return null
  }
}

/** 渲染端 / IPC 入口的宽松清洗：限制长度，拒绝未知 verdict */
export function sanitizeReviewFeedbackPayload(raw: unknown): ReviewFeedbackPayload | null {
  if (!raw || typeof raw !== 'object') return null
  const rec = raw as Record<string, unknown>
  if (typeof rec.imagePath !== 'string' || !rec.imagePath.trim()) return null
  if (rec.verdict !== 'false-positive' && rec.verdict !== 'confirmed') return null
  return {
    imagePath: rec.imagePath.slice(0, 2048),
    verdict: rec.verdict,
    ...(Array.isArray(rec.issues)
      ? {
          issues: rec.issues
            .filter((i): i is string => typeof i === 'string')
            .map((i) => i.slice(0, 500))
            .slice(0, 20)
        }
      : {}),
    ...(typeof rec.taskId === 'string' ? { taskId: rec.taskId.slice(0, 128) } : {}),
    ...(typeof rec.callId === 'string' ? { callId: rec.callId.slice(0, 128) } : {})
  }
}
