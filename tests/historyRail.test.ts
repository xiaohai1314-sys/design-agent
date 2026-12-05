import { describe, expect, it } from 'vitest'
import {
  computeCurrentTurnId,
  findMatchIds,
  layoutRailBars,
  matchKeyword,
  nextMatchId,
  previewLine,
  previewText,
  stripMarkdownPreview,
  type RailMarkLike
} from '../src/renderer/src/historyRail'

const mark = (id: string, text = '', kind: 'user' | 'assistant' = 'user'): RailMarkLike => ({
  id,
  kind,
  text
})

describe('stripMarkdownPreview', () => {
  it('去掉代码围栏与语言标注，保留代码内容', () => {
    expect(stripMarkdownPreview('前\n```ts\nconst a = 1\n```\n后')).toBe('前\nconst a = 1\n后')
  })
  it('去掉行内反引号与粗体标记', () => {
    expect(stripMarkdownPreview('用 `div` 和 **重点** 与 __次要__')).toBe('用 div 和 重点 与 次要')
  })
  it('去掉行首标题标记', () => {
    expect(stripMarkdownPreview('# 标题\n正文\n## 二级')).toBe('标题\n正文\n二级')
  })
  it('链接只留文字、图片整段去掉', () => {
    expect(stripMarkdownPreview('看 [文档](https://x.y) 和 ![图](a.png) 完')).toBe('看 文档 和  完')
  })
})

describe('previewText / previewLine', () => {
  it('previewText 折叠空白并截断', () => {
    expect(previewText('a\n\n  b\tc')).toBe('a b c')
    expect(previewText('x'.repeat(200), 10)).toBe(`${'x'.repeat(10)}…`)
    expect(previewText('   ')).toBe('')
  })
  it('previewLine 取首个非空行并剥 markdown', () => {
    expect(previewLine('\n\n**第二行** 才是内容\n后面')).toBe('第二行 才是内容')
    expect(previewLine('   ')).toBe('（空内容）')
  })
})

describe('matchKeyword / findMatchIds', () => {
  it('不区分大小写子串匹配，空关键词不命中', () => {
    expect(matchKeyword('Hello World', 'hello')).toBe(true)
    expect(matchKeyword('Hello World', 'WORLD')).toBe(true)
    expect(matchKeyword('Hello', 'xyz')).toBe(false)
    expect(matchKeyword('Hello', '  ')).toBe(false)
  })
  it('findMatchIds 保持顺序、只返回命中', () => {
    const marks = [mark('a', '屋顶做法'), mark('b', '楼梯'), mark('c', '屋顶绿化')]
    expect(findMatchIds(marks, '屋顶')).toEqual(['a', 'c'])
    expect(findMatchIds(marks, '')).toEqual([])
  })
})

describe('nextMatchId', () => {
  const ids = ['a', 'b', 'c', 'd']
  const hits = new Set(['b', 'd'])
  it('从头开始找第一个命中', () => {
    expect(nextMatchId(ids, hits, null)).toBe('b')
  })
  it('从上次命中之后继续、末尾循环回头', () => {
    expect(nextMatchId(ids, hits, 'b')).toBe('d')
    expect(nextMatchId(ids, hits, 'd')).toBe('b')
  })
  it('afterId 不在序列中时从头找；无命中返回 null', () => {
    expect(nextMatchId(ids, hits, 'zzz')).toBe('b')
    expect(nextMatchId(ids, new Set(), null)).toBeNull()
    expect(nextMatchId([], hits, null)).toBeNull()
  })
})

describe('computeCurrentTurnId', () => {
  const offsets = [
    { id: 't1', top: 0 },
    { id: 't2', top: 300 },
    { id: 't3', top: 900 }
  ]
  it('取最后一个已滚过容器顶部的回合', () => {
    expect(computeCurrentTurnId(offsets, 0)).toBe('t1')
    expect(computeCurrentTurnId(offsets, 350)).toBe('t2')
    expect(computeCurrentTurnId(offsets, 5000)).toBe('t3')
  })
  it('容差内提前命中下一回合', () => {
    expect(computeCurrentTurnId(offsets, 280, 24)).toBe('t2')
    expect(computeCurrentTurnId(offsets, 270, 24)).toBe('t1')
  })
  it('空序列返回 null', () => {
    expect(computeCurrentTurnId([], 100)).toBeNull()
  })
})

describe('layoutRailBars', () => {
  it('空与单条', () => {
    expect(layoutRailBars([], 600).groups).toEqual([])
    const one = layoutRailBars([mark('a')], 600)
    expect(one.groups).toHaveLength(1)
    expect(one.groups[0].top).toBe(0.5)
  })
  it('间距充足时不聚合、均匀排布、热区不超过间距', () => {
    const marks = Array.from({ length: 11 }, (_, i) => mark(`m${i}`))
    const { groups, hitHeightPx } = layoutRailBars(marks, 600)
    expect(groups).toHaveLength(11)
    expect(groups[0].top).toBeCloseTo(0.03)
    expect(groups[10].top).toBeCloseTo(0.97)
    // 间距 = 0.94*600/10 = 56.4px > 7 → 热区取上限 7
    expect(hitHeightPx).toBe(7)
  })
  it('间距小于 7px 但大于 5px 时热区取间距（永不重叠）', () => {
    const marks = Array.from({ length: 101 }, (_, i) => mark(`m${i}`))
    const { groups, hitHeightPx } = layoutRailBars(marks, 620)
    // 间距 = 0.94*620/100 = 5.828px
    expect(groups).toHaveLength(101)
    expect(hitHeightPx).toBeCloseTo(5.828)
  })
  it('间距小于 5px 时聚合为组刻度，组间距达标', () => {
    const marks = Array.from({ length: 200 }, (_, i) => mark(`m${i}`))
    const { groups, hitHeightPx } = layoutRailBars(marks, 600)
    // 间距 = 0.94*600/199 ≈ 2.83px → 每组 ceil(5/2.83)=2 条
    expect(groups.length).toBe(100)
    expect(groups.every((g) => g.members.length >= 1)).toBe(true)
    expect(groups.reduce((acc, g) => acc + g.members.length, 0)).toBe(200)
    expect(groups[0].members.map((m) => m.id)).toEqual(['m0', 'm1'])
    expect(hitHeightPx).toBeLessThanOrEqual(7)
    expect(hitHeightPx).toBeGreaterThanOrEqual(5 - 1e-9)
  })
  it('轨道高度未知时退回不聚合', () => {
    const marks = Array.from({ length: 50 }, (_, i) => mark(`m${i}`))
    const { groups, hitHeightPx } = layoutRailBars(marks, 0)
    expect(groups).toHaveLength(50)
    expect(hitHeightPx).toBe(7)
  })
})
