import { ChatOpenAI } from './modelAdapter'
import { ChatAnthropic } from './modelAdapter'
import type { BaseChatModel } from './modelAdapter'
import type { ModelProviderProfile } from '@shared/protocol'
import { createReplayModel, wrapModelWithTracing } from './replay'

export function createChatModel(
  profile: ModelProviderProfile,
  options: { thinking?: boolean; isSubagent?: boolean } = {}
): BaseChatModel {
  // 任务回放：DESIGN_AGENT_REPLAY_TRACE 指向轨迹文件时直接返回脚本模型（不发网络请求、不校验 Key）
  const replayTrace = process.env.DESIGN_AGENT_REPLAY_TRACE?.trim()
  if (replayTrace) return createReplayModel(replayTrace)
  const model = buildRealModel(profile, options)
  // 任务录制：DESIGN_AGENT_TRACE_FILE 指向轨迹文件时，模型输出按序落盘（见 replay.ts）
  const traceFile = process.env.DESIGN_AGENT_TRACE_FILE?.trim()
  return traceFile ? wrapModelWithTracing(model, traceFile) : model
}

function buildRealModel(
  profile: ModelProviderProfile,
  options: { thinking?: boolean; isSubagent?: boolean } = {}
): BaseChatModel {
  const modelName =
    options.isSubagent && profile.subagentModel?.trim()
      ? profile.subagentModel.trim()
      : profile.model.trim()

  const apiKey = profile.apiKey.trim()
  if (!apiKey) {
    throw new Error(`未配置 API Key（模型配置：${profile.label}）。请先点击左下角「模型与 API 设置」填入有效的 API Key。`)
  }
  if (!modelName) {
    throw new Error(`未填写模型名称（模型配置：${profile.label}）。`)
  }

  const maxTokens = profile.maxOutputTokens ?? 16384

  if (profile.protocol === 'anthropic') {
    const cleanBase = profile.baseUrl
      .trim()
      .replace(/\/+$/, '')
      .replace(/\/v1$/i, '')
    const thinkingEnabled = Boolean(options.thinking && profile.supportsThinking)
    // @anthropic-ai/sdk 1.7+ 的 apiKeyAuth 默认只发 Authorization: Bearer；
    // 按 authStyle 显式控制 x-api-key 与 Bearer，确保经典 Anthropic 中转与 Claude Code AUTH_TOKEN 中转都能鉴权通过
    const authStyle = profile.authStyle ?? 'auto'
    const anthropicHeaders: Record<string, string | null> =
      authStyle === 'x-api-key'
        ? { 'x-api-key': apiKey, Authorization: null }
        : authStyle === 'bearer'
          ? { 'x-api-key': null }
          : { 'x-api-key': apiKey }
    return new ChatAnthropic({
      model: modelName,
      anthropicApiKey: apiKey,
      ...(cleanBase ? { anthropicApiUrl: cleanBase } : {}),
      clientOptions: { defaultHeaders: anthropicHeaders },
      maxTokens: thinkingEnabled ? Math.max(maxTokens, 16000) : maxTokens,
      streaming: true,
      ...(thinkingEnabled
        ? {
            thinking: {
              type: 'enabled',
              budget_tokens: Math.min(8000, Math.floor(Math.max(maxTokens, 16000) / 2))
            }
          }
        : {
            // 显式关闭：不传 thinking 时，部分 Anthropic 兼容中转（如 WB Proxy）
            // 会按自己的默认值把 reasoning effort 拉到 high，DeepSeek 每步先想几千 token，
            // 用户体感就是「这个项目里特别慢」。disabled 才会被映射成 none。
            thinking: { type: 'disabled' as const }
          })
    })
  }

  const cleanBase = profile.baseUrl.trim().replace(/\/+$/, '') || 'https://api.openai.com/v1'
  return new ChatOpenAI({
    model: modelName,
    apiKey,
    maxTokens,
    streaming: true,
    streamUsage: true,
    ...(profile.useResponsesApi ? { useResponsesApi: true } : {}),
    configuration: {
      baseURL: cleanBase
    }
  })
}
