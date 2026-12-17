import { describe, expect, test } from 'vitest'
import {
  buildModelItems,
  buildRootItems,
  filterSlashItems,
  firstSelectableIndex,
  formatContextUsage,
  moveSlashSelection,
  parseSlashQuery,
  type SlashItem
} from '../src/renderer/src/slashMenu'

describe('parseSlashQuery', () => {
  test('空输入打 / 激活，返回空过滤词', () => {
    expect(parseSlashQuery('/')).toBe('')
  })
  test('继续打字即过滤词', () => {
    expect(parseSlashQuery('/压缩')).toBe('压缩')
    expect(parseSlashQuery('/his')).toBe('his')
  })
  test('不以 / 开头不激活', () => {
    expect(parseSlashQuery('你好')).toBeNull()
    expect(parseSlashQuery('')).toBeNull()
    expect(parseSlashQuery(' /')).toBeNull()
  })
  test('出现空格或换行后不再是命令', () => {
    expect(parseSlashQuery('/旁问 查')).toBeNull()
    expect(parseSlashQuery('/\n')).toBeNull()
  })
})

describe('filterSlashItems', () => {
  const items: SlashItem[] = [
    { id: 'a', group: 'g', label: 'Compact context', keywords: 'compact context 压缩 上下文', kind: 'action', action: 'compact-context' },
    { id: 'b', group: 'g', label: 'btw', keywords: 'btw side ask 旁问', kind: 'action', action: 'side-ask' },
    { id: 'c', group: 'g', label: 'Switch model', hint: 'channel', keywords: 'model profile 切换 模型', kind: 'drill', drill: 'models' }
  ]
  test('空过滤词返回全量', () => {
    expect(filterSlashItems(items, '')).toHaveLength(3)
  })
  test('按中文标题命中', () => {
    expect(filterSlashItems(items, '压缩').map((i) => i.id)).toEqual(['a'])
  })
  test('按英文关键词命中（不区分大小写）', () => {
    expect(filterSlashItems(items, 'SIDE').map((i) => i.id)).toEqual(['b'])
    expect(filterSlashItems(items, 'MODEL').map((i) => i.id)).toEqual(['c'])
  })
  test('无命中返回空', () => {
    expect(filterSlashItems(items, '不存在的词')).toHaveLength(0)
  })
})

describe('moveSlashSelection / firstSelectableIndex', () => {
  const items: SlashItem[] = [
    { id: 'info', group: 'g', label: '用量', keywords: '', kind: 'info', detail: '1/2' },
    { id: 'a', group: 'g', label: 'A', keywords: '', kind: 'action', action: 'side-ask' },
    { id: 'b', group: 'g', label: 'B', keywords: '', kind: 'action', action: 'side-ask', disabledReason: '不可用' },
    { id: 'c', group: 'g', label: 'C', keywords: '', kind: 'drill', drill: 'models' }
  ]
  test('跳过信息行与置灰项', () => {
    expect(firstSelectableIndex(items)).toBe(1)
    expect(moveSlashSelection(items, 1, 1)).toBe(3)
  })
  test('循环回绕', () => {
    expect(moveSlashSelection(items, 3, 1)).toBe(1)
    expect(moveSlashSelection(items, 1, -1)).toBe(3)
  })
  test('无可选条目返回 -1', () => {
    expect(moveSlashSelection([items[0]], -1, 1)).toBe(-1)
    expect(firstSelectableIndex([items[0]])).toBe(-1)
  })
})

describe('buildRootItems（裁减后范围）', () => {
  const base = {
    hasAssistantTurn: true,
    hasApiKey: true,
    running: false,
    hasActiveTask: true,
    currentModelLabel: 'gpt-x',
    profileCount: 2,
    contextUsageText: '1,000 / 64,000（2%）'
  }
  test('只含智能体特性五项：旁问/压缩/用量/分叉/换模型', () => {
    const ids = buildRootItems(base).map((i) => i.id)
    expect(ids).toEqual(['side-ask', 'compact-context', 'context-usage', 'branch-fork', 'switch-model'])
  })
  test('根级菜单是 Claude Code 式命令：/btw /compact /context /fork /model', () => {
    const commands = buildRootItems(base).map((i) => i.command)
    expect(commands).toEqual(['btw', 'compact', 'context', 'fork', 'model'])
  })
  test('被裁项不进菜单：历史查询/任务卡片/生图配方/模式切换/技能/灵感案例', () => {
    const items = buildRootItems(base)
    const labels = items.map((i) => i.label).join(' ')
    for (const banned of ['history', 'task card', 'recipe', 'mode switch', 'skill', 'inspiration']) {
      expect(labels.toLowerCase()).not.toContain(banned)
    }
    expect(items.some((i) => i.id === 'history-search')).toBe(false)
  })
  test('齐备时无置灰（除信息行）', () => {
    const items = buildRootItems(base)
    for (const it of items) {
      if (it.kind !== 'info') expect(it.disabledReason).toBeUndefined()
    }
    expect(items.find((i) => i.id === 'context-usage')?.detail).toContain('64,000')
  })
  test('运行中压缩置灰；无模型时旁问/压缩置灰', () => {
    const running = buildRootItems({ ...base, running: true })
    expect(running.find((i) => i.id === 'compact-context')?.disabledReason).toContain('running')
    const noKey = buildRootItems({ ...base, hasApiKey: false })
    expect(noKey.find((i) => i.id === 'side-ask')?.disabledReason).toBeTruthy()
    expect(noKey.find((i) => i.id === 'compact-context')?.disabledReason).toBeTruthy()
  })
  test('无可分叉回答时分叉置灰；无实测用量时不出现信息行', () => {
    const items = buildRootItems({ ...base, hasAssistantTurn: false, contextUsageText: null })
    expect(items.find((i) => i.id === 'branch-fork')?.disabledReason).toContain('fork')
    expect(items.find((i) => i.id === 'context-usage')).toBeUndefined()
  })
})

describe('buildModelItems', () => {
  test('当前激活渠道打标', () => {
    const models = buildModelItems(
      [
        { id: 'p1', model: 'm1', label: '渠道一' },
        { id: 'p2', model: 'm2', label: '渠道二' }
      ],
      'p2'
    )
    expect(models).toHaveLength(2)
    expect(models[1].current).toBe(true)
    expect(models[0].payload).toBe('p1')
  })
})

describe('formatContextUsage', () => {
  test('有实测输入量时格式化并算占比', () => {
    expect(formatContextUsage(32000, 64000)).toBe('32,000 / 64,000 (50%)')
  })
  test('窗口未声明时用运行时同款缺省 64000', () => {
    expect(formatContextUsage(6400, undefined)).toBe('6,400 / 64,000 (10%)')
  })
  test('无实测数据返回 null（不编数字）', () => {
    expect(formatContextUsage(undefined, 64000)).toBeNull()
    expect(formatContextUsage(0, 64000)).toBeNull()
  })
})
