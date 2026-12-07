import { describe, expect, it as test } from 'vitest'
import { normalizeOpenAiBaseUrl } from '../src/runtime/tools/imageChannelExec'

describe('normalizeOpenAiBaseUrl（生图渠道 baseUrl 归一）', () => {
  test('裸域名补 /v1', () => {
    expect(normalizeOpenAiBaseUrl('https://api.example.com')).toBe('https://api.example.com/v1')
  })

  test('已带 /v1 不重复追加', () => {
    expect(normalizeOpenAiBaseUrl('https://api.example.com/v1/')).toBe('https://api.example.com/v1')
  })

  test('Gemini 兼容层 /v1beta/openai 不被拼成 /v1', () => {
    expect(
      normalizeOpenAiBaseUrl('https://generativelanguage.googleapis.com/v1beta/openai')
    ).toBe('https://generativelanguage.googleapis.com/v1beta/openai')
  })

  test('带更长的版本路径保持不变', () => {
    expect(normalizeOpenAiBaseUrl('https://host.example.com/api/v1')).toBe(
      'https://host.example.com/api/v1'
    )
  })

  test('去掉末尾的 /images/generations 与 /images/edits', () => {
    expect(normalizeOpenAiBaseUrl('https://api.example.com/v1/images/generations')).toBe(
      'https://api.example.com/v1'
    )
    expect(normalizeOpenAiBaseUrl('https://api.example.com/images/edits')).toBe(
      'https://api.example.com/v1'
    )
  })

  test('空值回退官方地址', () => {
    expect(normalizeOpenAiBaseUrl('   ')).toBe('https://api.openai.com/v1')
  })
})
