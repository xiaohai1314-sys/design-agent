import { describe, expect, it } from 'vitest'
import { isReviewResultPath, normalizeReviewStatus, readCodecheckVerdict, rulesLabelOf } from '../src/shared/reviewStatus'

describe('isReviewResultPath（审图结果文件路由）', () => {
  it('规范初查与综合审查结果都进审图面板', () => {
    expect(isReviewResultPath('C:/work/plan.codecheck.json')).toBe(true)
    expect(isReviewResultPath('C:/work/plan.audit.json')).toBe(true)
    expect(isReviewResultPath('C:\\work\\plan.audit.json')).toBe(true)
  })
  it('普通 JSON 不抢', () => {
    expect(isReviewResultPath('C:/work/plan.json')).toBe(false)
    expect(isReviewResultPath('C:/work/plan.codecheck.md')).toBe(false)
  })
})

describe('normalizeReviewStatus（统一审图状态）', () => {
  it('接受规范初查的英文状态', () => {
    expect(normalizeReviewStatus('fail')).toBe('fail')
    expect(normalizeReviewStatus('warn')).toBe('warn')
    expect(normalizeReviewStatus('pass')).toBe('pass')
  })
  it('接受中文状态与大小写差异', () => {
    expect(normalizeReviewStatus('不满足')).toBe('fail')
    expect(normalizeReviewStatus('需注意')).toBe('warn')
    expect(normalizeReviewStatus('满足')).toBe('pass')
    expect(normalizeReviewStatus('FAIL')).toBe('fail')
  })
  it('未知或缺失状态算未判定，不冒充通过', () => {
    expect(normalizeReviewStatus(undefined)).toBe('unverified')
    expect(normalizeReviewStatus('')).toBe('unverified')
    expect(normalizeReviewStatus('maybe')).toBe('unverified')
  })
})

describe('rulesLabelOf', () => {
  it('拼上规则版本', () => {
    expect(rulesLabelOf({ rules: '住宅户内基本尺寸', rulesVersion: '2.0.0' })).toBe('住宅户内基本尺寸（规则版本 2.0.0）')
    expect(rulesLabelOf({ rules: '住宅户内基本尺寸' })).toBe('住宅户内基本尺寸')
    expect(rulesLabelOf({ rulesVersion: '2.0.0' })).toBe('规则版本 2.0.0')
  })
})

describe('readCodecheckVerdict（规范初查结果）', () => {
  const judged = {
    rules: '住宅户内基本尺寸',
    rulesVersion: '2.0.0',
    covered: true,
    findings: [
      {
        status: 'fail',
        item: '门洞宽度',
        location: 'D1（户门）',
        detail: '850mm / 要求 ≥900mm',
        clause: 'GB 55038-2025 第 4.1.14 条',
        clause_ref: { standard: 'GB 55038-2025', article: '4.1.14' },
        requirement: '户门通行净宽不应小于 0.90m',
        target: { kind: 'opening', id: 'D1' },
        xy: [100, 200]
      },
      {
        status: 'pass',
        item: '卧室面积',
        location: '主卧',
        detail: '12.00㎡ / 要求 ≥5㎡',
        clause: 'GB 55038-2025 第 4.1.1 条',
        target: { kind: 'room', id: 'R1' },
        xy: [2000, 1500]
      }
    ]
  }

  it('有检查项：计数与文案和汇报一致', () => {
    const verdict = readCodecheckVerdict(judged)
    expect(verdict.judged).toBe(true)
    expect(verdict.counts).toEqual({ fail: 1, warn: 0, pass: 1, unverified: 0 })
    expect(verdict.summary).toBe('共 2 项：不满足 1，需注意 0，满足 1')
    expect(verdict.rules).toBe('住宅户内基本尺寸（规则版本 2.0.0）')
  })

  it('保留关联构件、坐标和条文号，供定位与规范溯源', () => {
    const verdict = readCodecheckVerdict(judged)
    expect(verdict.items[0]).toMatchObject({
      status: 'fail',
      title: '门洞宽度',
      location: 'D1（户门）',
      target: { kind: 'opening', id: 'D1' },
      point: [100, 200],
      clauseRef: { standard: 'GB 55038-2025', article: '4.1.14' }
    })
    expect(verdict.items[1]).toMatchObject({ status: 'pass', target: { kind: 'room', id: 'R1' } })
  })

  it('规则库不覆盖时不判定，并写明建筑类型', () => {
    const verdict = readCodecheckVerdict({ rules: '住宅户内基本尺寸', building_type: 'education', covered: false, findings: [] })
    expect(verdict.judged).toBe(false)
    expect(verdict.summary).toBe('未做判定：规则库不适用于教育（学校），没有逐条核对')
    expect(verdict.reason).toContain('没有判定不等于满足规范')
  })

  it('房间识别不全时不判定，并写出覆盖率', () => {
    const verdict = readCodecheckVerdict({ rules: '住宅户内基本尺寸', covered: true, room_coverage: 0.241, findings: [] })
    expect(verdict.judged).toBe(false)
    expect(verdict.summary).toBe('未做判定：识别到的房间只占外包面积 24%')
  })

  it('findings 为空也不算通过', () => {
    const verdict = readCodecheckVerdict({ covered: true, findings: [] })
    expect(verdict.judged).toBe(false)
    expect(verdict.summary).toBe('没有可判定的检查项')
  })

  it('综合审查 findings 为空是「没有发现问题」，不是未判定', () => {
    const verdict = readCodecheckVerdict({
      schema: 'design-agent/plan-audit@1',
      covered: true,
      rules: '平面综合审查',
      findings: []
    })
    expect(verdict.judged).toBe(true)
    expect(verdict.summary).toBe('共 0 项：不满足 0，需注意 0，满足 0')
  })

  it('结果显式 judged=true 时，空 findings 也按已判定处理', () => {
    const verdict = readCodecheckVerdict({ covered: true, judged: true, findings: [] })
    expect(verdict.judged).toBe(true)
  })

  it('未知状态计入未判定而不是通过', () => {
    const verdict = readCodecheckVerdict({ covered: true, findings: [{ status: 'unknown', item: '奇怪状态' }] })
    expect(verdict.counts).toMatchObject({ pass: 0, unverified: 1 })
    expect(verdict.summary).toBe('共 1 项：不满足 0，需注意 0，满足 0，未判定 1')
  })

  it('多层审查的问题带楼层，单层为 null', () => {
    const multi = readCodecheckVerdict({ covered: true, findings: [{ status: 'warn', item: '上下层柱不对位', floor: 2, xy: [10, 20] }] })
    expect(multi.items[0]).toMatchObject({ floor: 2, point: [10, 20] })
    const single = readCodecheckVerdict({ covered: true, findings: [{ status: 'pass', item: '卧室面积' }] })
    expect(single.items[0].floor).toBeNull()
  })
})
