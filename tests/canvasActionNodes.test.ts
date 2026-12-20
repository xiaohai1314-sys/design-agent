import { describe, expect, it } from 'vitest'
import {
  buildAgentTaskText,
  buildGeneratePrompt,
  buildVideoTaskText,
  createActionNode,
  createNodeFromPath,
  incomingSourceNodes,
  parseCanvasJson,
  referenceAttachments,
  serializeCanvas,
  type CanvasEdge,
  type CanvasNode
} from '../src/renderer/src/components/canvas/canvasModel'
import { DEFAULT_ANGLE_IDS } from '../src/shared/imageTaskPresets'

/**
 * 画布可执行节点（功能 B）回归：节点工厂、参考图收集、运行文本组装、序列化往返。
 */
describe('createActionNode', () => {
  it('generate 节点带空提示词与默认尺寸', () => {
    const n = createActionNode('generate', 10, 20, 3)
    expect(n.type).toBe('generate')
    expect(n.prompt).toBe('')
    expect(n.goal).toBeUndefined()
    expect(n.w).toBeGreaterThan(0)
    expect(n.h).toBeGreaterThan(0)
  })

  it('agent 节点带默认步数上限 40', () => {
    const n = createActionNode('agent', 0, 0, 1)
    expect(n.type).toBe('agent')
    expect(n.goal).toBe('')
    expect(n.maxSteps).toBe(40)
  })
})

describe('参考图收集', () => {
  const img = createNodeFromPath('C:/proj/白模.png', '白模', 0, 0, 1)
  const file = createNodeFromPath('C:/proj/模型.skp', '模型', 0, 0, 2)
  const gen = createActionNode('generate', 400, 0, 3)
  const nodes: CanvasNode[] = [img, file, gen]
  const edges: CanvasEdge[] = [
    { id: 'e1', from: img.id, to: gen.id, kind: 'manual' },
    { id: 'e2', from: file.id, to: gen.id, kind: 'manual' },
    { id: 'e3', from: gen.id, to: img.id, kind: 'manual' }
  ]

  it('incomingSourceNodes 只取连入方向的上游', () => {
    const incoming = incomingSourceNodes(nodes, edges, gen.id)
    expect(incoming.map((n) => n.id)).toEqual([img.id, file.id])
  })

  it('referenceAttachments 只保留图片节点作参考图', () => {
    const refs = referenceAttachments(nodes, edges, gen.id)
    expect(refs).toHaveLength(1)
    expect(refs[0].path).toBe('C:/proj/白模.png')
    expect(refs[0].kind).toBe('image')
  })
})

describe('运行文本组装', () => {
  it('generate 有参考图时走垫图措辞并带数量', () => {
    const gen = { ...createActionNode('generate', 0, 0, 1), prompt: '黄昏暖光，清水混凝土' }
    const text = buildGeneratePrompt(gen, 2)
    expect(text).toContain('2 张参考图')
    expect(text).toContain('黄昏暖光，清水混凝土')
    expect(text).toContain('生成效果图')
  })

  it('generate 无参考图时走文生图措辞', () => {
    const gen = { ...createActionNode('generate', 0, 0, 1), prompt: '山地民宿鸟瞰' }
    const text = buildGeneratePrompt(gen, 0)
    expect(text).toContain('生成一张效果图')
    expect(text).toContain('山地民宿鸟瞰')
  })

  it('generate 画幅/张数进入结构化参数段，并要求传给工具参数', () => {
    const gen = {
      ...createActionNode('generate', 0, 0, 1),
      prompt: '黄昏暖光',
      imageSize: '1536x1024',
      imageBatch: 3
    }
    const text = buildGeneratePrompt(gen, 0)
    expect(text).toContain('画幅 1536x1024')
    expect(text).toContain('张数 3')
    expect(text).toContain('传 size')
    expect(text).toContain('传 batch')
  })

  it('generate 未设画幅/张数时不附加参数段', () => {
    const gen = { ...createActionNode('generate', 0, 0, 1), prompt: '黄昏暖光', imageBatch: 1 }
    expect(buildGeneratePrompt(gen, 0)).not.toContain('出图参数')
  })

  it('agent 文本含目标、参考图路径与步数上限', () => {
    const agent = { ...createActionNode('agent', 0, 0, 1), goal: '按参考图建四层别墅白模', maxSteps: 25 }
    const text = buildAgentTaskText(agent, [
      { path: 'C:/proj/参考.jpg', name: '参考.jpg', kind: 'image' }
    ])
    expect(text).toContain('三维建模任务')
    expect(text).toContain('按参考图建四层别墅白模')
    expect(text).toContain('C:/proj/参考.jpg')
    expect(text).toContain('25 步')
  })
})

describe('序列化往返', () => {
  it('generate/agent 节点经 serialize/parse 不丢失字段', () => {
    const gen: CanvasNode = {
      ...createActionNode('generate', 5, 6, 1),
      prompt: '夜景，灯光暖黄'
    }
    const agent: CanvasNode = {
      ...createActionNode('agent', 300, 6, 2),
      goal: '建模目标X',
      maxSteps: 12
    }
    const raw = serializeCanvas({
      version: 2,
      nodes: [gen, agent],
      edges: [{ id: 'e9', from: gen.id, to: agent.id, kind: 'manual' }],
      view: { x: 0, y: 0, scale: 1 },
      updatedAt: Date.now()
    })
    const parsed = parseCanvasJson(raw)
    expect(parsed?.nodes).toHaveLength(2)
    const g = parsed?.nodes.find((n) => n.type === 'generate')
    const a = parsed?.nodes.find((n) => n.type === 'agent')
    expect(g?.prompt).toBe('夜景，灯光暖黄')
    expect(a?.goal).toBe('建模目标X')
    expect(a?.maxSteps).toBe(12)
    expect(parsed?.edges).toHaveLength(1)
  })
})

describe('第二批画布生成节点（模式与默认参数）', () => {
  it('createActionNode 支持生成模式并带默认参数', () => {
    const up = createActionNode('generate', 0, 0, 1, 'upscale')
    expect(up.generateMode).toBe('upscale')
    expect(up.title).toBe('高清放大')
    expect(up.upscaleFactor).toBe(2)
    expect(up.upscaleSharpen).toBe(true)

    const multi = createActionNode('generate', 0, 0, 2, 'multiAngle')
    expect(multi.generateMode).toBe('multiAngle')
    expect(multi.angles).toEqual(DEFAULT_ANGLE_IDS)

    const story = createActionNode('generate', 0, 0, 3, 'storyboard')
    expect(story.generateMode).toBe('storyboard')
    expect(story.storyboardShots).toBe(4)
    expect(story.storyboardCollage).toBe(true)

    const plain = createActionNode('generate', 0, 0, 4)
    expect(plain.generateMode).toBe('image')
    expect(plain.title).toBe('生图节点')
  })

  it('可选项 6 模式带默认参数', () => {
    const blend = createActionNode('generate', 0, 0, 1, 'blend')
    expect(blend.generateMode).toBe('blend')
    expect(blend.title).toBe('叠加混合')
    expect(blend.blendMode).toBe('normal')
    expect(blend.blendOpacity).toBe(50)

    const ch = createActionNode('generate', 0, 0, 2, 'channelTransfer')
    expect(ch.generateMode).toBe('channelTransfer')
    expect(ch.title).toBe('通道迁移')
    expect(ch.channelMode).toBe('color')
    expect(ch.channelStrength).toBe(100)

    const fusion = createActionNode('generate', 0, 0, 3, 'fusion')
    expect(fusion.generateMode).toBe('fusion')
    expect(fusion.title).toBe('多图融合')
  })

  it('各模式的运行文本说明对应能力', () => {
    const base = createActionNode('generate', 0, 0, 1)
    expect(buildGeneratePrompt({ ...base, generateMode: 'upscale', upscaleFactor: 4 }, 1)).toContain('4×')
    expect(buildGeneratePrompt({ ...base, generateMode: 'layerSplit', prompt: '沙发' }, 1)).toContain('主体层与背景层')
    expect(
      buildGeneratePrompt({ ...base, generateMode: 'styleTransfer', stylePreset: 'dusk' }, 1)
    ).toContain('黄昏暖光')
    expect(
      buildGeneratePrompt({ ...base, generateMode: 'styleTransfer' }, 2)
    ).toContain('风格复刻')
    expect(
      buildGeneratePrompt({ ...base, generateMode: 'multiAngle', angles: ['front', 'top'] }, 1)
    ).toContain('正面、俯视')
    expect(
      buildGeneratePrompt({ ...base, generateMode: 'storyboard', storyboardShots: 3, prompt: '故事' }, 0)
    ).toContain('3 格分镜')
  })

  it('可选项 6 各模式的运行文本说明对应能力与参数', () => {
    const base = createActionNode('generate', 0, 0, 1)
    const fusion = buildGeneratePrompt(
      { ...base, generateMode: 'fusion', prompt: '图1空间 + 图2家具' },
      3
    )
    expect(fusion).toContain('多图融合')
    expect(fusion).toContain('3 张参考图')
    expect(fusion).toContain('图1空间 + 图2家具')

    const blend = buildGeneratePrompt(
      { ...base, generateMode: 'blend', blendMode: 'multiply', blendOpacity: 70 },
      2
    )
    expect(blend).toContain('叠加混合')
    expect(blend).toContain('正片叠底')
    expect(blend).toContain('70%')

    const channel = buildGeneratePrompt(
      { ...base, generateMode: 'channelTransfer', channelMode: 'luma', channelStrength: 60 },
      2
    )
    expect(channel).toContain('通道迁移')
    expect(channel).toContain('明度通道')
    expect(channel).toContain('60%')

    const purify = buildGeneratePrompt(
      { ...base, generateMode: 'modelPurify', prompt: '去水印' },
      1
    )
    expect(purify).toContain('模型净化')
    expect(purify).toContain('去水印')

    const render = buildGeneratePrompt(
      { ...base, generateMode: 'quickRender', stylePreset: 'night', prompt: '暖光' },
      1
    )
    expect(render).toContain('一键渲染')
    expect(render).toContain('夜景灯光')
    expect(render).toContain('暖光')

    const colorize = buildGeneratePrompt(
      { ...base, generateMode: 'planColorize', planPalette: 'cool' },
      1
    )
    expect(colorize).toContain('平面填色')
    expect(colorize).toContain('冷色系')

    const three = buildGeneratePrompt({ ...base, generateMode: 'furnitureThreeView' }, 1)
    expect(three).toContain('家具三视图')
    expect(three).toContain('正视图、侧视图、俯视图')
  })

  it('videoGen 批量分镜：把多张分镜图逐张交给 generate_video', () => {
    const video = { ...createActionNode('videoGen', 0, 0, 1), videoBatch: true, prompt: '镜头缓慢推进' }
    const text = buildVideoTaskText(video, [
      { path: 'C:/proj/分镜_01.png', name: '分镜_01.png', kind: 'image' },
      { path: 'C:/proj/分镜_02.png', name: '分镜_02.png', kind: 'image' }
    ])
    expect(text).toContain('逐张生成视频')
    expect(text).toContain('C:/proj/分镜_01.png')
    expect(text).toContain('第 2 格 C:/proj/分镜_02.png')
    expect(text).toContain('镜头缓慢推进')
  })

  it('videoGen 未开批量时仍只取首张作首帧', () => {
    const video = { ...createActionNode('videoGen', 0, 0, 1), prompt: '推镜' }
    const text = buildVideoTaskText(video, [
      { path: 'C:/proj/分镜_01.png', name: '分镜_01.png', kind: 'image' },
      { path: 'C:/proj/分镜_02.png', name: '分镜_02.png', kind: 'image' }
    ])
    expect(text).not.toContain('逐张生成视频')
    expect(text).toContain('C:/proj/分镜_01.png')
  })

  it('新字段经 serialize/parse 不丢失', () => {
    const node: CanvasNode = {
      ...createActionNode('generate', 5, 6, 1, 'multiAngle'),
      angles: ['front', 'aerial'],
      prompt: '保持暖光'
    }
    const parsed = parseCanvasJson(
      serializeCanvas({
        version: 2,
        nodes: [node],
        edges: [],
        view: { x: 0, y: 0, scale: 1 },
        updatedAt: Date.now()
      })
    )
    const n = parsed?.nodes[0]
    expect(n?.generateMode).toBe('multiAngle')
    expect(n?.angles).toEqual(['front', 'aerial'])
    expect(n?.prompt).toBe('保持暖光')
  })

  it('可选项 6 参数经 serialize/parse 不丢失', () => {
    const node: CanvasNode = {
      ...createActionNode('generate', 5, 6, 1, 'blend'),
      blendMode: 'screen',
      blendOpacity: 80,
      channelMode: 'luma',
      channelStrength: 40,
      planPalette: 'warm'
    }
    const parsed = parseCanvasJson(
      serializeCanvas({
        version: 2,
        nodes: [node],
        edges: [],
        view: { x: 0, y: 0, scale: 1 },
        updatedAt: Date.now()
      })
    )
    const n = parsed?.nodes[0]
    expect(n?.generateMode).toBe('blend')
    expect(n?.blendMode).toBe('screen')
    expect(n?.blendOpacity).toBe(80)
    expect(n?.channelMode).toBe('luma')
    expect(n?.channelStrength).toBe(40)
    expect(n?.planPalette).toBe('warm')
  })
})
