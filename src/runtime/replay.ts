import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { AIMessageChunk } from '@langchain/core/messages'
import type { BaseMessage } from '@langchain/core/messages'
import type { BaseChatModel } from '@langchain/core/language_models/chat_models'
import { asAiMessage } from './modelAdapter'

/**
 * 任务回放（智能体行为回归网）：
 * - 录制：环境变量 DESIGN_AGENT_TRACE_FILE=<路径> 时，模型每次 stream 调用的输出块
 *   按顺序写入轨迹文件（首次写入覆盖旧文件）；
 * - 回放：环境变量 DESIGN_AGENT_REPLAY_TRACE=<路径> 时，createChatModel 直接返回脚本模型，
 *   按轨迹顺序吐出录制的流块、不发任何网络请求。工具照常真实执行——
 *   断言落在「工具调用序列 + 终态事件」上，而不是模型自由度上。
 *
 * 轨迹是模型侧的忠实记录（content / tool_call_chunks / usage / reasoning 等），
 * 不记录请求正文（体积大且随系统提示词漂移），只留请求摘要用于诊断对照。
 */

export interface SerializedChunk {
  content?: unknown
  tool_call_chunks?: unknown
  usage_metadata?: unknown
  additional_kwargs?: unknown
  response_metadata?: unknown
}

export interface TraceStep {
  /** 该步请求的摘要（仅诊断用，不参与回放匹配） */
  request: { messageCount: number; lastUserText?: string }
  chunks: SerializedChunk[]
}

export interface TraceFile {
  version: 1
  createdAt: number
  steps: TraceStep[]
}

/** LangChain 流块 → 可 JSON 序列化的最小字段集（其余字段回放时不需要） */
export function serializeChunk(chunk: unknown): SerializedChunk | null {
  if (!asAiMessage(chunk)) return null
  const pick = (value: unknown): unknown => {
    if (value === undefined) return undefined
    try {
      return JSON.parse(JSON.stringify(value)) as unknown
    } catch {
      return undefined
    }
  }
  const c = chunk as {
    content?: unknown
    tool_call_chunks?: unknown
    usage_metadata?: unknown
    additional_kwargs?: unknown
    response_metadata?: unknown
  }
  const out: SerializedChunk = {}
  if (c.content !== undefined) out.content = pick(c.content)
  if (c.tool_call_chunks !== undefined) out.tool_call_chunks = pick(c.tool_call_chunks)
  if (c.usage_metadata !== undefined) out.usage_metadata = pick(c.usage_metadata)
  if (c.additional_kwargs !== undefined) out.additional_kwargs = pick(c.additional_kwargs)
  if (c.response_metadata !== undefined) out.response_metadata = pick(c.response_metadata)
  return out
}

/** 轨迹块 → LangChain AIMessageChunk（还原为真实实例，下游 concat/解析逻辑照常工作） */
export function deserializeChunk(data: SerializedChunk): AIMessageChunk {
  return new AIMessageChunk({
    content: (data.content ?? '') as never,
    ...(data.tool_call_chunks ? { tool_call_chunks: data.tool_call_chunks as never } : {}),
    ...(data.usage_metadata ? { usage_metadata: data.usage_metadata as never } : {}),
    ...(data.additional_kwargs ? { additional_kwargs: data.additional_kwargs as never } : {}),
    ...(data.response_metadata ? { response_metadata: data.response_metadata as never } : {})
  })
}

function summarizeRequest(messages: BaseMessage[]): TraceStep['request'] {
  let lastUserText: string | undefined
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]
    if (m._getType() === 'human') {
      const text = typeof m.content === 'string' ? m.content : JSON.stringify(m.content)
      lastUserText = text.slice(0, 200)
      break
    }
  }
  return { messageCount: messages.length, lastUserText }
}

// 每个轨迹文件的进程内累计状态：首步写文件头，后续步追加（同进程多轮录制进同一文件）
const traceStates = new Map<string, TraceFile>()

function recordStep(traceFile: string, step: TraceStep): void {
  let state = traceStates.get(traceFile)
  if (!state) {
    state = { version: 1, createdAt: Date.now(), steps: [] }
    traceStates.set(traceFile, state)
  }
  state.steps.push(step)
  mkdirSync(dirname(traceFile), { recursive: true })
  writeFileSync(traceFile, JSON.stringify(state, null, 2), 'utf8')
}

/**
 * 给真实模型包一层录制器：拦截 stream 收集输出块，拦截 bindTools 继续包住绑定后的模型。
 * 用 Proxy 保持与 LangChain 模型对象的其余成员（_llmType 等）原样透传。
 */
export function wrapModelWithTracing(inner: BaseChatModel, traceFile: string): BaseChatModel {
  const proxy = new Proxy(inner as unknown as Record<PropertyKey, unknown>, {
    get(target, prop) {
      const orig = Reflect.get(target, prop, target)
      if (prop === 'stream') {
        return async (messages: BaseMessage[], options?: Record<string, unknown>) => {
          const innerStream = (await (orig as (...args: unknown[]) => Promise<AsyncIterable<unknown>>).call(
            target,
            messages,
            options
          )) as AsyncIterable<unknown>
          const step: TraceStep = { request: summarizeRequest(messages), chunks: [] }
          return {
            async *[Symbol.asyncIterator](): AsyncGenerator<unknown> {
              try {
                for await (const chunk of innerStream) {
                  const serialized = serializeChunk(chunk)
                  if (serialized) step.chunks.push(serialized)
                  yield chunk
                }
              } finally {
                // 中途失败也落盘已收到的块，便于回放复现失败前的行为
                if (step.chunks.length > 0) recordStep(traceFile, step)
              }
            }
          }
        }
      }
      if (prop === 'bindTools') {
        return (tools: unknown, kwargs?: unknown) => {
          const bound = (orig as (...args: unknown[]) => BaseChatModel).call(target, tools, kwargs)
          return wrapModelWithTracing(bound, traceFile)
        }
      }
      return typeof orig === 'function' ? (orig as (...args: unknown[]) => unknown).bind(target) : orig
    }
  })
  return proxy as unknown as BaseChatModel
}

export function loadTrace(traceFile: string): TraceFile {
  if (!existsSync(traceFile)) {
    throw new Error(`回放轨迹文件不存在：${traceFile}`)
  }
  const parsed = JSON.parse(readFileSync(traceFile, 'utf8')) as Partial<TraceFile>
  if (parsed.version !== 1 || !Array.isArray(parsed.steps)) {
    throw new Error(`回放轨迹格式不支持：${traceFile}（需要 version 1 且含 steps 数组）`)
  }
  return { version: 1, createdAt: parsed.createdAt ?? 0, steps: parsed.steps }
}

/**
 * 回放模型：bindTools 返回自身（工具集差异不影响脚本输出），stream 按轨迹顺序吐出录制块。
 * 轨迹耗尽时抛出带位置信息的错误——回放脚本与被测场景不再匹配时立刻暴露。
 */
export function createReplayModel(traceFile: string): BaseChatModel {
  const trace = loadTrace(traceFile)
  let cursor = 0
  const model: Record<string, unknown> = {
    _llmType: () => 'replay',
    bindTools: () => model,
    stream: async function* (): AsyncGenerator<unknown> {
      const step = trace.steps[cursor]
      if (!step) {
        throw new Error(
          `回放轨迹已耗尽（共 ${trace.steps.length} 步）：第 ${cursor + 1} 次模型调用没有对应录制。` +
            '场景的提示词或工具集可能已变化，请重新录制轨迹。'
        )
      }
      cursor += 1
      for (const chunk of step.chunks) yield deserializeChunk(chunk)
    },
    invoke: async (): Promise<never> => {
      throw new Error('回放模型只支持 stream 调用（runAgentLoop 走 stream，其余路径不应到达这里）')
    }
  }
  return model as unknown as BaseChatModel
}
