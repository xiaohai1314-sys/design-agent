import { describe, expect, it } from 'vitest'
import type { AgentAttachment } from '@shared/protocol'
import {
  FEATURE_CATALOG,
  FEATURE_CATEGORIES,
  FEATURE_FORMS,
  composeFeatureSubmission,
  filterFeatures,
  validateFeatureDraft,
  type FeatureCatalogItem,
  type FeatureFieldDef,
  type FeatureFormDraft
} from '../src/renderer/src/features/taskForm/compose'

describe('任务卡目录静态一致性', () => {
  it('每张卡都有唯一 featureCode 且必填元数据齐全', () => {
    const codes = FEATURE_CATALOG.map((f) => f.featureCode)
    expect(new Set(codes).size).toBe(codes.length)
    for (const f of FEATURE_CATALOG) {
      expect(f.featureCode).toMatch(/^[A-Z]\d+\.\d+$/)
      expect(f.title.trim()).not.toBe('')
      expect(f.category.trim()).not.toBe('')
      expect(Array.isArray(f.searchAlias)).toBe(true)
    }
  })

  it('每张有 skills 绑定的卡，绑定的技能名非空且不重复', () => {
    for (const f of FEATURE_CATALOG) {
      if (!f.skills) continue
      expect(f.skills.length, f.featureCode).toBeGreaterThan(0)
      expect(new Set(f.skills).size, f.featureCode).toBe(f.skills.length)
      for (const s of f.skills) {
        expect(s.trim(), f.featureCode).not.toBe('')
      }
    }
  })

  it('每个出现在目录里的 featureCode 都有表单定义，且表单必填字段编码前缀一致', () => {
    for (const f of FEATURE_CATALOG) {
      const form = FEATURE_FORMS[f.featureCode]
      expect(form, `${f.featureCode} 缺表单`).toBeTruthy()
      const fields = form!.fields
      expect(fields.length, f.featureCode).toBeGreaterThan(0)
      // 编码规范：<code>.r0/oN/extra，order 唯一且递增
      const orders = fields.map((x) => x.order)
      expect(new Set(orders).size, f.featureCode).toBe(orders.length)
      for (const field of fields) {
        expect(field.code.startsWith(`${f.featureCode}.`), field.code).toBe(true)
        expect(['text', 'textFile', 'file']).toContain(field.widget)
      }
      // 至少一个必填项
      expect(fields.some((x) => x.required), f.featureCode).toBe(true)
    }
  })

  it('分类集合覆盖目录中出现的所有分类', () => {
    const used = new Set(FEATURE_CATALOG.map((f) => f.category))
    for (const c of used) {
      expect(FEATURE_CATEGORIES).toContain(c)
    }
  })

  it('B2.7 室内毛坯设计允许只上传照片，空间类型可留空由 AI 推断', () => {
    const fields = FEATURE_FORMS['B2.7'].fields
    const spaceType = fields.find((f) => f.code === 'B2.7.r1')
    expect(spaceType?.label).toBe('空间类型')
    expect(spaceType?.required).toBe(false)
    const photoOnly = {
      fields: {
        'B2.7.r0': {
          text: '',
          attachments: [{ path: 'C:/tmp/room.png', name: 'room.png', kind: 'image' }]
        }
      }
    } as unknown as FeatureFormDraft
    expect(validateFeatureDraft(fields, photoOnly)).toEqual([])
  })

  it('B2.5 创意快速渲染指向写实渲染模板，而非插画风模板', () => {
    const feature = FEATURE_CATALOG.find((f) => f.featureCode === 'B2.5')
    expect(feature?.templates).toEqual(['image-prompt-rewrite/realistic_precise_render.md'])
    expect(feature?.templates).not.toContain('image-prompt-rewrite/illustration_render.md')
  })

  it('B2.2 平面布局不再把住宅专用技能放进候选池', () => {
    const feature = FEATURE_CATALOG.find((f) => f.featureCode === 'B2.2')
    expect(feature?.skills).not.toContain('residential-2d-planlayout')
    expect(feature?.skills).not.toContain('residential-cad-planlayout')
    expect(feature?.skills).toEqual(expect.arrayContaining(['image-prompt-rewrite', 'cad']))
  })
})

describe('filterFeatures', () => {
  it('全部分类不过滤、指定分类按 category 精确匹配', () => {
    const all = filterFeatures(FEATURE_CATALOG, '全部', '')
    expect(all).toHaveLength(FEATURE_CATALOG.length)
    const gen = filterFeatures(FEATURE_CATALOG, '生图', '')
    expect(gen.length).toBeGreaterThan(0)
    expect(gen.every((f) => f.category === '生图')).toBe(true)
  })

  it('推荐分类只出有 recommendTab 的卡', () => {
    const rec = filterFeatures(FEATURE_CATALOG, '推荐', '')
    expect(rec.every((f) => Boolean(f.recommendTab))).toBe(true)
  })

  it('搜索命中标题/编码/别名，大小写不敏感', () => {
    const byCode = filterFeatures(FEATURE_CATALOG, '', 'b4.1')
    expect(byCode.some((f) => f.featureCode === 'B4.1')).toBe(true)
    // searchAlias 命中（别名表里有"画质增强"这类映射）
    const all = FEATURE_CATALOG
    expect(filterFeatures(all, '', all[0].title).length).toBeGreaterThan(0)
  })

  it('不匹配的搜索返回空数组', () => {
    expect(filterFeatures(FEATURE_CATALOG, '', 'zzz-no-match-zzz')).toHaveLength(0)
  })

  it('分类 + 搜索叠加取交集', () => {
    const both = filterFeatures(FEATURE_CATALOG, '生图', 'zzz-no-match-zzz')
    expect(both).toHaveLength(0)
  })
})

const TEXT_FIELD: FeatureFieldDef = { code: 'X1.r0', label: '需求', widget: 'text', required: true, placeholder: '', order: 1 }
const FILE_FIELD: FeatureFieldDef = { code: 'X1.r1', label: '底图', widget: 'file', required: true, placeholder: '', order: 2 }
const OPT_FIELD: FeatureFieldDef = { code: 'X1.o0', label: '补充', widget: 'text', required: false, placeholder: '', order: 3 }

const fileAtt = (name: string): AgentAttachment => ({ path: `C:/tmp/${name}`, name, kind: 'file' })

describe('validateFeatureDraft', () => {
  it('必填项缺失时报字段编码；空白文本不算填写', () => {
    expect(validateFeatureDraft([TEXT_FIELD], {} as FeatureFormDraft)).toEqual(['X1.r0'])
    const draft = { fields: { 'X1.r0': { text: '  有内容  ' } } } as unknown as FeatureFormDraft
    expect(validateFeatureDraft([TEXT_FIELD], draft)).toEqual([])
    // 空白文本不算填写
    const blank = { fields: { 'X1.r0': { text: '   ' } } } as unknown as FeatureFormDraft
    expect(validateFeatureDraft([TEXT_FIELD], blank)).toEqual(['X1.r0'])
  })

  it('text 字段只认文本；file 字段只认附件；textFile 二选一', () => {
    // text 字段挂附件不能替代文本
    const textWithFile = { fields: { 'X1.r0': { attachments: [fileAtt('a.pdf')] } } } as unknown as FeatureFormDraft
    expect(validateFeatureDraft([TEXT_FIELD], textWithFile)).toEqual(['X1.r0'])

    // file 字段写文字不能替代附件
    const fileWithText = { fields: { 'X1.r1': { text: '写文字不算' } } } as unknown as FeatureFormDraft
    expect(validateFeatureDraft([FILE_FIELD], fileWithText)).toEqual(['X1.r1'])
  })

  it('textFile 字段文本或附件二选一即可', () => {
    const TF: FeatureFieldDef = { code: 'X2.r0', label: '资料', widget: 'textFile', required: true, placeholder: '', order: 1 }
    const byText = { fields: { 'X2.r0': { text: '描述' } } } as unknown as FeatureFormDraft
    expect(validateFeatureDraft([TF], byText)).toEqual([])
    const byFile = { fields: { 'X2.r0': { attachments: [fileAtt('a.pdf')] } } } as unknown as FeatureFormDraft
    expect(validateFeatureDraft([TF], byFile)).toEqual([])
    expect(validateFeatureDraft([TF], {} as FeatureFormDraft)).toEqual(['X2.r0'])
  })
})

describe('composeFeatureSubmission', () => {
  const feature: FeatureCatalogItem = {
    featureCode: 'X1.1',
    title: '测试能力',
    category: '测试',
    description: '',
    order: 999,
    searchAlias: [],
    skills: ['cad'],
    templates: ['tpl-a']
  }

  it('按 order 排序输出段落，附件全局编号，可选空项跳过', () => {
    const draft = {
      fields: {
        'X1.o0': { text: '可选内容' },
        'X1.r0': { text: '做一版效果图' },
        'X1.r1': { attachments: [fileAtt('a.png'), fileAtt('b.png')] }
      }
    } as unknown as FeatureFormDraft
    const sub = composeFeatureSubmission(feature, [TEXT_FIELD, FILE_FIELD, OPT_FIELD], draft)
    // 段落顺序 = 字段 order（需求 → 底图 → 补充），不是 draft 的键序
    expect(sub.text.indexOf('【需求】')).toBeLessThan(sub.text.indexOf('【底图】'))
    expect(sub.text.indexOf('【底图】')).toBeLessThan(sub.text.indexOf('【补充】'))
    expect(sub.text).toContain('附件[1] a.png')
    expect(sub.text).toContain('附件[2] b.png')
    expect(sub.attachments.map((a) => a.name)).toEqual(['a.png', 'b.png'])
    // 可选项有内容则保留
    expect(sub.text).toContain('【补充】')
  })

  it('标题取第一个有文字的必填非文件字段，截 20 字符', () => {
    const draft = { fields: { 'X1.r0': { text: '一'.repeat(30) } } } as unknown as FeatureFormDraft
    const sub = composeFeatureSubmission(feature, [TEXT_FIELD], draft)
    expect(sub.title).toBe(`测试能力：${'一'.repeat(20)}`)
  })

  it('无文字标题时退回能力名；sceneParam 带全路由信息', () => {
    const draft = { fields: { 'X1.r1': { attachments: [fileAtt('x.dwg')] } } } as unknown as FeatureFormDraft
    const sub = composeFeatureSubmission(feature, [FILE_FIELD], draft)
    expect(sub.title).toBe('测试能力')
    expect(sub.sceneParam).toEqual({
      toolTitle: '测试能力',
      featureCode: 'X1.1',
      skills: ['cad'],
      templates: ['tpl-a']
    })
  })

  it('可选字段为空时整段跳过，不出空段落', () => {
    const draft = { fields: { 'X1.r0': { text: '内容' } } } as unknown as FeatureFormDraft
    const sub = composeFeatureSubmission(feature, [TEXT_FIELD, OPT_FIELD], draft)
    expect(sub.text).not.toContain('【补充】')
  })
})
