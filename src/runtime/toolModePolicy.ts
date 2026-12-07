import type { ComposerMode } from '@shared/protocol'

/**
 * 按输入区模式裁剪主智能体工具集：只去掉与当前意图无关的重型工具组，
 * 文件读写 / 交付 / 检索 / 子任务 / 项目记忆等核心工具在所有模式下都保留。
 */
export type ToolGroupKey =
  | 'image'
  | 'video'
  | 'modeling'
  | 'precision'
  | 'plan'
  | 'ppt'
  | 'review'

export const MODE_DROP_GROUPS: Record<ComposerMode, readonly ToolGroupKey[]> = {
  general: [],
  image: ['modeling', 'precision', 'plan', 'ppt'],
  modeling: ['video', 'ppt'],
  // 汇报模式必须保留生图与平面/算量：官方 report-pack 技能要求串起平面解析与效果图
  report: ['video', 'modeling', 'precision'],
  regulation: ['image', 'video', 'modeling', 'precision', 'plan', 'ppt', 'review']
}

export const COMPOSER_MODE_LABELS: Record<ComposerMode, string> = {
  general: '通用',
  image: '生图与修图',
  modeling: '三维建模',
  report: '汇报文档',
  regulation: '规范查阅'
}

/** 按模式汇总要裁掉的工具名；groups 提供每个工具组实际挂载的工具 */
export function droppedToolNames(
  mode: ComposerMode | undefined,
  groups: Record<ToolGroupKey, ReadonlyArray<{ name: string }>>
): Set<string> {
  const names = new Set<string>()
  for (const group of MODE_DROP_GROUPS[mode ?? 'general']) {
    for (const tool of groups[group]) names.add(tool.name)
  }
  return names
}
