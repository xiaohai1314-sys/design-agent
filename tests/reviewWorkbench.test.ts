import { describe, expect, it } from 'vitest'
import {
  buildImageReviewSidecar,
  buildRectificationCsv,
  countReviewStatuses,
  diffReviewProblems,
  drawingBaseOf,
  imageReviewSidecarPath,
  isActionableStatus,
  isImageReviewStale,
  migrateRectificationMarks,
  readHumanReviewItems,
  readImageReviewRecord,
  readRectificationMarks,
  rectificationStateOf,
  reviewItemAt,
  reviewItemKey,
  reviewResultKindOf,
  versionLabelOf,
  writeRectificationMarks,
  type RectificationRow
} from '../src/shared/reviewWorkbench'
import type { ReviewItem } from '../src/shared/reviewStatus'

function item(overrides: Partial<ReviewItem> = {}): ReviewItem {
  return {
    id: 'F1',
    status: 'fail',
    title: '门洞宽度',
    location: 'D1（户门）',
    detail: '850mm / 要求 ≥900mm',
    clause: 'GB 55038-2025 第 4.1.14 条',
    clauseRef: { standard: 'GB 55038-2025', article: '4.1.14' },
    requirement: '户门通行净宽不应小于 0.90m',
    level: 'must',
    target: { kind: 'opening', id: 'D1' },
    point: [100, 200],
    floor: null,
    ...overrides
  }
}

describe('reviewResultKindOf / 版本标签', () => {
  it('识别四类结果文件，普通 plan.json 不算', () => {
    expect(reviewResultKindOf('a/plan.codecheck.json')).toBe('codecheck')
    expect(reviewResultKindOf('a\\plan.audit.json')).toBe('audit')
    expect(reviewResultKindOf('a/plan.review.json')).toBe('review')
    expect(reviewResultKindOf('a/render.imagereview.json')).toBe('imagereview')
    expect(reviewResultKindOf('a/plan.json')).toBeNull()
  })
  it('同一图纸的不同版本归到同一基准名', () => {
    expect(drawingBaseOf('a/plan.v1.codecheck.json')).toBe('plan')
    expect(drawingBaseOf('a/plan.v2.codecheck.json')).toBe('plan')
    expect(drawingBaseOf('a/plan-2026-12-13.audit.json')).toBe('plan')
    expect(versionLabelOf('a/plan.v1.codecheck.json')).toBe('v1')
    expect(versionLabelOf('a/plan.codecheck.json')).toBe('plan')
  })
  it('普通图号末尾数字不是版本号', () => {
    expect(drawingBaseOf('a/A-101.codecheck.json')).toBe('A-101')
    expect(drawingBaseOf('a/A-102.codecheck.json')).toBe('A-102')
    expect(drawingBaseOf('a/A-101.codecheck.json')).not.toBe(drawingBaseOf('a/A-102.codecheck.json'))
    expect(versionLabelOf('a/A-101.codecheck.json')).toBe('A-101')
  })
  it('显式版本号与日期戳仍能识别', () => {
    expect(versionLabelOf('a/plan-2026-12-13.audit.json')).toBe('2026-12-13')
    expect(drawingBaseOf('a/plan-2026-12-13-v2.audit.json')).toBe('plan')
    expect(versionLabelOf('a/plan-2026-12-13-v2.audit.json')).toBe('v2')
    expect(drawingBaseOf('a/plan_Rev3.codecheck.json')).toBe('plan')
    expect(versionLabelOf('a/plan第2版.codecheck.json')).toBe('第2版')
  })
})

describe('reviewItemKey（跨版本 / 跨来源稳定标识）', () => {
  it('人工审核自带 key 时原样沿用', () => {
    expect(reviewItemKey(item({ key: 'wall:W1' }))).toBe('wall:W1')
  })
  it('有构件时按「构件 + 项目」区分同一构件上的不同问题', () => {
    expect(reviewItemKey(item())).toBe('opening:D1|门洞宽度')
    expect(reviewItemKey(item({ title: '门洞高度' }))).toBe('opening:D1|门洞高度')
  })
  it('多层同编号问题带上楼层，不共用整改标记', () => {
    const first = item({ floor: 1 })
    const second = item({ floor: 2 })
    expect(reviewItemKey(first)).toBe('opening:D1|门洞宽度|floor:1')
    expect(reviewItemKey(second)).toBe('opening:D1|门洞宽度|floor:2')
    expect(reviewItemKey(first)).not.toBe(reviewItemKey(second))
  })
  it('显式 key 在楼层未知时原样沿用，保持与 plan.json 对齐', () => {
    expect(reviewItemKey(item({ key: 'wall:W1', floor: null }))).toBe('wall:W1')
  })
  it('显式 key 在楼层已知时追加楼层，防止跨楼层串联', () => {
    expect(reviewItemKey(item({ key: 'wall:W1', floor: 2 }))).toBe('wall:W1|floor:2')
    expect(reviewItemKey(item({ key: 'wall:W1', floor: 1 }))).not.toBe(
      reviewItemKey(item({ key: 'wall:W1', floor: 2 }))
    )
  })
  it('按点击下标 + 楼层取回条目，同编号多层不会选错', () => {
    const first = item({ floor: 1 })
    const second = item({ floor: 2 })
    const items = [first, second]
    expect(reviewItemAt(items, { key: reviewItemKey(second), index: 1, floor: 2 })).toBe(second)
    expect(reviewItemAt(items, { key: reviewItemKey(second), index: 1, floor: 2 })).not.toBe(first)
    // 清单刷新后下标可能变化，仍按 key + 楼层兜底
    expect(reviewItemAt(items, { key: reviewItemKey(second), index: 0, floor: 2 })).toBe(second)
    expect(reviewItemAt(items, { key: reviewItemKey(second), index: 0, floor: 1 })).toBeNull()
  })
  it('没有构件时按项目 + 位置 + 条文兜底', () => {
    const key = reviewItemKey(item({ target: null, key: undefined }))
    expect(key).toContain('item:')
    expect(key).toContain('门洞宽度')
  })
})

describe('旧整改记录迁移（升级前 key 没有楼层）', () => {
  it('旧 key 只对应一个条目时迁移到带楼层的新 key', () => {
    const items = [item({ floor: 2 })]
    const oldKey = 'opening:D1|门洞宽度'
    const marks = { [oldKey]: { key: oldKey, status: 'fixed' as const, reason: '现场确认' } }
    const migrated = migrateRectificationMarks(items, marks)
    expect(migrated['opening:D1|门洞宽度|floor:2']).toEqual({
      key: 'opening:D1|门洞宽度|floor:2',
      status: 'fixed',
      reason: '现场确认'
    })
    expect(migrated[oldKey]).toBeUndefined()
  })

  it('旧 key 对应多个楼层时不猜，保持原样', () => {
    const items = [item({ floor: 1 }), item({ floor: 2 })]
    const oldKey = 'opening:D1|门洞宽度'
    const marks = { [oldKey]: { key: oldKey, status: 'ignored' as const } }
    const migrated = migrateRectificationMarks(items, marks)
    expect(migrated).toEqual(marks)
    expect(migrated['opening:D1|门洞宽度|floor:1']).toBeUndefined()
    expect(migrated['opening:D1|门洞宽度|floor:2']).toBeUndefined()
  })

  it('显式 key 的旧记录同样按唯一楼层迁移', () => {
    const items = [item({ key: 'shared', floor: 2 })]
    const migrated = migrateRectificationMarks(items, { shared: { key: 'shared', status: 'fixed' } })
    expect(migrated['shared|floor:2']).toEqual({ key: 'shared|floor:2', status: 'fixed' })
    expect(migrated.shared).toBeUndefined()
  })

  it('单层 / 楼层未知的旧 key 本来就是新 key，不动', () => {
    const items = [item({ floor: null })]
    const marks = { 'opening:D1|门洞宽度': { key: 'opening:D1|门洞宽度', status: 'fixed' as const } }
    expect(migrateRectificationMarks(items, marks)).toBe(marks)
  })

  it('新 key 已有记录时不覆盖，旧记录保留', () => {
    const items = [item({ floor: 2 })]
    const oldKey = 'opening:D1|门洞宽度'
    const newKey = 'opening:D1|门洞宽度|floor:2'
    const marks = {
      [oldKey]: { key: oldKey, status: 'fixed' as const },
      [newKey]: { key: newKey, status: 'ignored' as const }
    }
    const migrated = migrateRectificationMarks(items, marks)
    expect(migrated[newKey].status).toBe('ignored')
    expect(migrated[oldKey].status).toBe('fixed')
  })
})

describe('整改记录 review.issues', () => {
  it('读回合法标记，忽略非法项并保留原因 / 时间', () => {
    const marks = readRectificationMarks({
      review: {
        issues: [
          { key: 'opening:D1|门洞宽度', status: 'fixed', reason: ' 已改 ', at: 123 },
          { key: 'room:R1|直接采光', status: 'ignored' },
          { key: '', status: 'fixed' },
          { key: 'x', status: 'maybe' },
          { status: 'fixed' }
        ]
      }
    })
    expect(marks).toEqual({
      'opening:D1|门洞宽度': { key: 'opening:D1|门洞宽度', status: 'fixed', reason: '已改', at: 123 },
      'room:R1|直接采光': { key: 'room:R1|直接采光', status: 'ignored' }
    })
  })
  it('写回时保留 review 下其他字段，只替换 issues', () => {
    const next = writeRectificationMarks(
      { schema: 'x', review: { status: 'confirmed', issues: [{ key: 'old', status: 'fixed' }] } },
      { 'opening:D1|门洞宽度': { key: 'opening:D1|门洞宽度', status: 'ignored', reason: '现场确认' } },
      0
    )
    expect(next.schema).toBe('x')
    expect((next.review as Record<string, unknown>).status).toBe('confirmed')
    expect((next.review as Record<string, unknown>).issues).toEqual([
      { key: 'opening:D1|门洞宽度', status: 'ignored', reason: '现场确认' }
    ])
  })
  it('没标记就是待处理，标记后按 key 取状态', () => {
    const target = item()
    expect(rectificationStateOf(target, {})).toBe('open')
    expect(rectificationStateOf(target, { [reviewItemKey(target)]: { key: reviewItemKey(target), status: 'fixed' } })).toBe('fixed')
  })
  it('人工审核待核项映射成 warn / unverified，不冒充满足', () => {
    const items = readHumanReviewItems({
      issues: [
        { id: 'I1', key: 'wall:W1', level: 'warn', text: '墙厚确认', target: { kind: 'wall', id: 'W1' }, point: [1, 2] },
        { id: 'I2', key: 'text:合计', level: 'info', text: '合计面积偏低' }
      ]
    })
    expect(items[0]).toMatchObject({ key: 'wall:W1', status: 'warn', title: '墙厚确认', target: { kind: 'wall', id: 'W1' }, point: [1, 2], floor: null })
    expect(reviewItemKey(items[0])).toBe('wall:W1')
    expect(items[1]).toMatchObject({ key: 'text:合计', status: 'unverified', target: null })
  })
})

describe('diffReviewProblems（版本问题增减）', () => {
  it('按稳定 key 匹配，状态变化也保留', () => {
    const diff = diffReviewProblems([item()], [item({ status: 'warn' })])!
    expect(diff.beforeProblems).toBe(1)
    expect(diff.afterProblems).toBe(1)
    expect(diff.persisting).toHaveLength(1)
    expect(diff.persisting[0]).toMatchObject({ matchedBy: 'key', statusChanged: true })
    expect(diff.added).toHaveLength(0)
    expect(diff.resolved).toHaveLength(0)
  })
  it('构件 id 变了但项目 + 位置 + 条文唯一时仍算同一问题', () => {
    const before = item({ target: { kind: 'opening', id: 'D1' }, location: 'D1（户门）' })
    const after = item({ target: { kind: 'opening', id: 'D9' }, location: 'D9（户门）' })
    const diff = diffReviewProblems([before], [after])!
    expect(diff.persisting).toHaveLength(1)
    expect(diff.persisting[0].matchedBy).toBe('item')
    expect(diff.added).toHaveLength(0)
    expect(diff.resolved).toHaveLength(0)
  })
  it('两边都有多条同名问题时不做猜测匹配', () => {
    const beforeA = item({ target: { kind: 'opening', id: 'D1' }, location: 'D1（户门）' })
    const beforeB = item({ target: { kind: 'opening', id: 'D2' }, location: 'D2（户门）' })
    const afterA = item({ target: { kind: 'opening', id: 'D8' }, location: 'D8（户门）' })
    const afterB = item({ target: { kind: 'opening', id: 'D9' }, location: 'D9（户门）' })
    const diff = diffReviewProblems([beforeA, beforeB], [afterA, afterB])!
    expect(diff.persisting).toHaveLength(0)
    expect(diff.resolved).toHaveLength(2)
    expect(diff.added).toHaveLength(2)
  })
  it('真实新增与消除按方向归类，满足项不参与问题增减', () => {
    const removed = item({ title: '卧室面积', target: { kind: 'room', id: 'R1' } })
    const added = item({ title: '直接采光', target: { kind: 'room', id: 'R2' } })
    const pass = item({ status: 'pass', title: '层高', target: null })
    const diff = diffReviewProblems([removed, pass], [added, pass])!
    expect(diff.resolved.map((entry) => entry.before?.title)).toEqual(['卧室面积'])
    expect(diff.added.map((entry) => entry.after?.title)).toEqual(['直接采光'])
    expect(diff.persisting).toHaveLength(0)
  })
  it('任一版未判定时不产出增减，不能把旧问题算成已消除', () => {
    expect(diffReviewProblems([item()], [], { beforeJudged: true, afterJudged: false })).toBeNull()
    expect(diffReviewProblems([], [item()], { beforeJudged: false, afterJudged: true })).toBeNull()
    expect(diffReviewProblems([item()], [item()], { beforeJudged: true, afterJudged: true })).not.toBeNull()
  })
  it('多层同编号问题不会跨楼层配对', () => {
    const beforeFirst = item({ floor: 1 })
    const beforeSecond = item({ floor: 2 })
    const afterFirst = item({ floor: 1, status: 'warn' })
    const diff = diffReviewProblems([beforeFirst, beforeSecond], [afterFirst])!
    expect(diff.persisting).toHaveLength(1)
    expect(diff.persisting[0].before?.floor).toBe(1)
    expect(diff.resolved).toHaveLength(1)
    expect(diff.resolved[0].before?.floor).toBe(2)
    expect(diff.added).toHaveLength(0)
  })
  it('显式 key 相同但楼层不同时，版本对比也不跨楼层配对', () => {
    const beforeFirst = item({ key: 'shared', floor: 1 })
    const beforeSecond = item({ key: 'shared', floor: 2 })
    const afterFirst = item({ key: 'shared', floor: 1, status: 'warn' })
    const diff = diffReviewProblems([beforeFirst, beforeSecond], [afterFirst])!
    expect(diff.persisting).toHaveLength(1)
    expect(diff.persisting[0].before?.floor).toBe(1)
    expect(diff.resolved).toHaveLength(1)
    expect(diff.resolved[0].before?.floor).toBe(2)
    expect(diff.added).toHaveLength(0)
  })
})

describe('整改记录导出', () => {
  it('CSV 带 BOM，表头齐全，逗号 / 引号 / 换行正确转义', () => {
    const rows: RectificationRow[] = [
      {
        sourceLabel: '规范初查 · v1',
        sourcePath: 'C:/work/plan.codecheck.json',
        item: item({ title: '门洞宽度, "户门"', detail: '第一行\n第二行', floor: 2 }),
        state: 'ignored',
        reason: '现场确认'
      }
    ]
    const csv = buildRectificationCsv(rows)
    expect(csv.charCodeAt(0)).toBe(0xfeff)
    expect(csv).toContain('序号,来源,来源文件,楼层,项目,位置,审查结论,说明,依据,处理状态,处理原因')
    expect(csv).toContain('C:/work/plan.codecheck.json,2,')
    expect(csv).toContain('"门洞宽度, ""户门"""')
    expect(csv).toContain('"第一行\n第二行"')
    expect(csv).toContain('已忽略')
  })
  it('满足项不进整改清单', () => {
    expect(isActionableStatus('fail')).toBe(true)
    expect(isActionableStatus('warn')).toBe(true)
    expect(isActionableStatus('unverified')).toBe(true)
    expect(isActionableStatus('pass')).toBe(false)
  })
  it('统一状态计数', () => {
    expect(
      countReviewStatuses([item(), item({ status: 'warn' }), item({ status: 'pass' }), item({ status: 'unverified' })])
    ).toEqual({ fail: 1, warn: 1, pass: 1, unverified: 1 })
  })
})

describe('AI 效果图审查结果', () => {
  it('读取对话 toolData / sidecar 两种字段名', () => {
    expect(
      readImageReviewRecord({
        kind: 'image_review',
        imagePath: 'C:/work/render.png',
        imageMtimeMs: 123456,
        reviewed: true,
        pass: false,
        score: 62,
        issues: [' 客厅窗位置不对 ', ''],
        promptFix: '补上东侧窗'
      })
    ).toMatchObject({
      imagePath: 'C:/work/render.png',
      imageMtimeMs: 123456,
      reviewed: true,
      pass: false,
      score: 62,
      issues: [' 客厅窗位置不对 '],
      promptFix: '补上东侧窗'
    })
    expect(readImageReviewRecord({ kind: 'image_review', image: 'a.png', reviewed: false, pass: null })).toMatchObject({
      imagePath: 'a.png',
      reviewed: false,
      pass: null
    })
    expect(readImageReviewRecord({ kind: 'other' })).toBeNull()
  })
  it('sidecar 路径与内容保留真实判定和整改记录', () => {
    expect(imageReviewSidecarPath('C:\\work\\render.png')).toBe('C:/work/render.imagereview.json')
    const sidecar = buildImageReviewSidecar(
      { imagePath: 'C:/work/render.png', reviewed: true, pass: false, issues: ['窗位置不对'], imageMtimeMs: 987 },
      { 'image:窗位置不对#1': { key: 'image:窗位置不对#1', status: 'fixed' } },
      0
    )
    expect(sidecar).toMatchObject({
      kind: 'image_review',
      image: 'C:/work/render.png',
      imageMtimeMs: 987,
      pass: false,
      issues: ['窗位置不对']
    })
    expect((sidecar.review as Record<string, unknown>).issues).toEqual([
      { key: 'image:窗位置不对#1', status: 'fixed' }
    ])
  })
})

describe('图片审查记录过期判断', () => {
  it('审查时记录了图片 mtime，mtime 变了就过期', () => {
    const record = { imagePath: 'a.png', reviewed: true, pass: true, issues: [], imageMtimeMs: 100 }
    expect(isImageReviewStale(record, 100, 999)).toBe(false)
    expect(isImageReviewStale(record, 101, 999)).toBe(true)
  })
  it('旧记录没有 mtime 时退回审查时间', () => {
    const record = { imagePath: 'a.png', reviewed: true, pass: true, issues: [] }
    expect(isImageReviewStale(record, 100, 200)).toBe(false)
    expect(isImageReviewStale(record, 300, 200)).toBe(true)
  })
  it('当前 mtime 未知时不判过期', () => {
    const record = { imagePath: 'a.png', reviewed: true, pass: true, issues: [], imageMtimeMs: 1 }
    expect(isImageReviewStale(record, undefined, 0)).toBe(false)
  })
})
