
import { describe, expect, it as test } from 'vitest'
import { buildVideoSubmitBody, resolveVideoProtocol, setByPath } from '../src/runtime/tools/videoChannelExec'
import type { ImageGenChannel } from '@shared/protocol'

describe('视频厂商预设', () => {
  const ch = (preset: string, extra: Record<string, unknown> = {}): ImageGenChannel =>
    ({
      id: 'v', name: '视频', enabled: true, baseUrl: 'https://api.klingai.com', apiKey: 'k', model: 'm',
      protocol: 'auto', video: { enabled: true, preset, ...extra }
    }) as ImageGenChannel

  test('Kling 预设使用完整路径且不会被二次拼 /v1', () => {
    const p = resolveVideoProtocol(ch('kling'))!
    expect(p.submitPath).toBe('/v1/videos/image2video')
    expect(p.taskIdField).toBe('data.task_id')
    expect(p.baseStyle).toBe('raw')
  })

  test('显式字段覆盖预设', () => {
    const p = resolveVideoProtocol(ch('kling', { submitPath: '/custom/submit' }))!
    expect(p.submitPath).toBe('/custom/submit')
  })

  test('嵌套点号路径写入请求体（Seedance content.0.image_url.url）', () => {
    const p = resolveVideoProtocol(ch('seedance'))!
    const body = buildVideoSubmitBody({ proto: p, prompt: 'p', firstFrameDataUrl: 'data:image/png;base64,AA' })
    expect((body.content as Array<{ image_url: { url: string } }>)[0].image_url.url).toBe('data:image/png;base64,AA')
  })

  test('setByPath 安全创建中间对象/数组', () => {
    const obj: Record<string, unknown> = {}
    setByPath(obj, 'a.0.b', 7)
    expect((obj.a as Array<{ b: number }>)[0].b).toBe(7)
  })
})
