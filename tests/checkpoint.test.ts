import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { HumanMessage, AIMessage, SystemMessage, ToolMessage } from '@langchain/core/messages'
import {
  buildSystemMessage,
  degradeToolImageBlocks,
  estimateMessagesTokens,
  loadRuntimeCheckpoint,
  LARGE_TOOL_OUTPUT_CHARS,
  offloadLargeToolOutput,
  saveRuntimeCheckpoint,
  sanitizeHistoryForResume,
  splitToolImageBlocks
} from '../src/runtime/checkpoint'
import { SYSTEM_PROMPT_CACHE_BREAK } from '../src/runtime/prompts'

let sandbox = ''
let transcriptPath = ''

beforeEach(() => {
  sandbox = mkdtempSync(join(tmpdir(), 'checkpoint-test-'))
  mkdirSync(join(sandbox, 'conversations', 't1'), { recursive: true })
  transcriptPath = join(sandbox, 'conversations', 't1', 'transcript.json')
})

afterEach(() => {
  rmSync(sandbox, { recursive: true, force: true })
})

describe('saveRuntimeCheckpoint / loadRuntimeCheckpoint 往返', () => {
  it('四类消息完整往返：human/system/ai(含 tool_calls)/tool(含 error 状态)', () => {
    const history = [
      new SystemMessage('你是空间设计助手'),
      new HumanMessage('帮我把客厅建成白模'),
      new AIMessage({
        content: '',
        tool_calls: [{ id: 'call_1', name: 'execute', args: { command: 'python plan.py' }, type: 'tool_call' }]
      }),
      new ToolMessage({ tool_call_id: 'call_1', name: 'execute', content: '建模完成', status: 'error' }),
      new AIMessage('已完成主体建模')
    ]
    saveRuntimeCheckpoint(transcriptPath, 't1', 3, history, {
      kind: 'interrupt',
      toolCallId: 'call_2',
      toolName: 'ask_user',
      args: { question: '层高多少' },
      requestId: 'r1',
      turnNum: 3
    })

    const cpPath = join(sandbox, 'conversations', 't1', 'runtime-history.json')
    expect(existsSync(cpPath)).toBe(true)
    const restored = loadRuntimeCheckpoint(transcriptPath)
    expect(restored.turnCount).toBe(3)
    expect(restored.pendingSuspension?.toolName).toBe('ask_user')
    expect(restored.history).toHaveLength(5)
    expect(restored.history[0]._getType()).toBe('system')
    expect(restored.history[1].content).toBe('帮我把客厅建成白模')
    const aiWithCalls = restored.history[2] as AIMessage
    expect(aiWithCalls.tool_calls?.[0]?.id).toBe('call_1')
    const toolMsg = restored.history[3] as ToolMessage
    expect(toolMsg.tool_call_id).toBe('call_1')
    expect(toolMsg.status).toBe('error')
    expect(restored.history[4].content).toBe('已完成主体建模')
  })

  it('图片块序列化为占位文字，断点文件不膨胀', () => {
    const imgBlock = { type: 'image_url', image_url: { url: 'data:image/png;base64,' + 'A'.repeat(10000) } }
    const history = [
      new HumanMessage({ content: ['看看这张图', imgBlock] as never }),
      new AIMessage('好的')
    ]
    saveRuntimeCheckpoint(transcriptPath, 't1', 1, history)
    const raw = readFileSync(join(sandbox, 'conversations', 't1', 'runtime-history.json'), 'utf8')
    expect(raw.length).toBeLessThan(3000)
    expect(raw).not.toContain('A'.repeat(100))
    expect(raw).toContain('[图片内容未保存到断点')
  })

  it('checkpoint 损坏时回退 transcript 重建', () => {
    // 写一个坏的 runtime-history.json
    writeFileSync(join(sandbox, 'conversations', 't1', 'runtime-history.json'), '{broken', 'utf8')
    const turns = [
      { id: 'u1', role: 'user', requestId: 'r1', reasoning: '', content: '', toolCalls: [], todos: [], deliverables: [], status: 'completed', createdAt: 1, text: '第一轮需求' },
      { id: 'a1', role: 'assistant', requestId: 'r1', reasoning: '', content: '第一轮回答', toolCalls: [], todos: [], deliverables: [{ title: '效果图' }], status: 'completed', createdAt: 2, text: '' }
    ]
    writeFileSync(transcriptPath, JSON.stringify(turns), 'utf8')
    const restored = loadRuntimeCheckpoint(transcriptPath)
    expect(restored.turnCount).toBe(1)
    expect(restored.history).toHaveLength(2)
    expect(restored.history[1].content).toContain('第一轮回答')
    expect(restored.history[1].content).toContain('[本轮交付成品：效果图]')
  })

  it('transcriptPath 缺失时返回空历史', () => {
    expect(loadRuntimeCheckpoint(undefined)).toEqual({ history: [], turnCount: 0 })
  })
})

describe('sanitizeHistoryForResume 孤儿 tool_calls 补偿', () => {
  it('AI 的 tool_calls 没有对应 tool 结果时，补一条 error 工具消息', () => {
    const history = [
      new HumanMessage('开始'),
      new AIMessage({
        content: '',
        tool_calls: [
          { id: 'orphan_1', name: 'write_file', args: {}, type: 'tool_call' },
          { id: 'answered_1', name: 'ls', args: {}, type: 'tool_call' }
        ]
      }),
      new ToolMessage({ tool_call_id: 'answered_1', name: 'ls', content: '文件列表' })
    ]
    const out = sanitizeHistoryForResume(history)
    // 补了 1 条孤儿结果（插在 AI 消息之后、真实工具结果之前），总数 4
    expect(out).toHaveLength(4)
    const patched = out[2] as ToolMessage
    expect(patched.tool_call_id).toBe('orphan_1')
    expect(patched.status).toBe('error')
    expect(patched.content).toContain('上次会话中断')
    // 原有的正常工具结果保留在末位
    expect((out[3] as ToolMessage).tool_call_id).toBe('answered_1')
  })

  it('全部有响应时不补任何消息', () => {
    const history = [
      new AIMessage({ content: '', tool_calls: [{ id: 'c1', name: 'ls', args: {}, type: 'tool_call' }] }),
      new ToolMessage({ tool_call_id: 'c1', name: 'ls', content: 'ok' })
    ]
    const out = sanitizeHistoryForResume(history)
    expect(out).toHaveLength(2)
  })
})

describe('offloadLargeToolOutput 大结果外置', () => {
  it('短结果原样返回', () => {
    const out = offloadLargeToolOutput({ rootDir: sandbox, toolCallId: 'c1', toolName: 'grep', output: 'short' })
    expect(out).toBe('short')
  })

  it('超长字符串外置落盘，返回头尾预览 + 文件路径', () => {
    const big = 'x'.repeat(LARGE_TOOL_OUTPUT_CHARS + 100)
    const out = offloadLargeToolOutput({ rootDir: sandbox, toolCallId: 'c2', toolName: 'grep', output: big }) as string
    expect(out).toContain('已自动外置保存至')
    expect(out).toContain('--- 头部预览')
    expect(out).toContain('--- 尾部预览')
    // 外置文件确实落在约定目录
    const dir = join(sandbox, '.design-agent', 'tool-results')
    const files = require('node:fs').readdirSync(dir) as string[]
    expect(files.some((f) => f.startsWith('grep_c2') && f.endsWith('.txt'))).toBe(true)
  })

  it('read_file 的结果如果已带外置路径标记则跳过二次外置', () => {
    const already = 'a'.repeat(LARGE_TOOL_OUTPUT_CHARS + 10) + ' .design-agent/tool-results/prev.txt'
    const out = offloadLargeToolOutput({ rootDir: sandbox, toolCallId: 'c3', toolName: 'read_file', output: already })
    expect(out).toBe(already)
  })

  it('非字符串输出原样返回', () => {
    const obj = { ok: true }
    expect(offloadLargeToolOutput({ rootDir: sandbox, toolCallId: 'c4', toolName: 'ls', output: obj })).toBe(obj)
  })
})

describe('degradeToolImageBlocks / splitToolImageBlocks', () => {
  const img = { type: 'image_url', image_url: { url: 'data:...' } }
  const text = { type: 'text', text: '图解析完成' }

  it('keepImages=true 保留图片块；false 时替换为占位文本', () => {
    const content = [text, img]
    expect(degradeToolImageBlocks(content, true)).toBe(content)
    const degraded = degradeToolImageBlocks(content, false) as Array<{ type: string; text: string }>
    expect(degraded[1].type).toBe('text')
    expect(degraded[1].text).toContain('不支持在工具结果中返回图片')
  })

  it('非数组内容原样返回', () => {
    expect(degradeToolImageBlocks('plain', false)).toBe('plain')
  })

  it('splitToolImageBlocks 摘出图片并留占位；无图片时原样', () => {
    const split = splitToolImageBlocks([text, img])
    expect(split.images).toHaveLength(1)
    expect((split.content as Array<{ type: string; text: string }>)[1].text).toContain('图片见紧随其后')
    const noImg = splitToolImageBlocks([text])
    expect(noImg.images).toHaveLength(0)
    expect(noImg.content).toEqual([text])
  })
})

describe('buildSystemMessage 缓存断点切分', () => {
  const staticPart = '固定规则部分'
  const dynamicPart = '每轮变化的项目资料'

  it('enableAnthropicCache=true：固定部分带 cache_control，动态部分为独立块', () => {
    const msg = buildSystemMessage(`${staticPart}${SYSTEM_PROMPT_CACHE_BREAK}${dynamicPart}`, true)
    const blocks = msg.content as unknown as Array<Record<string, unknown>>
    expect(blocks).toHaveLength(2)
    expect(blocks[0].cache_control).toEqual({ type: 'ephemeral' })
    expect(blocks[0].text).toBe(staticPart)
    expect(blocks[1].text).toBe(dynamicPart)
    expect(JSON.stringify(blocks)).not.toContain(SYSTEM_PROMPT_CACHE_BREAK)
  })

  it('enableAnthropicCache=false：合并为纯文本，去掉断点标记', () => {
    const msg = buildSystemMessage(`${staticPart}${SYSTEM_PROMPT_CACHE_BREAK}${dynamicPart}`, false)
    expect(msg.content).toBe(`${staticPart}\n\n${dynamicPart}`)
    expect(msg.content).not.toContain(SYSTEM_PROMPT_CACHE_BREAK)
  })

  it('无断点标记时整个 prompt 成为静态部分', () => {
    const msg = buildSystemMessage('single-block-prompt', true)
    expect((msg.content as unknown as Array<Record<string, unknown>>)).toHaveLength(1)
    expect((msg.content as unknown as Array<Record<string, unknown>>)[0].text).toBe('single-block-prompt')
  })
})

describe('estimateMessagesTokens 估算', () => {
  it('文本消息按字符/2.2 估算；图片块按 4000 字符权重计入', () => {
    const textOnly = [new HumanMessage('a'.repeat(220))]
    const base = estimateMessagesTokens('', textOnly)
    expect(base).toBeGreaterThanOrEqual(100) // 220+40=260 / 2.2 ≈ 118
    expect(base).toBeLessThan(140)

    const withImage = [new HumanMessage({ content: [{ type: 'image_url', image_url: { url: 'x' } }] as never })]
    const imgEst = estimateMessagesTokens('', withImage)
    expect(imgEst).toBeGreaterThan(1700) // 4000+40 / 2.2 ≈ 1836

    // tool_calls 的 JSON 长度也计入
    const withCalls = [
      new AIMessage({ content: '', tool_calls: [{ id: 'c1', name: 'x', args: { big: 'y'.repeat(220) }, type: 'tool_call' }] })
    ]
    expect(estimateMessagesTokens('', withCalls)).toBeGreaterThan(100)
  })

  it('systemPrompt 长度计入总数', () => {
    expect(estimateMessagesTokens('a'.repeat(220), [])).toBe(100)
  })
})
