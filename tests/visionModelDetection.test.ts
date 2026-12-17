import { describe, expect, it } from 'vitest'
import { isVisionCapableModel, profileSeesImages } from '../src/runtime/tools/imageTools'

describe('isVisionCapableModel', () => {
  it('识别 GPT-6 系列（GPT-6.1 Terra / GPT-6.2 Sol / GPT-6 Luna）', () => {
    expect(isVisionCapableModel('gpt-6.1-terra')).toBe(true)
    expect(isVisionCapableModel('gpt-6.2-sol')).toBe(true)
    expect(isVisionCapableModel('gpt-6-luna')).toBe(true)
  })

  it('继续识别原有视觉模型家族', () => {
    const models = [
      'gpt-4o',
      'gpt-4.1',
      'gpt-5',
      'claude-sonnet-5-5',
      'gemini-2.5-flash',
      'qwen-vl-max',
      'glm-4v-plus',
      'doubao-1.5-vision-pro',
      'kimi-vision-preview'
    ]
    for (const model of models) expect(isVisionCapableModel(model), model).toBe(true)
  })

  it('纯文本模型不误判', () => {
    const models = ['deepseek-chat', 'deepseek-v4.1-flash', 'qwen-max', 'gpt-3.5-turbo', 'glm-4-plus']
    for (const model of models) expect(isVisionCapableModel(model), model).toBe(false)
    expect(isVisionCapableModel('')).toBe(false)
    expect(isVisionCapableModel(undefined)).toBe(false)
  })
})

describe('profileSeesImages', () => {
  it('实测 / 设置结果优先于模型名', () => {
    expect(profileSeesImages({ model: 'deepseek-chat', supportsVision: true })).toBe(true)
    expect(profileSeesImages({ model: 'gpt-6.1-terra', supportsVision: false })).toBe(false)
  })

  it('没有实测结果时按模型名判断', () => {
    expect(profileSeesImages({ model: 'gpt-6.1-terra' })).toBe(true)
    expect(profileSeesImages({ model: 'deepseek-chat' })).toBe(false)
    expect(profileSeesImages(null)).toBe(false)
  })
})
