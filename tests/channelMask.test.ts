import { describe, expect, it } from 'vitest'
import { channelHonorsMask } from '../src/runtime/tools/imageChannelExec'
import type { ImageGenChannel } from '@shared/protocol'

const ch = (partial: Partial<ImageGenChannel>): ImageGenChannel => ({
  id: 'c1',
  name: '渠道',
  enabled: true,
  baseUrl: 'https://api.example.com/v1',
  apiKey: 'k',
  model: 'gpt-image-1',
  protocol: 'auto',
  ...partial
})

describe('channelHonorsMask · 局部重绘 mask 能力判定', () => {
  it('controlnet / ark / chat-first 忽略 mask', () => {
    expect(channelHonorsMask(ch({ protocol: 'controlnet' }))).toBe(false)
    expect(channelHonorsMask(ch({ protocol: 'ark' }))).toBe(false)
    expect(channelHonorsMask(ch({ protocol: 'chat-first' }))).toBe(false)
  })

  it('images-first 认 mask', () => {
    expect(channelHonorsMask(ch({ protocol: 'images-first' }))).toBe(true)
  })

  it('auto：按 edit 实际模型名判断是否走对话出图', () => {
    expect(channelHonorsMask(ch({ protocol: 'auto', model: 'gpt-image-1' }))).toBe(true)
    expect(channelHonorsMask(ch({ protocol: 'auto', model: 'gemini-2.0-flash-exp' }))).toBe(false)
    // 有独立 editModel 时按 editModel 判断
    expect(
      channelHonorsMask(ch({ protocol: 'auto', model: 'gpt-image-1', editModel: 'nano-banana' }))
    ).toBe(false)
  })
})
