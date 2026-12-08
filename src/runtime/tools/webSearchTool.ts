import { DynamicStructuredTool } from '../modelAdapter'
import { z } from 'zod'
import { resolveToolCallId } from './callId'
import type { WebSearchConfig, WebSearchToolData } from '@shared/protocol'
import { runWebSearch } from '@shared/webSearch'
import { TOOL_NAMES } from './toolNames'

export function createWebSearchTool(params: {
  config?: WebSearchConfig
  signal: AbortSignal
  recordToolData: (toolCallId: string, data: WebSearchToolData) => void
}): DynamicStructuredTool | null {
  if (params.config && params.config.enabled === false) return null
  const provider = params.config?.provider ?? 'duckduckgo'

  return new DynamicStructuredTool({
    name: TOOL_NAMES.WEB_SEARCH,
    description:
      '互联网实时检索工具：查询公开设计规范更新、施工材料工艺参数、品牌尺寸或行业参考资料，返回可核验的网页标题、URL 与摘要。',
    schema: z.object({
      query: z.string().min(1).describe('精准的联网搜索关键词'),
      max_results: z
        .number()
        .int()
        .min(1)
        .max(10)
        .optional()
        .describe('可选：返回条数（1–10，缺省 6）'),
      time_range: z
        .enum(['day', 'week', 'month', 'year'])
        .optional()
        .describe('可选：只看最近一段时间的结果（day/week/month/year），查规范更新或最新行情时用')
    }),
    func: async ({ query, max_results, time_range }, runManager, config) => {
      const callId =
        resolveToolCallId(runManager, config)

      const { provider: usedProvider, results } = await runWebSearch({
        config: params.config,
        query,
        signal: params.signal,
        options: { maxResults: max_results, timeRange: time_range }
      })

      params.recordToolData(callId, {
        kind: 'web_search',
        query,
        provider: usedProvider as typeof provider,
        results
      })

      if (results.length === 0) {
        return `联网检索未返回直接结果（检索词：${query}）。请尝试更换关键词或提示用户确认具体参数。`
      }

      return JSON.stringify({ query, provider: usedProvider, results }, null, 2)
    }
  })
}
