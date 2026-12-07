import { describe, expect, it } from 'vitest'
import { effectiveImageChannelBaseUrl, imageChannelSourceChanged } from '../src/shared/effectiveChannelBase'

describe('effectiveChannelBase', () => {
  it('单协议空 baseUrl 预设渠道二次保存不清 Key', () => {
    const videoChannel = {
      baseUrl: '',
      apiKey: 'sk-test',
      video: { enabled: true, preset: 'kling' as const }
    }
    expect(imageChannelSourceChanged(videoChannel, { ...videoChannel })).toBe(false)

    const meshChannel = {
      baseUrl: '',
      apiKey: 'sk-test',
      meshGen: { enabled: true, preset: 'tripo' as const }
    }
    expect(imageChannelSourceChanged(meshChannel, { ...meshChannel })).toBe(false)
  })

  it('协议预设切换会判定源改变，保留非法 URL 不抛异常', () => {
    const current = { baseUrl: '', video: { enabled: true, preset: 'kling' as const } }
    const next = { baseUrl: '', video: { enabled: true, preset: 'sora' as const } }
    expect(imageChannelSourceChanged(next, current)).toBe(true)

    const invalid = { baseUrl: 'not-a-url', video: { enabled: true, preset: 'kling' as const } }
    expect(imageChannelSourceChanged(invalid, { ...invalid })).toBe(true)
    expect(effectiveImageChannelBaseUrl(invalid)).toBe('not-a-url')
  })

  it('测试按 level 解析本次请求源', () => {
    const channel = {
      baseUrl: '',
      video: { enabled: true, preset: 'kling' as const },
      meshGen: { enabled: true, preset: 'tripo' as const }
    }
    expect(effectiveImageChannelBaseUrl(channel, 'video')).toBe('https://api.klingai.com')
    expect(effectiveImageChannelBaseUrl(channel, 'mesh')).toBe('https://api.tripo3d.ai')
    expect(effectiveImageChannelBaseUrl(channel, 'probe')).toBe('https://api.openai.com/v1')
  })

  it('生图协议默认源切换也判定为变化', () => {
    const auto = { baseUrl: '', protocol: 'auto' as const }
    const ark = { baseUrl: '', protocol: 'ark' as const }
    expect(imageChannelSourceChanged(ark, auto)).toBe(true)
    expect(imageChannelSourceChanged(auto, auto)).toBe(false)
    expect(effectiveImageChannelBaseUrl({ baseUrl: '', protocol: 'controlnet' })).toBe('http://127.0.0.1:8188')
  })
})
