import { createHmac } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import type { ImageGenChannel } from '../src/shared/protocol'
import { getVideoVendorMeta } from '../src/shared/videoPresets'
import {
  buildCameraControl,
  buildKlingJwt,
  buildVideoHeaders,
  buildVideoSubmitBody,
  encodeFramePayload,
  resolveKlingAuth,
  resolveVideoPaths,
  resolveVideoProtocol
} from '../src/runtime/tools/videoChannelExec'

/**
 * 可灵官方协议：AK/SK 现场签发 JWT、图生/文生两套端点、裸 base64 图片载荷。
 * 这三处此前只有中转站口径（bearer + 固定 image2video + data URL），官方 AK/SK 直接不可用。
 */

const DATA_URL = 'data:image/png;base64,iVBORw0KGgo='

const klingChannel = (apiKey = 'AK123:SK456'): ImageGenChannel =>
  ({
    id: 'k1',
    name: '可灵',
    enabled: true,
    baseUrl: 'https://api.klingai.com',
    apiKey,
    model: 'kling-v1',
    protocol: 'auto',
    video: { enabled: true, preset: 'kling', model: 'kling-v1' }
  }) as ImageGenChannel

describe('buildKlingJwt', () => {
  it('生成三段式 JWT，claims 含 iss/exp/nbf，签名可用 SK 复算', () => {
    const now = 1_700_000_000
    const jwt = buildKlingJwt('AK123', 'SK456', now)
    const [header, payload, signature] = jwt.split('.')
    expect([header, payload, signature].every(Boolean)).toBe(true)

    const claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'))
    expect(claims.iss).toBe('AK123')
    expect(claims.exp).toBe(now + 1800)
    expect(claims.nbf).toBe(now - 5)

    const expected = createHmac('sha256', 'SK456')
      .update(`${header}.${payload}`)
      .digest('base64url')
    expect(signature).toBe(expected)
  })

  it('header 声明 HS256', () => {
    const [header] = buildKlingJwt('a', 'b', 1).split('.')
    expect(JSON.parse(Buffer.from(header, 'base64url').toString('utf8'))).toEqual({
      alg: 'HS256',
      typ: 'JWT'
    })
  })
})

describe('resolveKlingAuth', () => {
  it('AK:SK 走官方 JWT', () => {
    const res = resolveKlingAuth('AK123:SK456')
    expect(res.scheme).toBe('jwt')
    expect(res.token.split('.')).toHaveLength(3)
  })

  it('无冒号视为中转站 Token', () => {
    expect(resolveKlingAuth('relay-token')).toEqual({ scheme: 'bearer', token: 'relay-token' })
  })

  it('冒号在首/尾时退回 Bearer，不误判', () => {
    expect(resolveKlingAuth(':SK')).toEqual({ scheme: 'bearer', token: ':SK' })
    expect(resolveKlingAuth('AK:')).toEqual({ scheme: 'bearer', token: 'AK:' })
  })
})

describe('buildVideoHeaders（可灵）', () => {
  it('官方凭据下 Authorization 为 Bearer <JWT>，iss 与 AK 一致', () => {
    const meta = getVideoVendorMeta('kling')
    const { submitHeaders } = buildVideoHeaders(klingChannel(), meta)
    const auth = submitHeaders.Authorization
    expect(auth.startsWith('Bearer ')).toBe(true)
    const claims = JSON.parse(
      Buffer.from(auth.slice('Bearer '.length).split('.')[1], 'base64url').toString('utf8')
    )
    expect(claims.iss).toBe('AK123')
    expect(submitHeaders['Content-Type']).toBe('application/json')
  })

  it('中转站 Token 下仍是原样 Bearer', () => {
    const meta = getVideoVendorMeta('kling')
    const { pollHeaders } = buildVideoHeaders(klingChannel('relay-token'), meta)
    expect(pollHeaders.Authorization).toBe('Bearer relay-token')
  })
})

describe('resolveVideoPaths（图生 / 文生）', () => {
  const proto = resolveVideoProtocol(klingChannel())!

  it('带首帧走 image2video', () => {
    expect(resolveVideoPaths(proto, true)).toEqual({
      submitPath: '/v1/videos/image2video',
      pollPath: '/v1/videos/image2video/{taskId}'
    })
  })

  it('无首帧切 text2video', () => {
    expect(resolveVideoPaths(proto, false)).toEqual({
      submitPath: '/v1/videos/text2video',
      pollPath: '/v1/videos/text2video/{taskId}'
    })
  })

  it('其他厂商无 no-image 端点时回落到原端点', () => {
    const veo = resolveVideoProtocol({
      ...klingChannel(),
      video: { enabled: true, preset: 'veo', model: 'veo-3' }
    } as ImageGenChannel)!
    expect(resolveVideoPaths(veo, false).submitPath).toBe(veo.submitPath)
  })
})

describe('encodeFramePayload', () => {
  it('bare-base64 去掉 data: 前缀', () => {
    expect(encodeFramePayload(DATA_URL, 'bare-base64')).toBe('iVBORw0KGgo=')
  })

  it('data-url 原样保留', () => {
    expect(encodeFramePayload(DATA_URL, 'data-url')).toBe(DATA_URL)
  })

  it('非 data URL 的裸串不被破坏', () => {
    expect(encodeFramePayload('iVBORw0KGgo=', 'bare-base64')).toBe('iVBORw0KGgo=')
  })
})

describe('buildVideoSubmitBody（可灵）', () => {
  const proto = resolveVideoProtocol(klingChannel())!

  it('首帧以裸 base64 提交，尾帧同口径', () => {
    const body = buildVideoSubmitBody({
      proto,
      prompt: '镜头缓慢推近',
      firstFrameDataUrl: DATA_URL,
      lastFrameDataUrl: DATA_URL,
      duration: 5
    })
    expect(body.image).toBe('iVBORw0KGgo=')
    expect(body.image_tail).toBe('iVBORw0KGgo=')
    expect(body.prompt).toBe('镜头缓慢推近')
    expect(body.duration).toBe(5)
  })

  it('文生视频不带 image 字段', () => {
    const body = buildVideoSubmitBody({ proto, prompt: '城市夜景延时' })
    expect(body.image).toBeUndefined()
    expect(body.image_tail).toBeUndefined()
  })
})

describe('运镜与种子（按厂商字段映射）', () => {
  const klingProto = resolveVideoProtocol(klingChannel())!

  it('可灵运镜映射为 camera_control.simple.config', () => {
    expect(buildCameraControl('zoom-in')).toEqual({ type: 'simple', config: { zoom: 5 } })
    expect(buildCameraControl('zoom-out')).toEqual({ type: 'simple', config: { zoom: -5 } })
    expect(buildCameraControl('pan-left')).toEqual({ type: 'simple', config: { horizontal: -5 } })
    expect(buildCameraControl('pan-right')).toEqual({ type: 'simple', config: { horizontal: 5 } })
    expect(buildCameraControl('tilt-up')).toEqual({ type: 'simple', config: { vertical: 5 } })
    expect(buildCameraControl('tilt-down')).toEqual({ type: 'simple', config: { vertical: -5 } })
  })

  it('可灵请求体带运镜对象', () => {
    const body = buildVideoSubmitBody({
      proto: klingProto,
      prompt: '缓慢推近',
      firstFrameDataUrl: DATA_URL,
      camera: 'zoom-in'
    })
    expect(body.camera_control).toEqual({ type: 'simple', config: { zoom: 5 } })
  })

  it('厂商未声明 seedField 时 seed 被忽略（不塞未知字段）', () => {
    const body = buildVideoSubmitBody({ proto: klingProto, prompt: 'p', seed: 42 })
    expect(body.seed).toBeUndefined()
  })

  it('声明了 seedField 的厂商按字段路径写入（含嵌套 parameters.seed）', () => {
    const veo = resolveVideoProtocol({
      ...klingChannel(),
      video: { enabled: true, preset: 'veo', model: 'veo-3' }
    } as ImageGenChannel)!
    const body = buildVideoSubmitBody({ proto: veo, prompt: 'p', seed: 7 })
    expect((body.parameters as Record<string, unknown>).seed).toBe(7)
  })

  it('运镜在未配置 cameraField 的厂商上被忽略', () => {
    const vidu = resolveVideoProtocol({
      ...klingChannel(),
      video: { enabled: true, preset: 'vidu', model: 'vidu-q1' }
    } as ImageGenChannel)!
    const body = buildVideoSubmitBody({ proto: vidu, prompt: 'p', camera: 'pan-left' })
    expect(body.camera_control).toBeUndefined()
  })
})
