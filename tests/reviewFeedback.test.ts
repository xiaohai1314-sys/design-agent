import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  computeReviewFeedbackStats,
  dedupeReviewFeedback,
  parseReviewFeedbackLine,
  reviewFeedbackKey,
  sanitizeReviewFeedbackPayload,
  type ReviewFeedbackRecord
} from '../src/shared/reviewFeedback'
import { appendReviewFeedback, getReviewFeedbackStats, readReviewFeedback } from '../src/main/reviewFeedback'

describe('computeReviewFeedbackStats', () => {
  const rec = (verdict: 'false-positive' | 'confirmed'): ReviewFeedbackRecord => ({
    imagePath: '/a.png',
    verdict,
    at: 1
  })

  it('没有反馈时误杀率为 null', () => {
    expect(computeReviewFeedbackStats([])).toEqual({
      confirmed: 0,
      falsePositive: 0,
      total: 0,
      falsePositiveRate: null
    })
  })

  it('按确认 / 误杀统计并计算比例', () => {
    const stats = computeReviewFeedbackStats([
      rec('false-positive'),
      rec('confirmed'),
      rec('confirmed'),
      rec('confirmed')
    ])
    expect(stats.confirmed).toBe(3)
    expect(stats.falsePositive).toBe(1)
    expect(stats.total).toBe(4)
    expect(stats.falsePositiveRate).toBeCloseTo(0.25)
  })
})

describe('审图反馈去重', () => {
  it('同一次审图判定只按最后一条算', () => {
    const records: ReviewFeedbackRecord[] = [
      { imagePath: '/a.png', verdict: 'false-positive', callId: 'c1', at: 1 },
      { imagePath: '/a.png', verdict: 'confirmed', callId: 'c1', at: 2 },
      { imagePath: '/a.png', verdict: 'confirmed', callId: 'c2', at: 3 }
    ]
    expect(reviewFeedbackKey(records[0])).toBe('call:c1')
    expect(dedupeReviewFeedback(records)).toEqual([records[1], records[2]])
    const stats = computeReviewFeedbackStats(records)
    expect(stats).toMatchObject({ confirmed: 2, falsePositive: 0, total: 2 })
    expect(stats.falsePositiveRate).toBe(0)
  })

  it('没有 callId 的旧记录无法判断是否同一轮，不去重', () => {
    const records: ReviewFeedbackRecord[] = [
      { imagePath: '/a.png', verdict: 'false-positive', at: 1 },
      { imagePath: '/a.png', verdict: 'false-positive', at: 2 }
    ]
    expect(reviewFeedbackKey(records[0])).toBeNull()
    expect(dedupeReviewFeedback(records)).toEqual(records)
    expect(computeReviewFeedbackStats(records).total).toBe(2)
  })
})

describe('parseReviewFeedbackLine', () => {
  it('接受合法记录并过滤非法 issues', () => {
    const line = JSON.stringify({
      imagePath: '/a.png',
      verdict: 'false-positive',
      issues: ['光线不足', 3, null],
      at: 123
    })
    expect(parseReviewFeedbackLine(line)).toEqual({
      imagePath: '/a.png',
      verdict: 'false-positive',
      issues: ['光线不足'],
      at: 123
    })
  })

  it('拒绝缺字段 / 未知 verdict / 非 JSON', () => {
    expect(parseReviewFeedbackLine('not json')).toBeNull()
    expect(parseReviewFeedbackLine(JSON.stringify({ imagePath: '/a.png', at: 1 }))).toBeNull()
    expect(
      parseReviewFeedbackLine(JSON.stringify({ imagePath: '/a.png', verdict: 'maybe', at: 1 }))
    ).toBeNull()
  })
})

describe('sanitizeReviewFeedbackPayload', () => {
  it('清洗长度并保留合法字段', () => {
    const payload = sanitizeReviewFeedbackPayload({
      imagePath: '/a.png',
      verdict: 'confirmed',
      issues: ['x'.repeat(600)],
      taskId: 't1',
      callId: 'c1'
    })
    expect(payload?.imagePath).toBe('/a.png')
    expect(payload?.issues?.[0]).toHaveLength(500)
    expect(payload?.taskId).toBe('t1')
  })

  it('拒绝空路径与未知 verdict', () => {
    expect(sanitizeReviewFeedbackPayload(null)).toBeNull()
    expect(sanitizeReviewFeedbackPayload({ imagePath: '', verdict: 'confirmed' })).toBeNull()
    expect(sanitizeReviewFeedbackPayload({ imagePath: '/a.png', verdict: 'x' })).toBeNull()
  })
})

describe('appendReviewFeedback / readReviewFeedback', () => {
  const dirs: string[] = []
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
  })

  it('追加后能读回并统计', () => {
    const dir = mkdtempSync(join(tmpdir(), 'review-feedback-'))
    dirs.push(dir)
    const file = join(dir, 'review-feedback.jsonl')
    appendReviewFeedback(file, { imagePath: '/a.png', verdict: 'false-positive' }, 10)
    appendReviewFeedback(file, { imagePath: '/b.png', verdict: 'confirmed' }, 20)
    const records = readReviewFeedback(file)
    expect(records).toHaveLength(2)
    const stats = getReviewFeedbackStats(file)
    expect(stats.total).toBe(2)
    expect(stats.falsePositiveRate).toBeCloseTo(0.5)
  })

  it('同一 callId 重复提交只留最后一条', () => {
    const dir = mkdtempSync(join(tmpdir(), 'review-feedback-'))
    dirs.push(dir)
    const file = join(dir, 'review-feedback.jsonl')
    appendReviewFeedback(file, { imagePath: '/a.png', verdict: 'false-positive', callId: 'c1' }, 10)
    appendReviewFeedback(file, { imagePath: '/a.png', verdict: 'false-positive', callId: 'c1' }, 11)
    appendReviewFeedback(file, { imagePath: '/a.png', verdict: 'confirmed', callId: 'c1' }, 12)
    appendReviewFeedback(file, { imagePath: '/b.png', verdict: 'confirmed', callId: 'c2' }, 13)
    const records = readReviewFeedback(file)
    expect(records).toHaveLength(2)
    expect(records.map((r) => [r.callId, r.verdict])).toEqual([
      ['c1', 'confirmed'],
      ['c2', 'confirmed']
    ])
    expect(getReviewFeedbackStats(file).total).toBe(2)
  })

  it('旧文件里的重复记录读回时也按 callId 收一次', () => {
    const dir = mkdtempSync(join(tmpdir(), 'review-feedback-'))
    dirs.push(dir)
    const file = join(dir, 'review-feedback.jsonl')
    const line = (verdict: string, at: number): string =>
      `${JSON.stringify({ imagePath: '/a.png', verdict, callId: 'c1', at })}\n`
    writeFileSync(file, line('false-positive', 1) + line('false-positive', 2) + line('confirmed', 3), 'utf8')
    const records = readReviewFeedback(file)
    expect(records).toHaveLength(1)
    expect(records[0].verdict).toBe('confirmed')
    expect(getReviewFeedbackStats(file)).toMatchObject({ confirmed: 1, falsePositive: 0, total: 1 })
  })

  it('文件不存在时返回空统计', () => {
    expect(getReviewFeedbackStats(join(tmpdir(), 'missing-review-feedback.jsonl')).total).toBe(0)
  })
})
