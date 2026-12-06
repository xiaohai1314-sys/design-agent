import { describe, expect, it } from 'vitest'
import {
  filterTemplates,
  normalizePromptTemplates,
  matchImageChannel,
  normalizeModelName,
  promoteImageChannel,
  templateCategories,
  templateSummary,
  templateTopCategory,
  type PromptTemplate
} from '../src/renderer/src/promptTemplates'
import type { ImageGenChannel, ImageGenConfig } from '../src/shared/protocol'
import rawTemplates from '../src/renderer/src/config/promptTemplates.json'

// 模版 JSON 已从主 bundle 拆出（loadPromptTemplates 懒加载）；测试直接静态导入校验数据
const PROMPT_TEMPLATES = normalizePromptTemplates(rawTemplates)

/**
 * 提示词模版库回归：内置数据完整性（纯文本、无图片字段）、分类/搜索、
 * 绑定模型与生图渠道的同名匹配与提主渠道。
 */
describe('内置模版数据', () => {
  it('摘要折叠空白并截断，能看出分类与提示词开头', () => {
    const t: PromptTemplate = {
      id: 'x',
      name: '示例',
      model: 'Seedream 5.5',
      category: '风格迁移/室内',
      catalogs: [['风格迁移']],
      prompt: '现代客厅，暖色灯光，木地板\n大窗，低饱和'
    }
    expect(templateSummary(t, 20)).toBe('风格迁移/室内 · 现代客厅，暖色灯光，…')
  })

  it('官方模版已内置且每条都有提示词正文', () => {
    expect(PROMPT_TEMPLATES.length).toBeGreaterThan(1000)
    for (const t of PROMPT_TEMPLATES) {
      expect(t.id).toBeTruthy()
      expect(t.prompt.trim().length).toBeGreaterThan(0)
    }
  })

  it('不含任何图片字段（纯文本内置）', () => {
    for (const t of PROMPT_TEMPLATES) {
      const keys = Object.keys(t)
      expect(keys).not.toContain('image_file')
      expect(keys).not.toContain('image_url')
      expect(JSON.stringify(t)).not.toContain('baseImageList')
    }
  })

  it('含场地融合 3 条（2026-12-05 补齐的新分类）', () => {
    const names = PROMPT_TEMPLATES.map((t) => t.name)
    expect(names).toContain('建筑场地融合')
    expect(names).toContain('鸟瞰建筑场地融合')
    expect(names).toContain('鸟瞰建筑场地融合2')
  })
})

const sample: PromptTemplate[] = [
  {
    id: 'a',
    name: '景观风格迁移6',
    model: 'Seedream 5.5',
    category: '风格迁移/景观风格迁移',
    catalogs: [['风格迁移', '景观风格迁移']],
    prompt: '以图1为景观场景进行风格迁移'
  },
  {
    id: 'b',
    name: '建筑场地融合',
    model: 'Banana Pro',
    category: '场地融合',
    catalogs: [['场地融合']],
    prompt: '将图1的建筑放入图2场地'
  },
  {
    id: 'c',
    name: '室内清冷渲染',
    model: 'Seedream 5.5',
    category: '效果渲染/室内渲染',
    catalogs: [['效果渲染', '室内渲染']],
    prompt: '清冷色调的室内效果图'
  }
]

describe('分类与筛选', () => {
  it('一级分类取 catalogs 首段并计数', () => {
    expect(templateTopCategory(sample[0])).toBe('风格迁移')
    const cats = templateCategories(sample)
    expect(cats.map((c) => c.name).sort()).toEqual(['场地融合', '效果渲染', '风格迁移'])
    expect(cats.find((c) => c.name === '风格迁移')?.count).toBe(1)
  })

  it('按分类筛选', () => {
    expect(filterTemplates(sample, { category: '风格迁移' }).map((t) => t.id)).toEqual(['a'])
    expect(filterTemplates(sample, {}).length).toBe(3)
  })

  it('关键词搜索覆盖名称/分类/模型/正文，不区分大小写', () => {
    expect(filterTemplates(sample, { query: 'banana' }).map((t) => t.id)).toEqual(['b'])
    expect(filterTemplates(sample, { query: '室内' }).map((t) => t.id)).toEqual(['c'])
    expect(filterTemplates(sample, { query: '风格迁移' }).map((t) => t.id)).toEqual(['a'])
    expect(filterTemplates(sample, { category: '风格迁移', query: '室内' })).toEqual([])
  })
})

function channel(partial: Partial<ImageGenChannel>): ImageGenChannel {
  return {
    id: 'x',
    name: '渠道',
    enabled: true,
    baseUrl: '',
    apiKey: 'k',
    model: '',
    protocol: 'auto',
    ...partial
  }
}

describe('绑定模型匹配与提主渠道', () => {
  it('模型名归一抹平空格与符号', () => {
    expect(normalizeModelName('Seedream 5.5')).toBe('seedream55')
    expect(normalizeModelName('doubao-seedream-5_5')).toBe('doubao seedream55'.replace(' ', ''))
  })

  it('任一方向包含即命中（含 editModel）', () => {
    const channels = [
      channel({ id: 'c1', model: 'Kwai-Kolors/Kolors' }),
      channel({ id: 'c2', model: 'doubao-seedream-5.5-pro', editModel: 'gemini-banana-pro' })
    ]
    expect(matchImageChannel(channels, 'Seedream 5.5')?.id).toBe('c2')
    expect(matchImageChannel(channels, 'Banana Pro')?.id).toBe('c2')
    expect(matchImageChannel(channels, 'GPT-image-2')).toBeNull()
  })

  it('提主渠道：重排 channels 并同步平铺字段', () => {
    const c1 = channel({ id: 'c1', model: 'm1', baseUrl: 'https://a', apiKey: 'k1' })
    const c2 = channel({ id: 'c2', model: 'm2', baseUrl: 'https://b', apiKey: 'k2' })
    const cfg: ImageGenConfig = {
      enabled: true,
      baseUrl: c1.baseUrl,
      apiKey: 'k1',
      model: c1.model,
      channels: [c1, c2]
    }
    const next = promoteImageChannel(cfg, 'c2')
    expect(next.channels?.map((c) => c.id)).toEqual(['c2', 'c1'])
    expect(next.model).toBe('m2')
    expect(next.baseUrl).toBe('https://b')
    expect(next.apiKey).toBe('k2')
    // 已是主渠道 / 不存在时原样返回
    expect(promoteImageChannel(cfg, 'c1')).toBe(cfg)
    expect(promoteImageChannel(cfg, 'nope')).toBe(cfg)
  })
})
