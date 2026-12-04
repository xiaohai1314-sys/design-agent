import { describe, expect, it } from 'vitest'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  distillProjectMemory,
  extractMessagePlainText,
  parseSuggestionsList
} from '../src/runtime/distiller'
import { HumanMessage, AIMessage } from '@langchain/core/messages'
import type { ModelProviderProfile } from '@shared/protocol'

describe('parseSuggestionsList（下一步建议解析）', () => {
  it('JSON 数组形态：过滤空/超长，截到 3 条', () => {
    const out = parseSuggestionsList(
      '["把客厅改成日式风格再出一版", "输出面积核算表", "x".repeat(0) || "生成PPT", "", "这条超过三十个字但是建模任务可以放宽所以先保留看看会怎样嗯", "ok"]'.replace(
        '"x".repeat(0) || ',
        ''
      )
    )
    expect(out.length).toBeLessThanOrEqual(3)
    expect(out.every((s) => s.trim().length > 1 && s.length <= 80)).toBe(true)
  })
  it('markdown 代码块包裹的 JSON', () => {
    expect(parseSuggestionsList('```json\n["建议一", "建议二"]\n```')).toEqual(['建议一', '建议二'])
  })
  it('非 JSON 回退按行切分，剥序号与符号', () => {
    const out = parseSuggestionsList('1. 把主卧衣柜加大\n2. 出一张夜景效果图\n- 不算建议的太短')
    expect(out[0]).toContain('把主卧衣柜加大')
    expect(out.length).toBe(3)
  })
})

describe('extractMessagePlainText', () => {
  it('字符串 content 原样', () => {
    expect(extractMessagePlainText(new HumanMessage('你好'))).toBe('你好')
  })
  it('数组 content 拼接 text 块', () => {
    const msg = new AIMessage({
      content: [
        { type: 'text', text: '第一段' },
        { type: 'tool_use', id: 't1' },
        { type: 'text', text: '第二段' }
      ] as never
    })
    expect(extractMessagePlainText(msg).split(/\s+/).filter(Boolean)).toEqual(['第一段', '第二段'])
  })
})

describe('distillProjectMemory（蒸馏主流程，无模型环境走降级）', () => {
  const profile: ModelProviderProfile = {
    id: 'd1',
    label: '蒸馏测试',
    protocol: 'openai',
    baseUrl: 'http://127.0.0.1:1/v1', // 必然连接失败
    apiKey: 'sk-x',
    model: 'm',
    subagentModel: '',
    supportsThinking: false,
    maxOutputTokens: 256
  }

  it('transcript 不存在返回 false', async () => {
    const root = mkdtempSync(join(tmpdir(), 'da-dist-'))
    try {
      const r = await distillProjectMemory({
        workspacesBase: root,
        projectId: 'p1',
        conversationId: 'c1',
        transcriptPath: join(root, 'nope.json'),
        modelProfile: profile
      })
      expect(r).toBe(false)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('transcript 不足 2 轮返回 false', async () => {
    const root = mkdtempSync(join(tmpdir(), 'da-dist-'))
    try {
      const tp = join(root, 'transcript.json')
      writeFileSync(tp, JSON.stringify([{ id: 'u1', role: 'user', text: 'hi', createdAt: 1 }]), 'utf8')
      const r = await distillProjectMemory({
        workspacesBase: root,
        projectId: 'p1',
        conversationId: 'c1',
        transcriptPath: tp,
        modelProfile: profile
      })
      expect(r).toBe(false)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('模型失败（连接拒绝）返回 false，不抛错不写文件', async () => {
    const root = mkdtempSync(join(tmpdir(), 'da-dist-'))
    try {
      const tp = join(root, 'transcript.json')
      writeFileSync(
        tp,
        JSON.stringify([
          { id: 'u1', role: 'user', text: '客厅要新中式', createdAt: 1 },
          { id: 'a1', role: 'assistant', content: '好的', createdAt: 2 }
        ]),
        'utf8'
      )
      const r = await distillProjectMemory({
        workspacesBase: root,
        projectId: 'p1',
        conversationId: 'c1',
        transcriptPath: tp,
        modelProfile: profile
      })
      expect(r).toBe(false)
      expect(existsSync(join(root, 'p1', 'distill_registry.json'))).toBe(false)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
