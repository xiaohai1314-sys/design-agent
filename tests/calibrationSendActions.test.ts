import { describe, expect, it as test, vi } from 'vitest'
import {
  buildModelingSendPayload,
  buildStructureAssetPayload,
  createCalibrationSendActions
} from '../src/renderer/src/components/calibration/calibrationShared'

const report = {
  floors: [{ name: '1F', elevation: 0, height: 3000 }]
} as never
const buildResult = { outputPath: 'C:/work/.design-agent/plans/a.plan.json', isBuilding: false } as never
const floor = {
  name: '1F',
  prepPath: 'C:/work/.design-agent/plans/review/a_1F.review.json',
  backdropPath: 'C:/work/.design-agent/plans/review/a_1F.backdrop.png'
}

describe('校准台发送动作', () => {
  test('发送到建模的摘要带 plan_verify 与层高信息', () => {
    const payload = buildModelingSendPayload(report, buildResult)
    expect(payload.outputPath).toBe('C:/work/.design-agent/plans/a.plan.json')
    expect(payload.summary).toContain('plan_verify')
    expect(payload.summary).toContain('层高3000mm')
  })

  test('结构出图载荷使用 backdropPath（PNG 底图而非 review.json）', () => {
    const payload = buildStructureAssetPayload(
      { name: floor.name, backdropPath: floor.backdropPath },
      buildResult
    )
    expect(payload.imagePath).toBe(floor.backdropPath)
    expect(payload.imagePath).not.toContain('.review.json')
    expect(payload.name).toBe('1F_白模线稿.png')
    expect(payload.summary).toContain('render_with_structure')
    expect(payload.summary).toContain('edit_image_with_ref')
    expect(payload.summary).toContain('a.plan.json')
  })

  test('无活动楼层或缺少 backdropPath 时禁用画布/结构出图动作', () => {
    const noFloor = createCalibrationSendActions({
      report,
      buildResult,
      activeReviewFloor: null,
      onSendToModeling: vi.fn(),
      onSendToCanvas: vi.fn(),
      onSendToStructureRender: vi.fn()
    })
    expect(noFloor.toCanvas).toBeUndefined()
    expect(noFloor.toStructureRender).toBeUndefined()

    const noBackdrop = createCalibrationSendActions({
      report,
      buildResult,
      activeReviewFloor: { name: '1F', backdropPath: null },
      onSendToModeling: vi.fn(),
      onSendToCanvas: vi.fn(),
      onSendToStructureRender: vi.fn()
    })
    expect(noBackdrop.toCanvas).toBeUndefined()
    expect(noBackdrop.toStructureRender).toBeUndefined()
  })

  test('有 backdropPath 时动作携带正确图片路径', () => {
    const onCanvas = vi.fn()
    const onStructure = vi.fn()
    const actions = createCalibrationSendActions({
      report,
      buildResult,
      activeReviewFloor: floor,
      onSendToModeling: vi.fn(),
      onSendToCanvas: onCanvas,
      onSendToStructureRender: onStructure
    })
    actions.toCanvas?.()
    actions.toStructureRender?.()
    expect(onCanvas).toHaveBeenCalledWith({ path: floor.backdropPath, name: '1F_白模线稿.png' })
    expect(onStructure).toHaveBeenCalledWith(
      expect.objectContaining({ imagePath: floor.backdropPath, name: '1F_白模线稿.png' })
    )
  })
})
