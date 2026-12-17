import { describe, expect, it } from 'vitest'
import type { SceneParam } from '@shared/protocol'
import { createImageTools } from '../src/runtime/tools/imageTools'
import { TOOL_NAMES } from '../src/runtime/tools/toolNames'
import { formatUserMessageWithContext } from '../src/runtime/turnContext'

const imageGenConfig = {
  enabled: true,
  baseUrl: 'http://127.0.0.1:1/v1',
  apiKey: 'test-key',
  model: 'test-image-model'
}

function toolNamesFor(sceneParam?: SceneParam): string[] {
  return createImageTools({
    rootDir: process.cwd(),
    imageGenConfig,
    sceneParam,
    signal: new AbortController().signal,
    requireApproval: async () => {},
    waitForImageEdit: async () => ({ action: 'cancel' }),
    recordToolData: () => {}
  }).map((tool) => tool.name)
}

describe('任务路由驱动工具偏好', () => {
  it('B2.7 室内毛坯设计只挂载图生图工具，并标明为指定工具', () => {
    const scene: SceneParam = { featureCode: 'B2.7', toolTitle: '室内毛坯设计' }
    const tools = createImageTools({
      rootDir: process.cwd(),
      imageGenConfig,
      sceneParam: scene,
      signal: new AbortController().signal,
      requireApproval: async () => {},
      waitForImageEdit: async () => ({ action: 'cancel' }),
      recordToolData: () => {}
    })
    const names = tools.map((tool) => tool.name)
    expect(names).toContain(TOOL_NAMES.EDIT_IMAGE_WITH_REF)
    expect(names).not.toContain(TOOL_NAMES.GENERATE_IMAGE)
    const edit = tools.find((tool) => tool.name === TOOL_NAMES.EDIT_IMAGE_WITH_REF)
    expect(edit?.description).toContain('本任务指定工具')
    expect(edit?.description).toContain('reference_image_path')
  })

  it('B2.5 / B4.3 同样走图生图工具', () => {
    for (const scene of [
      { featureCode: 'B2.5', toolTitle: '创意快速渲染' },
      { featureCode: 'B4.3', toolTitle: '精准渲染' }
    ]) {
      const names = toolNamesFor(scene)
      expect(names, scene.featureCode).toContain(TOOL_NAMES.EDIT_IMAGE_WITH_REF)
      expect(names, scene.featureCode).not.toContain(TOOL_NAMES.GENERATE_IMAGE)
    }
  })

  it('文生图路由保留图生图工具，并把文生图标为首选', () => {
    const scene: SceneParam = { featureCode: 'B4.1', toolTitle: '概念意象图制作' }
    const names = toolNamesFor(scene)
    expect(names).toEqual(
      expect.arrayContaining([TOOL_NAMES.GENERATE_IMAGE, TOOL_NAMES.EDIT_IMAGE_WITH_REF])
    )
    const gen = createImageTools({
      rootDir: process.cwd(),
      imageGenConfig,
      sceneParam: scene,
      signal: new AbortController().signal,
      requireApproval: async () => {},
      waitForImageEdit: async () => ({ action: 'cancel' }),
      recordToolData: () => {}
    }).find((tool) => tool.name === TOOL_NAMES.GENERATE_IMAGE)
    expect(gen?.description).toContain('本任务首选工具')
  })

  it('非生图路由/未命中路由保持同时挂载两个工具', () => {
    const names = toolNamesFor({ featureCode: 'A1.1', toolTitle: '资料整理' })
    expect(names).toEqual(
      expect.arrayContaining([TOOL_NAMES.GENERATE_IMAGE, TOOL_NAMES.EDIT_IMAGE_WITH_REF])
    )
  })
})

describe('场景消息携带 image-tool 偏好', () => {
  it('图生图任务在 <scene> 标签里声明 edit_image_with_ref', () => {
    const text = formatUserMessageWithContext({
      text: '请做毛坯精装',
      sceneParam: { featureCode: 'B2.7', toolTitle: '室内毛坯设计', skills: ['image-prompt-rewrite'] }
    })
    expect(text).toContain('image-tool="edit_image_with_ref"')
  })

  it('文生图任务声明 generate_image，either 或未命中不声明', () => {
    const genText = formatUserMessageWithContext({
      text: '出一版概念图',
      sceneParam: { featureCode: 'B4.1', toolTitle: '概念意象图制作' }
    })
    expect(genText).toContain('image-tool="generate_image"')
    const eitherText = formatUserMessageWithContext({
      text: '换个视角',
      sceneParam: { featureCode: 'B4.6', toolTitle: '更换视角' }
    })
    expect(eitherText).not.toContain('image-tool=')
    const unknownText = formatUserMessageWithContext({
      text: '随便聊聊',
      sceneParam: { featureCode: 'A1.1', toolTitle: '资料整理' }
    })
    expect(unknownText).not.toContain('image-tool=')
  })
})
