import { appendFileSync, mkdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import {
  computeReviewFeedbackStats,
  parseReviewFeedbackLine,
  type ReviewFeedbackPayload,
  type ReviewFeedbackRecord,
  type ReviewFeedbackStats
} from '@shared/reviewFeedback'

/** 审图反馈落在用户数据目录，不随工作区清理丢失 */
export function reviewFeedbackPath(userData: string): string {
  return join(userData, 'review-feedback.jsonl')
}

export function appendReviewFeedback(
  file: string,
  payload: ReviewFeedbackPayload,
  at = Date.now()
): ReviewFeedbackRecord {
  const record: ReviewFeedbackRecord = { ...payload, at }
  mkdirSync(dirname(file), { recursive: true })
  appendFileSync(file, `${JSON.stringify(record)}\n`, 'utf8')
  return record
}

export function readReviewFeedback(file: string): ReviewFeedbackRecord[] {
  try {
    return readFileSync(file, 'utf8')
      .split('\n')
      .filter((line) => line.trim())
      .map(parseReviewFeedbackLine)
      .filter((r): r is ReviewFeedbackRecord => r !== null)
  } catch {
    return []
  }
}

export function getReviewFeedbackStats(file: string): ReviewFeedbackStats {
  return computeReviewFeedbackStats(readReviewFeedback(file))
}
