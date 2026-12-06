import type { ImageGenChannel, ImageGenConfig } from '@shared/protocol'

/**
 * 提示词模版库（建筑学长官方模版纯文本内置，scripts/build-template-index.mjs 生成）。
 * 按 LI 的定调只嵌入提示词文本：点选模版 = 提示词全文填入提示词框 +
 * 绑定模型与已配置生图渠道同名时提为主渠道；不挂任何参考图。
 */
export interface PromptTemplate {
  id: string
  name: string
  /** 模版绑定的模型名（学长侧命名，如「Seedream 5.5」「Banana Pro」） */
  model: string
  /** 分类路径，如「风格迁移/景观风格迁移」 */
  category: string
  catalogs: string[][]
  prompt: string
}

/** 清洗内置 JSON（保留有 id 与提示词正文的条目） */
export function normalizePromptTemplates(raw: unknown): PromptTemplate[] {
  return (Array.isArray(raw) ? (raw as PromptTemplate[]) : []).filter(
    (t) => Boolean(t && typeof t.id === 'string' && typeof t.prompt === 'string' && t.prompt)
  )
}

let cachedTemplates: PromptTemplate[] | null = null

/**
 * 模版库懒加载（1.4MB JSON 不进主 bundle，首次打开模版弹层时才拉取并缓存）。
 * 弹层之外的调用方（测试、构建脚本）直接用 normalizePromptTemplates 配 JSON 导入。
 */
export async function loadPromptTemplates(): Promise<PromptTemplate[]> {
  if (!cachedTemplates) {
    const mod = await import('./config/promptTemplates.json')
    cachedTemplates = normalizePromptTemplates(mod.default)
  }
  return cachedTemplates
}

/** 列表里展示的短摘要：折叠空白，避免把整段提示词塞进窄窄一行 */
export function templateSummary(t: PromptTemplate, maxLength = 56): string {
  const raw = `${t.category || '未分类'} · ${t.prompt || ''}`
  const text = raw.replace(/\s+/g, ' ').trim()
  if (text.length <= maxLength) return text
  return `${text.slice(0, maxLength)}…`
}

/** 模版的一级分类（catalogs 首路径首段），按出现顺序去重 */
export function templateTopCategory(t: PromptTemplate): string {
  const first = t.catalogs?.[0]?.[0]?.trim()
  if (first) return first
  const seg = (t.category ?? '').split('/')[0]?.trim()
  return seg || '未分类'
}

/** 全部一级分类 + 计数，按条数降序、同数按名称排序（确定性） */
export function templateCategories(
  templates: PromptTemplate[]
): Array<{ name: string; count: number }> {
  const counts = new Map<string, number>()
  for (const t of templates) {
    const c = templateTopCategory(t)
    counts.set(c, (counts.get(c) ?? 0) + 1)
  }
  return [...counts.entries()]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'zh-CN'))
}

export interface TemplateFilter {
  /** 一级分类；空/undefined = 全部 */
  category?: string
  /** 搜索词：匹配名称、分类路径、绑定模型、提示词正文 */
  query?: string
}

/** 分类筛选 + 关键词搜索（不区分大小写），保持库内原顺序 */
export function filterTemplates(
  templates: PromptTemplate[],
  filter: TemplateFilter
): PromptTemplate[] {
  const category = filter.category?.trim()
  const q = filter.query?.trim().toLowerCase()
  return templates.filter((t) => {
    if (category && templateTopCategory(t) !== category) return false
    if (!q) return true
    const hay = `${t.name}\n${t.category}\n${t.model}\n${t.prompt}`.toLowerCase()
    return hay.includes(q)
  })
}

/** 模型名归一：小写 + 只留字母数字（「Seedream 5.5」→「seedream55」），抹平命名习惯差异 */
export function normalizeModelName(name: string): string {
  return (name ?? '').toLowerCase().replace(/[^a-z0-9]/g, '')
}

/**
 * 在渠道列表里找与模版绑定模型同名的渠道：归一后任一方向包含即命中
 * （渠道 model / editModel 都算）。归一后短于 4 个字符不参与匹配，避免误命中。
 */
export function matchImageChannel(
  channels: ImageGenChannel[],
  templateModel: string
): ImageGenChannel | null {
  const target = normalizeModelName(templateModel)
  if (target.length < 4) return null
  for (const ch of channels) {
    for (const raw of [ch.model, ch.editModel ?? '']) {
      const cand = normalizeModelName(raw)
      if (cand.length >= 4 && (cand.includes(target) || target.includes(cand))) return ch
    }
  }
  return null
}

/**
 * 把指定渠道提为主渠道：channels 重排 + 平铺字段同步为该渠道的值。
 * 主进程保存时 normalizeImageGenConfig 以平铺字段为准回写 channels[0]，两处必须一起改。
 */
export function promoteImageChannel(
  imageGen: ImageGenConfig,
  channelId: string
): ImageGenConfig {
  const channels = imageGen.channels ?? []
  const idx = channels.findIndex((c) => c.id === channelId)
  if (idx <= 0) return imageGen
  const target = channels[idx]
  const reordered = [target, ...channels.filter((_, i) => i !== idx)]
  const keyField = 'api' + 'Key'
  return {
    ...imageGen,
    baseUrl: target.baseUrl,
    [keyField]: target[keyField as 'apiKey'],
    model: target.model,
    editModel: target.editModel,
    defaultSize: target.defaultSize,
    ...(target.ccUid ? { ccUid: target.ccUid } : {}),
    channels: reordered
  }
}
