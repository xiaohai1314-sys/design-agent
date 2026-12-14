import { describe, expect, it } from 'vitest'
import {
  channelDepthEnabled,
  channelRefCapacity,
  channelVideoEnabled,
  isProtocolOnlyChannel,
  modelingChannelsOf,
  normalizeImageGenConfig,
  resolveImageGenChannels,
  resolveVideoChannels,
  sortChannelsForRole
} from '@shared/imageChannels'
import { channelMaxRefImages } from '../src/runtime/tools/imageChannelExec'
import {
  buildComfyWorkflow,
  inferControlType,
  normalizeComfyBaseUrl,
  parseComfySize
} from '../src/runtime/tools/comfyImageChannel'
import { normalizeArkBaseUrl, normalizeArkSize } from '../src/runtime/tools/arkImageChannel'
import type { ImageGenChannel } from '@shared/protocol'

function channel(partial: Partial<ImageGenChannel>): ImageGenChannel {
  return {
    id: 'c1',
    name: '渠道',
    enabled: true,
    baseUrl: '',
    apiKey: 'k',
    model: 'm',
    protocol: 'auto',
    ...partial
  }
}

describe('ark 渠道', () => {
  it('base url 补默认值并去掉 /images/generations', () => {
    expect(normalizeArkBaseUrl('')).toBe('https://ark.cn-beijing.volces.com/api/v3')
    expect(normalizeArkBaseUrl('https://ark.cn-beijing.volces.com/api/v3/')).toBe(
      'https://ark.cn-beijing.volces.com/api/v3'
    )
    expect(
      normalizeArkBaseUrl('https://ark.cn-beijing.volces.com/api/v3/images/generations')
    ).toBe('https://ark.cn-beijing.volces.com/api/v3')
  })

  it('尺寸在档位与显式 WxH 之间正确归一', () => {
    expect(normalizeArkSize(undefined)).toBe('2K')
    expect(normalizeArkSize('2k')).toBe('2K')
    expect(normalizeArkSize('auto')).toBe('auto')
    expect(normalizeArkSize('1024x1024')).toBe('1024x1024')
    expect(normalizeArkSize('weird')).toBe('2K')
  })
})

describe('ComfyUI 渠道', () => {
  it('canny 类型插入 Canny 预处理节点，depth 不插', () => {
    const base = {
      checkpoint: 'sdxl.safetensors',
      controlnetModel: 'cn.safetensors',
      controlImage: 'x.png',
      prompt: 'p',
      width: 512,
      height: 512,
      seed: 1
    }
    const canny = buildComfyWorkflow({ ...base, controlType: 'canny' }) as Record<string, { class_type: string; inputs: Record<string, unknown> }>
    expect(canny['12'].class_type).toBe('Canny')
    expect(canny['12'].inputs.image).toEqual(['4', 0])
    expect(canny['6'].inputs.image).toEqual(['12', 0])
    const depth = buildComfyWorkflow({ ...base, controlType: 'depth' }) as Record<string, { class_type: string; inputs: Record<string, unknown> }>
    expect(depth['12']).toBeUndefined()
    expect(depth['6'].inputs.image).toEqual(['4', 0])
  })

  it('workflow 把控制图接到 ControlNet 节点', () => {
    const wf = buildComfyWorkflow({
      checkpoint: 'sdxl.safetensors',
      controlnetModel: 'control_depth.safetensors',
      controlImage: 'uploaded_depth.png',
      prompt: 'warm oak interior',
      width: 1024,
      height: 768,
      seed: 42
    }) as Record<string, { class_type: string; inputs: Record<string, unknown> }>

    expect(wf['1'].inputs.ckpt_name).toBe('sdxl.safetensors')
    expect(wf['4'].inputs.image).toBe('uploaded_depth.png')
    expect(wf['5'].inputs.control_net_name).toBe('control_depth.safetensors')
    expect(wf['6'].class_type).toBe('ControlNetApplyAdvanced')
    expect(wf['6'].inputs.image).toEqual(['4', 0])
    expect(wf['8'].inputs.seed).toBe(42)
    expect(wf['8'].inputs.positive).toEqual(['6', 0])
    expect(wf['8'].inputs.negative).toEqual(['6', 1])
    expect(wf['7'].inputs.width).toBe(1024)
    expect(wf['10'].class_type).toBe('SaveImage')
  })

  it('按文件名识别控制类型', () => {
    expect(inferControlType('C:/x/living_depth.png')).toBe('depth')
    expect(inferControlType('C:/x/living_lineart.png')).toBe('lineart')
    expect(inferControlType('C:/x/living_line.png')).toBe('canny')
  })

  it('默认地址与尺寸解析', () => {
    expect(normalizeComfyBaseUrl('')).toBe('http://127.0.0.1:8188')
    expect(normalizeComfyBaseUrl('http://127.0.0.1:8188/')).toBe('http://127.0.0.1:8188')
    expect(parseComfySize('1536x1024')).toEqual({ width: 1536, height: 1024 })
    expect(parseComfySize('2K')).toEqual({ width: 1024, height: 1024 })
  })
})

describe('渠道能力', () => {
  it('多参考图上限按协议区分', () => {
    expect(channelMaxRefImages(channel({ protocol: 'ark' }))).toBe(10)
    expect(channelMaxRefImages(channel({ protocol: 'controlnet' }))).toBe(1)
    expect(channelMaxRefImages(channel({ protocol: 'auto' }))).toBe(1)
    expect(channelMaxRefImages(channel({ protocol: 'auto', maxRefImages: 4 }))).toBe(4)
  })

  it('配置规范化保留 ComfyUI 自定义 workflow（主渠道与备用渠道都不被剥离）', () => {
    const wf = JSON.stringify({ '1': { class_type: 'CLIPTextEncode', inputs: { text: '{{prompt}}' } } })
    const cfg = normalizeImageGenConfig({
      enabled: true,
      baseUrl: '',
      apiKey: '',
      model: '',
      channels: [
        {
          id: 'comfy',
          name: '本地 ComfyUI',
          enabled: true,
          baseUrl: '',
          apiKey: '',
          model: '',
          protocol: 'controlnet',
          comfyWorkflow: wf
        }
      ]
    })
    expect(cfg.channels?.[0]?.comfyWorkflow).toBe(wf)
  })

  it('配置规范化保留新协议、新角色与多图上限', () => {    const cfg = normalizeImageGenConfig({
      enabled: true,
      baseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
      apiKey: 'k',
      model: 'doubao-seedream-5-5-261028',
      channels: [
        {
          id: 'ark',
          name: '方舟',
          enabled: true,
          baseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
          apiKey: 'k',
          model: 'doubao-seedream-5-5-261028',
          protocol: 'ark',
          roles: ['structure'],
          maxRefImages: 3
        }
      ]
    })
    const primary = cfg.channels?.[0]
    expect(primary?.protocol).toBe('ark')
    expect(primary?.roles).toEqual(['structure'])
    expect(primary?.maxRefImages).toBe(3)
  })

  it('结构锁定任务优先路由到声明了 structure 的渠道', () => {
    const a = channel({ id: 'a', name: 'A', roles: ['generate'] })
    const b = channel({ id: 'b', name: 'B', roles: ['structure'] })
    const ordered = sortChannelsForRole([a, b], 'structure')
    expect(ordered.map((c) => c.id)).toEqual(['b', 'a'])
  })
})

describe('resolveImageGenChannels', () => {
  it('纯视频/3D 空 baseUrl 渠道不进入生图降级链（即使 model 有预填值）', () => {
    const cfg = {
      enabled: true,
      baseUrl: 'https://api.openai.com/v1',
      apiKey: 'sk-main',
      model: 'gpt-image-1',
      channels: [
        channel({ id: 'primary', baseUrl: 'https://api.openai.com/v1', model: 'gpt-image-1' }),
        channel({
          id: 'video-only',
          baseUrl: '',
          model: 'Kwai-Kolors/Kolors',
          apiKey: 'sk-kling',
          video: { enabled: true, preset: 'kling' }
        }),
        channel({
          id: 'mesh-only',
          baseUrl: '',
          model: 'Kwai-Kolors/Kolors',
          apiKey: 'sk-tripo',
          meshGen: { enabled: true, preset: 'tripo' }
        })
      ]
    } as never
    expect(isProtocolOnlyChannel(channel({ baseUrl: '', model: 'Kwai-Kolors/Kolors', video: { enabled: true, preset: 'kling' } }))).toBe(true)
    expect(resolveImageGenChannels(cfg).map((c) => c.id)).toEqual(['primary'])
  })
})

describe('渠道参考图能力（界面与运行时同源）', () => {
  it('显式 maxRefImages 优先，0 / 未设按协议默认', () => {
    expect(channelRefCapacity(channel({ maxRefImages: 6 }))).toBe(6)
    expect(channelRefCapacity(channel({ maxRefImages: 0, protocol: 'ark' }))).toBe(10)
    expect(channelRefCapacity(channel({ protocol: 'controlnet' }))).toBe(1)
  })

  it('与运行时 channelMaxRefImages 口径一致', () => {
    for (const c of [
      channel({ protocol: 'ark' }),
      channel({ protocol: 'controlnet' }),
      channel({ protocol: 'auto' }),
      channel({ protocol: 'auto', maxRefImages: 4 })
    ]) {
      expect(channelRefCapacity(c)).toBe(channelMaxRefImages(c))
    }
  })
})

describe('modelingChannelsOf（深度/3D 与生图总开关解耦）', () => {
  const withDepth = (channelEnabled: boolean, masterEnabled: boolean) => ({
    enabled: masterEnabled,
    baseUrl: 'https://a.example.com',
    apiKey: 'sk',
    model: 'seedream-3.0',
    channels: [
      {
        id: 'c1',
        name: '主渠道',
        enabled: channelEnabled,
        baseUrl: 'https://a.example.com',
        apiKey: 'sk',
        model: 'seedream-3.0',
        protocol: 'auto' as const,
        depth: { enabled: true, submitPath: '/depth' }
      }
    ]
  })

  it('生图总开关关闭时，渠道自身启用仍可用（这是解耦的核心）', () => {
    const channels = modelingChannelsOf(withDepth(true, false))
    expect(channels).toHaveLength(1)
    expect(channels[0].enabled).toBe(true)
    expect(channelDepthEnabled(channels[0])).toBe(true)
  })

  it('主渠道的 enabled 是总开关镜像，不作为协议开关：总开关关闭时 depth 仍可用', () => {
    // UI 关掉生图总开关后落盘的形态：channels[0].enabled 被 normalize 写成 false
    const channels = modelingChannelsOf(withDepth(false, false))
    expect(channels).toHaveLength(1)
    expect(channels[0].enabled).toBe(true)
    expect(channelDepthEnabled(channels[0])).toBe(true)
  })

  it('备用渠道仍按各自的 enabled 判定', () => {
    const cfg = {
      enabled: true,
      baseUrl: 'https://img.example.com/v1',
      apiKey: 'sk-main',
      model: 'gpt-image-1',
      channels: [
        channel({
          id: 'primary',
          baseUrl: 'https://img.example.com/v1',
          apiKey: 'sk-main',
          depth: { enabled: true, submitPath: '/depth' }
        }),
        channel({
          id: 'backup-off',
          enabled: false,
          baseUrl: 'https://d.example.com',
          apiKey: 'sk-d',
          model: 'depth-anything',
          depth: { enabled: true, submitPath: '/depth' }
        })
      ]
    } as never
    const channels = modelingChannelsOf(cfg)
    expect(channelDepthEnabled(channels[0])).toBe(true)
    expect(channelDepthEnabled(channels[1])).toBe(false)
  })

  it('无配置返回空数组', () => {
    expect(modelingChannelsOf(undefined)).toEqual([])
  })

  it('不影响出图链路的既有语义（resolveImageGenChannels 仍受总开关约束）', () => {
    expect(resolveImageGenChannels(withDepth(true, false) as never)).toEqual([])
    expect(modelingChannelsOf(withDepth(true, false))).toHaveLength(1)
  })
})

describe('resolveVideoChannels（视频协议与生图总开关解耦）', () => {
  it('关闭生图总开关后，已启用视频协议的备用渠道仍可解析，且不影响生图总开关语义', () => {
    const cfg = {
      enabled: false,
      baseUrl: 'https://img.example.com/v1',
      apiKey: 'sk-main',
      model: 'gpt-image-1',
      channels: [
        channel({ id: 'primary', enabled: false, baseUrl: 'https://img.example.com/v1', apiKey: 'sk-main' }),
        channel({
          id: 'kling-backup',
          enabled: true,
          baseUrl: '',
          apiKey: 'sk-kling',
          video: { enabled: true, preset: 'kling', model: 'kling-v1' }
        }),
        channel({
          id: 'local-video',
          enabled: true,
          baseUrl: 'http://127.0.0.1:8188',
          apiKey: '',
          video: { enabled: true, submitPath: '/videos' }
        }),
        channel({
          id: 'cloud-no-key',
          enabled: true,
          baseUrl: 'https://video.example.com',
          apiKey: '',
          video: { enabled: true }
        }),
        channel({
          id: 'disabled-video',
          enabled: false,
          baseUrl: 'https://video.example.com',
          apiKey: 'sk-disabled',
          video: { enabled: true }
        })
      ]
    } as never

    expect(resolveImageGenChannels(cfg)).toEqual([])
    expect(resolveVideoChannels(cfg).map((c) => c.id)).toEqual(['kling-backup', 'local-video'])
    expect(channelVideoEnabled(channel({ enabled: true, video: { enabled: true } }))).toBe(true)
    expect(channelVideoEnabled(channel({ enabled: false, video: { enabled: true } }))).toBe(false)
  })

  it('主渠道启用视频协议时，关闭生图总开关（channels[0].enabled 被镜像为 false）仍可解析', () => {
    const cfg = {
      enabled: false,
      baseUrl: 'https://img.example.com/v1',
      apiKey: 'sk-main',
      model: 'gpt-image-1',
      channels: [
        channel({
          id: 'primary',
          enabled: false,
          baseUrl: 'https://img.example.com/v1',
          apiKey: 'sk-main',
          video: { enabled: true, preset: 'kling', model: 'kling-v1' }
        })
      ]
    } as never
    expect(resolveImageGenChannels(cfg)).toEqual([])
    expect(resolveVideoChannels(cfg).map((c) => c.id)).toEqual(['primary'])
  })
})
