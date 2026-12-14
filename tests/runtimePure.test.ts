import { describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { resolveToolCallId } from '../src/runtime/tools/callId'
import { tokenizeQuery, scoreText } from '../src/runtime/tools/textSearch'
import { detectExtraRuntimePaths, findPythonExe } from '../src/runtime/runtimePaths'
import { verifyPresetIntegrity } from '../src/runtime/presets'
import { createChatModel } from '../src/runtime/modelFactory'
import type { ModelProviderProfile } from '@shared/protocol'

describe('resolveToolCallId（工具调用 ID 归一）', () => {
  it('configurable.toolCallId 优先', () => {
    expect(resolveToolCallId(undefined, { configurable: { toolCallId: 'call_1' } })).toBe('call_1')
  })
  it('ToolCall 形态的 config.toolCall.id', () => {
    expect(resolveToolCallId(undefined, { toolCall: { id: 'call_2' } })).toBe('call_2')
  })
  it('runManager 兜底', () => {
    expect(resolveToolCallId({ toolCallId: 'call_3' })).toBe('call_3')
    expect(resolveToolCallId({ configurable: { toolCallId: 'call_4' } })).toBe('call_4')
  })
  it('全缺时返回空串', () => {
    expect(resolveToolCallId(undefined, undefined)).toBe('')
    expect(resolveToolCallId({}, {})).toBe('')
  })
})

describe('tokenizeQuery / scoreText（中文友好检索打分）', () => {
  it('中文查询切出 2/3-gram', () => {
    const tokens = tokenizeQuery('无障碍卫生间')
    expect(tokens).toContain('无障碍卫生间')
    expect(tokens).toContain('无障')
    expect(tokens).toContain('障碍')
    expect(tokens).toContain('无障碍')
    expect(tokens).toContain('障碍卫')
  })
  it('英文按词切，全转小写', () => {
    const tokens = tokenizeQuery('SketchUp Modeling')
    expect(tokens).toContain('sketchup')
    expect(tokens).toContain('modeling')
  })
  it('scoreText：原文全匹配 +20，长 token 权重更高', () => {
    const hay = '无障碍卫生间的轮椅回转空间不小于 1.50m'
    const q = '无障碍卫生间'
    const tokens = tokenizeQuery(q)
    const full = scoreText(hay, tokens, q)
    const partial = scoreText(hay, tokens, '')
    expect(full).toBeGreaterThan(partial)
    expect(partial).toBeGreaterThan(0)
    // 不相关文本零分
    expect(scoreText('完全无关的内容', tokens, '')).toBe(0)
  })
})

describe('detectExtraRuntimePaths / findPythonExe', () => {
  const saved: Record<string, string | undefined> = {}
  const setEnv = (k: string, v: string | undefined) => {
    saved[k] = process.env[k]
    if (v === undefined) delete process.env[k]
    else process.env[k] = v
  }
  it('无环境变量时返回空列表', () => {
    setEnv('DESIGN_AGENT_RT_DIR', undefined)
    setEnv('APPDATA', undefined)
    setEnv('DESIGN_AGENT_SKILLS_ROOT', undefined)
    expect(detectExtraRuntimePaths()).toEqual([])
  })
  it('RT_DIR 存在时展开 4 个候选，findPythonExe 找到则返回路径否则回退 python', () => {
    const root = mkdtempSync(join(tmpdir(), 'da-rt-'))
    mkdirSync(join(root, 'python'), { recursive: true })
    writeFileSync(join(root, 'python', 'python.exe'), '', 'utf8')
    setEnv('DESIGN_AGENT_RT_DIR', root)
    setEnv('APPDATA', undefined)
    setEnv('DESIGN_AGENT_SKILLS_ROOT', undefined)
    try {
      const paths = detectExtraRuntimePaths()
      expect(paths).toContain(join(root, 'python'))
      expect(paths).not.toContain(join(root, 'node')) // 不存在被过滤
      expect(findPythonExe(paths)).toBe(join(root, 'python', 'python.exe'))
      // 回退
      expect(findPythonExe([join(root, 'nope')])).toBe('python')
    } finally {
      rmSync(root, { recursive: true, force: true })
      setEnv('DESIGN_AGENT_RT_DIR', saved['DESIGN_AGENT_RT_DIR'])
      setEnv('APPDATA', saved['APPDATA'])
      setEnv('DESIGN_AGENT_SKILLS_ROOT', saved['DESIGN_AGENT_SKILLS_ROOT'])
    }
  })
})

describe('verifyPresetIntegrity（预置包 sha256 校验）', () => {
  it('全部匹配返回 null；缺失/篡改返回描述', () => {
    const root = mkdtempSync(join(tmpdir(), 'da-preset-'))
    try {
      writeFileSync(join(root, 'a.rb'), 'puts 1', 'utf8')
      const good = createHash('sha256').update('puts 1').digest('hex')
      expect(verifyPresetIntegrity(root, { 'a.rb': good })).toBeNull()
      expect(verifyPresetIntegrity(root, { 'missing.rb': good })).toContain('缺少文件')
      expect(verifyPresetIntegrity(root, { 'a.rb': 'deadbeef' + '0'.repeat(56) })).toContain('哈希不匹配')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})

describe('createChatModel（模型工厂）', () => {
  const base: ModelProviderProfile = {
    id: 't1',
    label: '测试渠道',
    protocol: 'openai',
    baseUrl: 'https://api.example.com/v1/',
    apiKey: 'sk-test',
    model: 'test-model',
    subagentModel: 'sub-model',
    supportsThinking: false,
    maxOutputTokens: 2048
  }
  it('缺 API Key 抛错', () => {
    expect(() => createChatModel({ ...base, apiKey: '  ' })).toThrow(/API Key/)
  })
  it('缺模型名抛错', () => {
    expect(() => createChatModel({ ...base, model: '', subagentModel: '' })).toThrow(/模型名称/)
  })
  it('openai 协议返回 ChatOpenAI，子代理用 subagentModel', () => {
    const main = createChatModel(base) as unknown as { lc_kwargs?: { model?: string } }
    const sub = createChatModel(base, { isSubagent: true }) as unknown as { lc_kwargs?: { model?: string } }
    expect(main.constructor.name).toBe('ChatOpenAI')
    expect(sub.constructor.name).toBe('ChatOpenAI')
    expect(main.lc_kwargs?.model).toBe('test-model')
    expect(sub.lc_kwargs?.model).toBe('sub-model')
  })
  it('anthropic 协议返回 ChatAnthropic，baseUrl 去掉 /v1 尾巴', () => {
    const m = createChatModel({
      ...base,
      protocol: 'anthropic',
      baseUrl: 'https://api.anthropic.com/v1/'
    })
    expect(m.constructor.name).toBe('ChatAnthropic')
    const kwargs = (m as unknown as { lc_kwargs?: { anthropicApiUrl?: string; model?: string } }).lc_kwargs
    expect(kwargs?.model).toBe('test-model')
    expect(kwargs?.anthropicApiUrl).toBe('https://api.anthropic.com')
  })
  it('thinking 关闭时显式下发 disabled（兼容中转不会再把 reasoning effort 默认拉高）', () => {
    const m = createChatModel({ ...base, protocol: 'anthropic', baseUrl: 'http://127.0.0.1:8788' })
    const kwargs = (m as unknown as { lc_kwargs?: { thinking?: unknown } }).lc_kwargs
    expect(kwargs?.thinking).toEqual({ type: 'disabled' })
  })
  it('thinking 开启且模型支持时下发 enabled 与预算', () => {
    const m = createChatModel(
      { ...base, protocol: 'anthropic', baseUrl: 'http://127.0.0.1:8788', supportsThinking: true },
      { thinking: true }
    )
    const kwargs = (m as unknown as { lc_kwargs?: { thinking?: { type?: string; budget_tokens?: number } } }).lc_kwargs
    expect(kwargs?.thinking?.type).toBe('enabled')
    expect(kwargs?.thinking?.budget_tokens ?? 0).toBeGreaterThan(0)
  })
})
