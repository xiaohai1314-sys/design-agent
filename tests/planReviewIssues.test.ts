import { describe, expect, it } from 'vitest'
import {
  reviewIssueKey,
  reviewIssueMarksFromPlan,
  reviewIssueStatus,
  type PlanDoc,
  type ReviewIssue
} from '../src/renderer/src/components/planReviewModel'

const wall = (thickness: number): Record<string, unknown> => ({
  id: 'W1',
  start: [0, 0],
  end: [4000, 0],
  thickness,
  height: 2800
})

const doc = (thickness = 200): PlanDoc => ({
  schema: 'design-agent/plan@1',
  walls: [wall(thickness)] as PlanDoc['walls'],
  openings: [],
  rooms: []
})

const issue = (overrides: Partial<ReviewIssue> = {}): ReviewIssue => ({
  id: 'I1',
  key: 'wall:W1',
  level: 'warn',
  text: '墙 W1 厚 200，确认墙厚',
  target: { kind: 'wall', id: 'W1' },
  point: [2000, 0],
  ...overrides
})

describe('reviewIssueKey', () => {
  it('优先用 prep 给的稳定 key', () => {
    expect(reviewIssueKey(issue())).toBe('wall:W1')
  })
  it('旧 prep 没有 key 时按关联构件推导', () => {
    expect(reviewIssueKey(issue({ key: undefined }))).toBe('wall:W1')
  })
  it('没有关联构件时按文字推导', () => {
    expect(reviewIssueKey(issue({ key: undefined, target: null, text: '合计面积偏低' }))).toBe('text:合计面积偏低')
  })
})

describe('reviewIssueStatus（逐条处理状态）', () => {
  it('没动过就是待核', () => {
    expect(reviewIssueStatus(issue(), doc(), doc(), {})).toBe('open')
  })
  it('关联构件改过就算已修改，不再挂在待核里', () => {
    expect(reviewIssueStatus(issue(), doc(200), doc(240), {})).toBe('modified')
  })
  it('属性顺序不同但内容一样不算修改', () => {
    const reordered = doc()
    reordered.walls[0] = { thickness: 200, height: 2800, end: [4000, 0], start: [0, 0], id: 'W1' } as PlanDoc['walls'][number]
    expect(reviewIssueStatus(issue(), doc(), reordered, {})).toBe('open')
  })
  it('人工标记优先于自动判断', () => {
    const marks = { 'wall:W1': { key: 'wall:W1', status: 'ignored' as const, reason: '现场确认' } }
    expect(reviewIssueStatus(issue(), doc(200), doc(240), marks)).toBe('ignored')
    const fixed = { 'wall:W1': { key: 'wall:W1', status: 'fixed' as const } }
    expect(reviewIssueStatus(issue(), doc(), doc(), fixed)).toBe('fixed')
  })
  it('构件已删除时交给调用方过滤，这里不冒充已处理', () => {
    const deleted: PlanDoc = { ...doc(), walls: [] }
    expect(reviewIssueStatus(issue(), doc(), deleted, {})).toBe('open')
  })
  it('没有关联构件的提示项只能靠人工标记', () => {
    const general = issue({ key: 'text:合计面积偏低', target: null })
    expect(reviewIssueStatus(general, doc(), doc(240), {})).toBe('open')
  })
})

describe('reviewIssueMarksFromPlan', () => {
  it('读回合法标记并保留忽略原因', () => {
    const plan = {
      review: {
        status: 'confirmed',
        issues: [
          { key: 'wall:W1', status: 'fixed' },
          { key: 'room:R1', status: 'ignored', reason: ' 现场复核 ' },
          { key: '', status: 'fixed' },
          { key: 'wall:W2', status: 'maybe' },
          { status: 'fixed' }
        ]
      }
    }
    expect(reviewIssueMarksFromPlan(plan)).toEqual({
      'wall:W1': { key: 'wall:W1', status: 'fixed' },
      'room:R1': { key: 'room:R1', status: 'ignored', reason: '现场复核' }
    })
  })
  it('没有 review 字段或格式不对时返回空表', () => {
    expect(reviewIssueMarksFromPlan(null)).toEqual({})
    expect(reviewIssueMarksFromPlan({})).toEqual({})
    expect(reviewIssueMarksFromPlan({ review: { issues: 'x' } })).toEqual({})
  })
})
