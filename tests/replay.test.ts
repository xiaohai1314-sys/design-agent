import { describe, expect, it } from 'vitest'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AIMessageChunk } from '@langchain/core/messages'
import type { BaseMessage } from '@langchain/core/messages'
import type { BaseChatModel } from '@langchain/core/language_models/chat_models'
import {
  createReplayModel,
  deserializeChunk,
  loadTrace,
  serializeChunk,
  wrapModelWithTracing,
  type TraceFile
} from '../src/runtime/replay'

/** 任务回放（录制/回放）回归：块序列化往返、回放模型语义、录制包装器落盘。 */

function tempTracePath(): string {
  const dir = mkdtempSync(join(tmpdir(), 'replay-test-'))
  return join(dir, 'trace.json')
}

function textChunk(content: string): AIMessageChunk {
  return new AIMessageChunk({ content })
}

function toolChunk(): AIMessageChunk {
  return new AIMessageChunk({
    content: '',
    tool_call_chunks: [
      { name: 'write_todos', args: '{"todos":[]}', id: 'call_1', index: 0, type: 'tool_call_chunk' }
    ]
  })
}

async function drain(stream: AsyncIterable<unknown>): Promise<unknown[]> {
  const out: unknown[] = []
  for await (const c of stream) out.push(c)
  return out
}

describe('块序列化往返', () => {
  it('文本块 content 原样保留', () => {
    const s = serializeChunk(textChunk('你好，回放'))
    expect(s?.content).toBe('你好，回放')
    const back = deserializeChunk(s!)
    expect(back.content).toBe('你好，回放')
  })

  it('工具调用块保留 tool_call_chunks', () => {
    const s = serializeChunk(toolChunk())
    expect(Array.isArray(s?.tool_call_chunks)).toBe(true)
    const back = deserializeChunk(s!)
    expect(back.tool_call_chunks?.[0]?.name).toBe('write_todos')
    expect(back.tool_call_chunks?.[0]?.id).toBe('call_1')
  })

  it('reasoning 等附加字段与 usage 保留', () => {
    const chunk = new AIMessageChunk({
      content: '',
      additional_kwargs: { reasoning_content: '先想一想' },
      usage_metadata: { input_tokens: 12, output_tokens: 3, total_tokens: 15 }
    })
    const back = deserializeChunk(serializeChunk(chunk)!)
    expect((back.additional_kwargs as { reasoning_content?: string }).reasoning_content).toBe('先想一想')
    expect(back.usage_metadata?.total_tokens).toBe(15)
  })

  it('非 AI 消息块返回 null', () => {
    expect(serializeChunk({ foo: 1 })).toBeNull()
    expect(serializeChunk('plain string')).toBeNull()
  })
})

describe('回放模型', () => {
  function writeTrace(steps: TraceFile['steps']): string {
    const path = tempTracePath()
    const trace: TraceFile = { version: 1, createdAt: Date.now(), steps }
    writeFileSync(path, JSON.stringify(trace), 'utf8')
    return path
  }

  it('按顺序吐出录制的块，bindTools 返回自身', async () => {
    const path = writeTrace([
      { request: { messageCount: 2 }, chunks: [serializeChunk(toolChunk())!] },
      { request: { messageCount: 4 }, chunks: [serializeChunk(textChunk('完成'))!] }
    ])
    const model = createReplayModel(path) as unknown as {
      bindTools: (tools: unknown[]) => { stream: (m: BaseMessage[]) => Promise<AsyncIterable<unknown>> }
    }
    const bound = model.bindTools([])
    const first = (await drain(await bound.stream([]))) as AIMessageChunk[]
    expect(first).toHaveLength(1)
    expect(first[0].tool_call_chunks?.[0]?.name).toBe('write_todos')
    const second = (await drain(await bound.stream([]))) as AIMessageChunk[]
    expect(second[0].content).toBe('完成')
  })

  it('轨迹耗尽时抛出带位置的错误', async () => {
    const path = writeTrace([{ request: { messageCount: 2 }, chunks: [serializeChunk(textChunk('一'))!] }])
    const model = createReplayModel(path) as unknown as {
      stream: (m: BaseMessage[]) => Promise<AsyncIterable<unknown>>
    }
    await drain(await model.stream([]))
    await expect(drain(await model.stream([]))).rejects.toThrow(/轨迹已耗尽/)
  })

  it('轨迹文件不存在 / 版本不符时给出明确错误', () => {
    expect(() => loadTrace(join(tmpdir(), 'no-such-trace-file.json'))).toThrow(/不存在/)
    const path = tempTracePath()
    writeFileSync(path, JSON.stringify({ version: 2, steps: [] }), 'utf8')
    expect(() => loadTrace(path)).toThrow(/格式不支持/)
  })
})

describe('录制包装器', () => {
  it('stream 输出被按步落盘，bindTools 后仍继续录制', async () => {
    const path = tempTracePath()
    const inner = {
      _llmType: () => 'fake',
      bindTools: () => bound,
      stream: async () => ({
        async *[Symbol.asyncIterator]() {
          yield textChunk('第一步')
        }
      })
    }
    const bound = {
      _llmType: () => 'fake-bound',
      stream: async () => ({
        async *[Symbol.asyncIterator]() {
          yield textChunk('第二步')
        }
      })
    }
    const wrapped = wrapModelWithTracing(inner as unknown as BaseChatModel, path)
    const boundWrapped = (wrapped as unknown as { bindTools: (t: unknown[]) => unknown }).bindTools([]) as {
      stream: (m: BaseMessage[]) => Promise<AsyncIterable<unknown>>
    }
    await drain(await (wrapped as unknown as { stream: (m: BaseMessage[]) => Promise<AsyncIterable<unknown>> }).stream([]))
    await drain(await boundWrapped.stream([]))

    const trace = JSON.parse(readFileSync(path, 'utf8')) as TraceFile
    expect(trace.steps).toHaveLength(2)
    expect(trace.steps[0].chunks[0].content).toBe('第一步')
    expect(trace.steps[1].chunks[0].content).toBe('第二步')
  })
})
