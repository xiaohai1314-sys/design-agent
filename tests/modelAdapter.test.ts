import { describe, it, expect } from 'vitest'
import { AIMessage, AIMessageChunk, SystemMessage } from '@langchain/core/messages'
import {
  asAiMessage,
  bindToolsToModel,
  concatAiChunks,
  extractStreamDeltas,
  readAiMessageFacts,
  toolInvokeConfig
} from '../src/runtime/modelAdapter'

describe('modelAdapter extractStreamDeltas', () => {
  it('从 additional_kwargs.reasoning_content 提取推理增量（OpenAI 兼容中转）', () => {
    const chunk = new AIMessageChunk({ additional_kwargs: { reasoning_content: '思考中' }, content: '正文' })
    const { textDelta, reasoningDelta } = extractStreamDeltas(chunk)
    expect(textDelta).toBe('正文')
    expect(reasoningDelta).toBe('思考中')
  })

  it('从 additional_kwargs.reasoning 兜底提取（部分中转的字段名）', () => {
    const chunk = new AIMessageChunk({ additional_kwargs: { reasoning: '推' }, content: '' })
    expect(extractStreamDeltas(chunk).reasoningDelta).toBe('推')
  })

  it('从 content 数组提取 text / thinking / reasoning.summary 三种块', () => {
    const chunk = new AIMessageChunk({
      content: [
        { type: 'text', text: 'A' },
        { type: 'thinking', thinking: 'B' },
        { type: 'reasoning', summary: 'C' },
        { type: 'image_url', url: 'x' },
        null,
        'flat'
      ] as never
    })
    const { textDelta, reasoningDelta } = extractStreamDeltas(chunk)
    expect(textDelta).toContain('A')
    // 非对象项（字符串/空值）与图片块都跳过，与原版实现一致
    expect(textDelta).not.toContain('flat')
    expect(textDelta).not.toContain('image_url')
    expect(reasoningDelta).toContain('B')
    expect(reasoningDelta).toContain('C')
  })

  it('纯文本 content 直接作为 textDelta', () => {
    expect(extractStreamDeltas(new AIMessageChunk('你好')).textDelta).toBe('你好')
  })
})

describe('modelAdapter concatAiChunks', () => {
  it('首块直接返回，后续块拼接文本', () => {
    const a = new AIMessageChunk('你')
    const b = new AIMessageChunk('好')
    expect(concatAiChunks(null, a).content).toBe('你')
    expect(concatAiChunks(a, b).content).toBe('你好')
  })

  it('无 concat 方法的消息保持已聚合内容不丢', () => {
    const base = new AIMessage('x')
    const next = new AIMessage('y')
    expect(concatAiChunks(base, next).content).toBe('x')
  })
})

describe('modelAdapter readAiMessageFacts', () => {
  it('读出 usage_metadata 并换算 total 默认值', () => {
    const msg = new AIMessage({ content: '' })
    ;(
      msg as unknown as {
        usage_metadata?: { input_tokens?: number; output_tokens?: number; total_tokens?: number }
      }
    ).usage_metadata = { input_tokens: 100, output_tokens: 20 }
    const { usage } = readAiMessageFacts(msg)
    expect(usage).toEqual({
      inputTokens: 100,
      outputTokens: 20,
      cacheReadTokens: 0,
      cacheCreationTokens: 0,
      totalTokens: 120
    })
  })

  it('无 usage_metadata 时 usage 为 null，toolCalls 透传', () => {
    const msg = new AIMessage({
      content: '',
      tool_calls: [{ id: 'c1', name: 'read_file', args: { path: 'a.txt' }, type: 'tool_call' }]
    })
    const facts = readAiMessageFacts(msg)
    expect(facts.usage).toBeNull()
    expect(facts.toolCalls).toEqual([{ id: 'c1', name: 'read_file', args: { path: 'a.txt' } }])
    expect(facts.invalidToolCalls).toEqual([])
  })
})

describe('modelAdapter 杂项', () => {
  it('asAiMessage 只接受 AIMessage/AIMessageChunk', () => {
    expect(asAiMessage(new AIMessageChunk('a'))).not.toBeNull()
    expect(asAiMessage(new AIMessage('a'))).not.toBeNull()
    expect(asAiMessage(new SystemMessage('a'))).toBeNull()
    expect(asAiMessage(null)).toBeNull()
    expect(asAiMessage('text')).toBeNull()
  })

  it('toolInvokeConfig 携带 configurable.toolCallId', () => {
    expect(toolInvokeConfig('call_1')).toEqual({ signal: undefined, configurable: { toolCallId: 'call_1' } })
  })

  it('bindToolsToModel：模型无 bindTools 时原样返回', () => {
    const bare = { stream: async function* () {} } as never
    expect(bindToolsToModel(bare, [])).toBe(bare)
  })
})
