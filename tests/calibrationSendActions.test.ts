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
const floor = { name: '1F', prepPath: 'C:/work/.design-agent/plans/a_1F.png' }

describe('校准台发送动作', () => {
  test('发送到建模的摘要带 plan_verify 与层高信息', () => {
    const payload = buildModelingSendPayload(report, buildResult)
    expect(payload.outputPath).toBe('C:/work/.design-agent/plans/a.plan.json')
    expect(payload.summary).toContain('plan_verify')
    expect(payload.summary).toContain('层高3000mm')
  })

  test('结构出图载荷带白模线稿路径与数据文件', () => {
    const payload = buildStructureAssetPayload(floor, buildResult)
    expect(payload.imagePath).toBe(floor.prepPath)
    expect(payload.name).toBe('1F_白模线稿.png')
    expect(payload.summary).toContain('render_with_structure')
    expect(payload.summary).toContain('a.plan.json')
  })

  test('无活动楼层时不提供画布/结构出图动作', () => {
    const actions = createCalibrationSendActions({
      report,
      buildResult,
      activeReviewFloor: null,
      onSendToModeling: vi.fn(),
      onSendToCanvas: vi.fn(),
      onSendToStructureRender: vi.fn()
    })
    expect(actions.toCanvas).toBeUndefined()
    expect(actions.toStructureRender).toBeUndefined()
  })

  test('有楼层时动作携带正确载荷', () => {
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
    expect(onCanvas).toHaveBeenCalledWith({ path: floor.prepPath, name: '1F_白模线稿.png' })
    expect(onStructure).toHaveBeenCalledWith(
      expect.objectContaining({ imagePath: floor.prepPath, name: '1F_白模线稿.png' })
    )
  })
})
