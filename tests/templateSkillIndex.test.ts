import { describe, expect, it } from 'vitest'
import {
  SKILL_SPLIT_THRESHOLD,
  extractOfficialTemplates,
  groupTemplatesForSkill,
  renderSkillTemplateFile,
  renderSkillTemplateIndex,
  type SkillTemplateRecord
} from '../scripts/build-template-index.mjs'
import rawTemplates from '../src/renderer/src/config/promptTemplates.json'

/**
 * 技能词源分片回归：模版库降级为 image-prompt-rewrite 技能词源后，
 * scripts/build-template-index.mjs 的分类拆分必须确定性、无丢失，
 * 且分片渲染保留 name/model/category/prompt 全文。
 */
function rec(partial: Partial<SkillTemplateRecord>): SkillTemplateRecord {
  return {
    id: partial.id ?? 'id-x',
    name: partial.name ?? '模版',
    model: partial.model ?? 'Banana Pro',
    category: partial.category ?? '',
    catalogs: partial.catalogs ?? [],
    prompt: partial.prompt ?? '提示词正文'
  }
}

describe('groupTemplatesForSkill 分类拆分', () => {
  it('小分类合为一个文件，文件名取一级分类', () => {
    const groups = groupTemplatesForSkill([
      rec({ id: '1', name: '乙', catalogs: [['氛围转换']] }),
      rec({ id: '2', name: '甲', catalogs: [['氛围转换']] })
    ])
    expect(groups).toHaveLength(1)
    expect(groups[0].fileName).toBe('氛围转换.md')
    expect(groups[0].title).toBe('氛围转换')
    // 组内按名称排序
    expect(groups[0].entries.map((e) => e.name)).toEqual(['乙', '甲'].sort())
  })

  it('一级分类缺失时回退 category 首段，再缺失归「未分类」', () => {
    const groups = groupTemplatesForSkill([
      rec({ id: '1', category: '风格迁移/景观风格迁移', catalogs: [] }),
      rec({ id: '2', category: '', catalogs: [] })
    ])
    const titles = groups.map((g) => g.title)
    expect(titles).toContain('风格迁移')
    expect(titles).toContain('未分类')
  })

  it('大分类（超过阈值）按二级分类细拆，无二级分类归「其他」', () => {
    const list: SkillTemplateRecord[] = []
    for (let i = 0; i < SKILL_SPLIT_THRESHOLD + 1; i++) {
      list.push(
        rec({
          id: `a-${i}`,
          name: `建筑模版${i}`,
          catalogs: [['效果渲染', '建筑渲染']]
        })
      )
    }
    list.push(rec({ id: 'b-0', name: '无二级', catalogs: [['效果渲染']] }))
    const groups = groupTemplatesForSkill(list)
    expect(groups.map((g) => g.fileName)).toEqual(['效果渲染-其他.md', '效果渲染-建筑渲染.md'])
    const other = groups.find((g) => g.fileName === '效果渲染-其他.md')!
    expect(other.entries).toHaveLength(1)
    const arch = groups.find((g) => g.fileName === '效果渲染-建筑渲染.md')!
    expect(arch.entries).toHaveLength(SKILL_SPLIT_THRESHOLD + 1)
  })

  it('文件名清洗非法字符与空白', () => {
    const groups = groupTemplatesForSkill([
      rec({ id: '1', catalogs: [['户型填色 ']] }),
      rec({ id: '2', catalogs: [['a/b:c']] })
    ])
    const names = groups.map((g) => g.fileName)
    expect(names).toContain('户型填色.md')
    expect(names).toContain('a-b-c.md')
  })

  it('真实内置数据：分组不丢条目且每条只出现一次', () => {
    const all = rawTemplates as SkillTemplateRecord[]
    const groups = groupTemplatesForSkill(all)
    const total = groups.reduce((s, g) => s + g.entries.length, 0)
    expect(total).toBe(all.length)
    const ids = groups.flatMap((g) => g.entries.map((e) => e.id))
    expect(new Set(ids).size).toBe(all.length)
    expect(groups.length).toBeGreaterThan(10)
  })
})

describe('分片渲染', () => {
  it('分片保留 name/model/category/prompt 全文', () => {
    const [group] = groupTemplatesForSkill([
      rec({
        id: '1',
        name: '景观风格迁移6',
        model: 'Seedream 5.5',
        category: '风格迁移/景观风格迁移',
        catalogs: [['风格迁移', '景观风格迁移']],
        prompt: '以图1为构图基础，以图2为风格参考。'
      })
    ])
    const md = renderSkillTemplateFile(group)
    expect(md).toContain('## 景观风格迁移6')
    expect(md).toContain('绑定模型：Seedream 5.5')
    expect(md).toContain('分类：风格迁移/景观风格迁移')
    expect(md).toContain('以图1为构图基础，以图2为风格参考。')
  })

  it('索引列出全部分片与总条数', () => {
    const groups = groupTemplatesForSkill([
      rec({ id: '1', catalogs: [['氛围转换']] }),
      rec({ id: '2', catalogs: [['视角转换']] })
    ])
    const index = renderSkillTemplateIndex(groups)
    expect(index).toContain('氛围转换.md')
    expect(index).toContain('视角转换.md')
    expect(index).toContain('共 2 条')
  })
})

describe('extractOfficialTemplates', () => {
  it('只取 official、去重、去空提示词', () => {
    const out = extractOfficialTemplates([
      { source: 'official', id: '1', name: 'a', prompt: ' x ' },
      { source: 'official', id: '1', name: 'dup', prompt: 'y' },
      { source: 'community', id: '2', name: 'b', prompt: 'z' },
      { source: 'official', id: '3', name: 'c', prompt: '  ' }
    ] as never[])
    expect(out).toHaveLength(1)
    expect(out[0].prompt).toBe('x')
  })
})
