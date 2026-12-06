import type { BaseChatModel } from '@langchain/core/language_models/chat_models'
import type { BaseMessage } from '@langchain/core/messages'
import { AIMessageChunk, AIMessage } from '@langchain/core/messages'
import type { DynamicStructuredTool } from '@langchain/core/tools'

/**
 * P1-3：runtime 与 LangChain 的唯一接触层。
 * LangChain 消息/流块上未经类型声明的运行时字段（additional_kwargs.reasoning_content、
 * usage_metadata、invalid_tool_calls、chunk concat、bindTools 返回值）在此收拢，
 * 项目里其余模块不得再对 LangChain 对象做结构断言。
 *
 * 验收（整改报告）：`grep "as unknown as" src/runtime` 只允许命中本文件
 * （checkpoint/documentTool/clipEngine 的 cast 与 LangChain 无关，见文件尾注释）。
 */

/** bindTools 的返回类型在 BaseChatModel 上没有单独声明，收拢到 adapter */
export type ToolBoundModel = {
  stream: (messages: BaseMessage[], options?: Record<string, unknown>) => Promise<AsyncIterable<unknown>>
}

export function bindToolsToModel(model: BaseChatModel, tools: DynamicStructuredTool[]): ToolBoundModel {
  const bound = model.bindTools ? model.bindTools(tools) : model
  return bound as unknown as ToolBoundModel
}

export interface StreamDeltas {
  textDelta: string
  reasoningDelta: string
}

/**
 * 从流块提取文本与推理增量。
 * 覆盖三路来源：additional_kwargs.reasoning_content / reasoning（OpenAI 兼容中转），
 * content 数组的 text / thinking / reasoning.summary 块（Anthropic、Responses API）。
 */
export function extractStreamDeltas(chunk: unknown): StreamDeltas {
  let textDelta = ''
  let reasoningDelta = ''

  const addKw = (chunk as { additional_kwargs?: Record<string, unknown> }).additional_kwargs
  if (addKw) {
    if (typeof addKw.reasoning_content === 'string') {
      reasoningDelta += addKw.reasoning_content
    } else if (typeof addKw.reasoning === 'string') {
      reasoningDelta += addKw.reasoning
    }
  }

  const content = (chunk as { content?: unknown }).content
  if (typeof content === 'string') {
    textDelta += content
  } else if (Array.isArray(content)) {
    for (const part of content) {
      if (!part || typeof part !== 'object') continue
      const p = part as Record<string, unknown>
      if (p.type === 'text' && typeof p.text === 'string') {
        textDelta += p.text
      } else if (p.type === 'thinking' && typeof p.thinking === 'string') {
        reasoningDelta += p.thinking
      } else if (p.type === 'reasoning' && typeof p.summary === 'string') {
        reasoningDelta += p.summary
      }
    }
  }

  return { textDelta, reasoningDelta }
}

/** 把一个流块聚合进已累积的 AIMessage（chunk.concat 是运行时方法，类型上未声明） */
export function concatAiChunks(aggregated: AIMessage | null, chunk: AIMessage): AIMessage {
  if (!aggregated) return chunk
  const concat = (aggregated as unknown as { concat?: (c: AIMessage) => AIMessage }).concat
  return concat ? concat.call(aggregated, chunk) : aggregated
}

export interface AiMessageFacts {
  usage: {
    inputTokens: number
    outputTokens: number
    cacheReadTokens: number
    cacheCreationTokens: number
    totalTokens: number
  } | null
  toolCalls: Array<{ id: string; name: string; args: Record<string, unknown> }>
  invalidToolCalls: Array<{ id?: string; name?: string; args?: string; error?: string }>
}

/** AIMessage 上 usage_metadata / invalid_tool_calls 为运行时字段，一次读取收拢 */
export function readAiMessageFacts(message: AIMessage): AiMessageFacts {
  const raw = message as unknown as {
    usage_metadata?: {
      input_tokens?: number
      output_tokens?: number
      total_tokens?: number
      input_token_details?: { cache_read?: number; cache_creation?: number }
    }
    invalid_tool_calls?: Array<{ id?: string; name?: string; args?: string; error?: string }>
  }

  const um = raw.usage_metadata
  const usage = um
    ? {
        inputTokens: Number(um.input_tokens ?? 0),
        outputTokens: Number(um.output_tokens ?? 0),
        cacheReadTokens: Number(um.input_token_details?.cache_read ?? 0),
        cacheCreationTokens: Number(um.input_token_details?.cache_creation ?? 0),
        totalTokens: Number(um.total_tokens ?? Number(um.input_tokens ?? 0) + Number(um.output_tokens ?? 0))
      }
    : null

  return {
    usage,
    toolCalls: (message.tool_calls ?? []).map((tc) => ({
      id: tc.id || '',
      name: tc.name,
      args: (tc.args ?? {}) as Record<string, unknown>
    })),
    invalidToolCalls: raw.invalid_tool_calls ?? []
  }
}

/** 流块收窄为 AIMessage（LangChain 流返回宽类型） */
export function asAiMessage(chunk: unknown): AIMessage | null {
  return chunk instanceof AIMessage || chunk instanceof AIMessageChunk ? (chunk as AIMessage) : null
}

/** 工具调用带 configurable.toolCallId（callId.ts 解析用）；透传 signal 以便用户「停止」能取消长工具 */
export function toolInvokeConfig(toolCallId: string, signal?: AbortSignal): Record<string, unknown> {
  return {
    signal,
    configurable: { toolCallId }
  } as Record<string, unknown>
}

/*
 * 与 LangChain 无关、无需收拢的结构断言（各自领域的运行时格式，不是模型库接触点）：
 * - checkpoint.ts:328 SystemMessage content 块数组（自有序列化格式）
 * - projectProfile.ts:131 JSON patch 合并结果
 * - tools/clipEngine.ts:293 onnxruntime tensor data
 * - tools/documentTool.ts:139 mammoth 动态导入（包无自带类型，单层窄断言）
 * - tools/workspaceTools.ts:279 图块 degrade 输出
 * - index.ts:88 process.parentPort（worker_threads 环境探测）
 */


// 单一接触层：runtime 其余模块与 main 的 CC Switch 测活都从这里取 LangChain 类型/构造器。
// 规则 langchain-only-via-adapter 由 .dependency-cruiser.cjs 机器校验。
export {
  AIMessage,
  AIMessageChunk,
  BaseMessage,
  HumanMessage,
  SystemMessage,
  ToolMessage,
  type ToolCall
} from '@langchain/core/messages'
export type { BaseChatModel } from '@langchain/core/language_models/chat_models'
export { DynamicStructuredTool } from '@langchain/core/tools'
export { ChatOpenAI } from '@langchain/openai'
export { ChatAnthropic } from '@langchain/anthropic'
