import { describe, expect, it as test } from 'vitest'
import { droppedToolNames, type ToolGroupKey } from '../src/runtime/toolModePolicy'

const groups: Record<ToolGroupKey, Array<{ name: string }>> = {
  image: [{ name: 'generate_image' }, { name: 'edit_image_with_ref' }],
  video: [{ name: 'generate_video' }],
  modeling: [{ name: 'generate_mesh_draft' }, { name: 'check_modeling_gate' }],
  precision: [{ name: 'calibrate_perspective' }],
  plan: [{ name: 'plan_extract' }],
  ppt: [{ name: 'ppt_workbench' }],
  review: [{ name: 'review_image' }]
}

describe('droppedToolNames（按输入模式裁剪工具集）', () => {
  test('general / 未指定模式不裁剪任何工具', () => {
    expect(droppedToolNames('general', groups).size).toBe(0)
    expect(droppedToolNames(undefined, groups).size).toBe(0)
  })

  test('image 模式裁掉建模/精度/平面/PPT，保留生图与审图', () => {
    const drop = droppedToolNames('image', groups)
    expect(drop.has('generate_mesh_draft')).toBe(true)
    expect(drop.has('calibrate_perspective')).toBe(true)
    expect(drop.has('plan_extract')).toBe(true)
    expect(drop.has('ppt_workbench')).toBe(true)
    expect(drop.has('generate_image')).toBe(false)
    expect(drop.has('review_image')).toBe(false)
  })

  test('modeling 模式保留建模与生图，只裁视频与 PPT', () => {
    const drop = droppedToolNames('modeling', groups)
    expect([...drop].sort()).toEqual(['generate_video', 'ppt_workbench'])
  })

  test('report 模式裁掉生图/视频/建模/精度/平面，保留文档与 PPT', () => {
    const drop = droppedToolNames('report', groups)
    expect(drop.has('generate_image')).toBe(true)
    expect(drop.has('generate_video')).toBe(true)
    expect(drop.has('generate_mesh_draft')).toBe(true)
    expect(drop.has('ppt_workbench')).toBe(false)
  })

  test('regulation 模式连审图也裁掉', () => {
    const drop = droppedToolNames('regulation', groups)
    expect(drop.has('review_image')).toBe(true)
    expect(drop.has('generate_image')).toBe(true)
  })
})
