import { describe, expect, it } from 'vitest'
import { normalizeImageGenConfig } from '../src/shared/imageChannels'
import type { ImageGenConfig } from '../src/shared/protocol'
import {
  applyPanoramaSegment,
  clampFov,
  clampPitch,
  extractPanoramaSegment,
  hasPanoramaSegment,
  looksLikePanorama,
  normalizeYaw,
  stripPanoramaSegment
} from '../src/renderer/src/panorama'
import {
  applyVideoSegment,
  hasVideoSegment,
  stripVideoSegment
} from '../src/renderer/src/videoPrompt'
import {
  buildGeneratePrompt,
  buildVideoTaskText,
  createActionNode,
  createNodeFromPath,
  isVideoPath,
  type CanvasNode
} from '../src/renderer/src/components/canvas/canvasModel'

describe('videoFeature · 全景段与渲染段共存', () => {
  it('applyPanoramaSegment 幂等附加，strip 干净剥离', () => {
    const once = applyPanoramaSegment('一栋木屋')
    expect(hasPanoramaSegment(once)).toBe(true)
    expect(applyPanoramaSegment(once)).toBe(once)
    expect(stripPanoramaSegment(once)).toBe('一栋木屋')
    expect(extractPanoramaSegment(once)).toContain('equirectangular')
  })

  it('全景段与渲染参数段互相不误删', () => {
    const withRender = applyPanoramaSegment('木屋\n「渲染参数」建筑类型：独栋住宅')
    expect(withRender).toContain('「渲染参数」')
    expect(stripPanoramaSegment(withRender)).toBe('木屋\n「渲染参数」建筑类型：独栋住宅')
  })

  it('角度数学：pitch 夹紧、yaw 归一、fov 夹紧', () => {
    expect(clampPitch(120)).toBe(85)
    expect(clampPitch(-120)).toBe(-85)
    expect(normalizeYaw(190)).toBe(-170)
    expect(normalizeYaw(-190)).toBe(170)
    expect(normalizeYaw(360)).toBe(0)
    expect(clampFov(10)).toBe(30)
    expect(clampFov(200)).toBe(110)
  })

  it('looksLikePanorama：显式标记优先，其次 1.9–2.1 近似判据（21:9 宽图不误判）', () => {
    expect(looksLikePanorama({ panorama: true })).toBe(true)
    expect(looksLikePanorama({ naturalWidth: 2048, naturalHeight: 1024 })).toBe(true)
    expect(looksLikePanorama({ naturalWidth: 1920, naturalHeight: 1000 })).toBe(true)
    expect(looksLikePanorama({ naturalWidth: 1024, naturalHeight: 1024 })).toBe(false)
    // 21:9 ≈ 2.33：旧实现只有下界会误显示全景按钮
    expect(looksLikePanorama({ naturalWidth: 2560, naturalHeight: 1080 })).toBe(false)
    expect(looksLikePanorama({})).toBe(false)
  })
})

describe('videoFeature · 视频段（对话侧）', () => {
  it('apply/strip 幂等且不伤正文', () => {
    const t = applyVideoSegment('海边日落，镜头缓推')
    expect(hasVideoSegment(t)).toBe(true)
    expect(t).toContain('generate_video')
    expect(applyVideoSegment(t)).toBe(t)
    expect(stripVideoSegment(t)).toBe('海边日落，镜头缓推')
  })
})

describe('videoFeature · 画布节点', () => {
  it('isVideoPath 识别常见视频扩展名', () => {
    expect(isVideoPath('/a/b.mp4')).toBe(true)
    expect(isVideoPath('/a/b.webm')).toBe(true)
    expect(isVideoPath('/a/b.png')).toBe(false)
  })

  it('createNodeFromPath 对视频文件生成 video 节点', () => {
    const node = createNodeFromPath('/ws/renders/v1.mp4', 'v1', 0, 0, 1)
    expect(node.type).toBe('video')
    expect(node.w).toBe(320)
    const img = createNodeFromPath('/ws/renders/a.png', 'a', 0, 0, 1)
    expect(img.type).toBe('image')
  })

  it('createActionNode(videoGen) 带视频节点标题与提示词字段', () => {
    const node = createActionNode('videoGen', 10, 20, 3)
    expect(node.type).toBe('videoGen')
    expect(node.title).toBe('视频节点')
    expect(node.prompt).toBe('')
  })

  it('buildVideoTaskText：有首帧走图生视频、无首帧文生视频', () => {
    const node: CanvasNode = {
      ...createActionNode('videoGen', 0, 0, 1),
      prompt: '镜头缓缓推进，云层流动'
    }
    const withFrame = buildVideoTaskText(node, [
      { path: '/ws/a.png', name: 'a.png', kind: 'image' }
    ])
    expect(withFrame).toContain('generate_video')
    expect(withFrame).toContain('first_frame_image_path')
    expect(withFrame).toContain('/ws/a.png')
    const noFrame = buildVideoTaskText(node, [])
    expect(noFrame).toContain('文生视频')
  })

  it('buildGeneratePrompt 全景开启时附加等距圆柱约束且与渲染段共存', () => {
    const node: CanvasNode = {
      ...createActionNode('generate', 0, 0, 1),
      prompt: '山间木屋',
      panorama: true
    }
    const text = buildGeneratePrompt(node, 0)
    expect(text).toContain('equirectangular')
    expect(text).toContain('2:1')
    const plain = buildGeneratePrompt({ ...node, panorama: false }, 0)
    expect(plain).not.toContain('equirectangular')
  })
})

describe('videoFeature · 渠道视频配置清洗', () => {
  it('normalizeImageGenConfig 保留 video 协议且剥掉未知字段', () => {
    const config = {
      enabled: true,
      baseUrl: 'https://relay.example.com',
      apiKey: 'sk',
      model: 'img',
      channels: [
        {
          id: 'primary',
          name: '主渠道',
          enabled: true,
          baseUrl: 'https://relay.example.com',
          apiKey: 'sk',
          model: 'img',
          protocol: 'auto',
          video: { enabled: true, submitPath: '/videos', hacker: 'x' }
        }
      ]
    } as unknown as ImageGenConfig
    const normalized = normalizeImageGenConfig(config)
    const primary = normalized.channels?.[0]
    expect(primary?.video?.enabled).toBe(true)
    expect(primary?.video?.submitPath).toBe('/videos')
    expect((primary?.video as unknown as Record<string, unknown>)?.hacker).toBeUndefined()
  })
})
