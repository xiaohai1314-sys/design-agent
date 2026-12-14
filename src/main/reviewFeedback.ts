import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import {
  computeReviewFeedbackStats,
  dedupeReviewFeedback,
  parseReviewFeedbackLine,
  reviewFeedbackKey,
  type ReviewFeedbackPayload,
  type ReviewFeedbackRecord,
  type ReviewFeedbackStats
} from '@shared/reviewFeedback'

/** 审图反馈落在用户数据目录，不随工作区清理丢失 */
export function reviewFeedbackPath(userData: string): string {
  return join(userData, 'review-feedback.jsonl')
}

/**
 * 追加一条反馈。同一次审图判定（callId 相同）只保留最后一条：
 * 重复提交、重复点击、改主意都按一次算，否则误杀率会被重复记录拉偏。
 */
export function appendReviewFeedback(
  file: string,
  payload: ReviewFeedbackPayload,
  at = Date.now()
): ReviewFeedbackRecord {
  const record: ReviewFeedbackRecord = { ...payload, at }
  const key = reviewFeedbackKey(record)
  mkdirSync(dirname(file), { recursive: true })
  if (!key) {
    appendFileSync(file, `${JSON.stringify(record)}\n`, 'utf8')
    return record
  }
  const kept = readReviewFeedback(file).filter((r) => reviewFeedbackKey(r) !== key)
  writeFileSync(file, kept.map((r) => `${JSON.stringify(r)}\n`).join('') + `${JSON.stringify(record)}\n`, 'utf8')
  return record
}

export function readReviewFeedback(file: string): ReviewFeedbackRecord[] {
  try {
    const records = readFileSync(file, 'utf8')
      .split('\n')
      .filter((line) => line.trim())
      .map(parseReviewFeedbackLine)
      .filter((r): r is ReviewFeedbackRecord => r !== null)
    // 旧版本可能已经写进了重复记录：读的时候按 callId 收一次，统计不再被重复项影响
    return dedupeReviewFeedback(records)
  } catch {
    return []
  }
}

export function getReviewFeedbackStats(file: string): ReviewFeedbackStats {
  return computeReviewFeedbackStats(readReviewFeedback(file))
}
