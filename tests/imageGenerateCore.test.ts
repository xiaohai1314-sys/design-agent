import { describe, expect, it } from 'vitest'
import type { ImageGenConfig, ModelProviderProfile } from '../src/shared/protocol'
import {
  resolveCandidateImageChannels,
  sanitizeImageName
} from '../src/runtime/tools/imageGenerateCore'
import { profileGeneratesImages } from '../src/runtime/tools/imageCapability'

/**
 * 生图公共函数（画布直连出图与 generate_image 工具同源）：
 * 候选渠道解析的过滤/回落规则，以及落盘文件名的清洗口径。
 */

const baseConfig = (patch: Partial<ImageGenConfig> = {}): ImageGenConfig => ({
  enabled: true,
  baseUrl: 'https://api.example.com/v1',
  apiKey: 'sk-test',
  model: 'seedream-3.0',
  defaultSize: '1024x1024',
  ...patch
})

const profile = (patch: Partial<ModelProviderProfile> = {}): ModelProviderProfile => ({
  id: 'p1',
  label: '主对话模型',
  protocol: 'openai',
  baseUrl: 'https://chat.example.com/v1',
  apiKey: 'sk-chat',
  model: 'seedream-3.0',
  ...patch
})

describe('resolveCandidateImageChannels', () => {
  it('总开关关闭且主对话模型能出图时，回落到主对话模型渠道', () => {
    const channels = resolveCandidateImageChannels({
      imageGenConfig: baseConfig({ enabled: false }),
      modelProfile: profile()
    })
    expect(channels).toHaveLength(1)
    expect(channels[0].id).toBe('chat-profile')
  })

  it('总开关关闭且主对话模型不能出图时，返回空列表', () => {
    const channels = resolveCandidateImageChannels({
      imageGenConfig: baseConfig({ enabled: false }),
      modelProfile: profile({ supportsImageGen: false })
    })
    expect(channels).toEqual([])
  })

  it('主渠道字段不全也保留（旧版单槽行为），非主渠道缺 model 被剔除', () => {
    const channels = resolveCandidateImageChannels({
      imageGenConfig: baseConfig({
        channels: [
          { id: 'primary', name: '主渠道', enabled: true, baseUrl: '', apiKey: 'sk-a', model: '', protocol: 'auto' },
          { id: 'second', name: '备用', enabled: true, baseUrl: 'https://b.example.com', apiKey: 'sk-b', model: '', protocol: 'auto' }
        ]
      })
    })
    expect(channels.map((c) => c.id)).toEqual(['primary'])
  })

  it('本地 ComfyUI 渠道允许空 baseUrl 与空 model，只要有自定义 workflow', () => {
    const channels = resolveCandidateImageChannels({
      imageGenConfig: baseConfig({
        channels: [
          { id: 'primary', name: '主渠道', enabled: true, baseUrl: 'https://a.example.com', apiKey: 'sk-a', model: 'seedream-3.0', protocol: 'auto' },
          { id: 'local', name: '本地 ComfyUI', enabled: true, baseUrl: '', apiKey: '', model: '', protocol: 'controlnet', comfyWorkflow: '{"nodes":{}}' }
        ]
      })
    })
    expect(channels.map((c) => c.id)).toEqual(['primary', 'local'])
  })

  it('本地 ComfyUI 渠道既无 workflow 也无 model 时被剔除', () => {
    const channels = resolveCandidateImageChannels({
      imageGenConfig: baseConfig({
        channels: [
          { id: 'primary', name: '主渠道', enabled: true, baseUrl: 'https://a.example.com', apiKey: 'sk-a', model: 'seedream-3.0', protocol: 'auto' },
          { id: 'local', name: '本地 ComfyUI', enabled: true, baseUrl: '', apiKey: '', model: '', protocol: 'controlnet' }
        ]
      })
    })
    expect(channels.map((c) => c.id)).toEqual(['primary'])
  })
})

describe('profileGeneratesImages', () => {
  it('显式 supportsImageGen 优先于模型名猜测', () => {
    expect(profileGeneratesImages({ model: 'seedream-3.0', supportsImageGen: false })).toBe(false)
    expect(profileGeneratesImages({ model: 'deepseek-chat', supportsImageGen: true })).toBe(true)
  })

  it('未显式设置时按模型名猜测', () => {
    expect(profileGeneratesImages({ model: 'doubao-seedream-4-0' })).toBe(true)
    expect(profileGeneratesImages({ model: 'deepseek-chat' })).toBe(false)
    expect(profileGeneratesImages(null)).toBe(false)
  })
})

describe('sanitizeImageName', () => {
  it('去掉 Windows 非法字符并剥离 .png 后缀', () => {
    expect(sanitizeImageName('客厅/效果图:1.png')).toBe('客厅_效果图_1')
  })

  it('缺省时给出带时间戳的 render_ 前缀', () => {
    expect(sanitizeImageName(undefined)).toMatch(/^render_\d+$/)
  })
})
