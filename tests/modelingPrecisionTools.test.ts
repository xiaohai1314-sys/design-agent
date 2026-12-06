import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createModelingPrecisionTools } from '../src/runtime/tools/modelingPrecisionTools'
import { TOOL_NAMES } from '../src/runtime/tools/toolNames'

describe('P1 精度闭环工具', () => {
  let root: string
  const recorded: unknown[] = []

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'precision-tools-'))
    recorded.length = 0
  })
  afterEach(() => rmSync(root, { recursive: true, force: true }))

  const tools = () => createModelingPrecisionTools({
    rootDir: root,
    recordToolData: (_id, data) => recorded.push(data)
  })

  const pt = (x: number, y: number) => ({ x, y })

  it('calibrate_perspective 写回依据包（含 assumptions）', async () => {
    const ref = join(root, 'ref.png')
    writeFileSync(ref, 'png')
    const tool = tools().find((t) => t.name === TOOL_NAMES.CALIBRATE_PERSPECTIVE)!
    const text = String(await tool.func({
      reference_image: 'ref.png',
      evidence_pack: 'evidence_pack.json',
      line_a1: pt(0, 0), line_a2: pt(100, 10),
      line_b1: pt(0, 20), line_b2: pt(100, 25),
      known_mm: 3000, known_p1: pt(0, 0), known_p2: pt(100, 0),
      front_width_px: 100, front_height_px: 80,
      back_height_px: 60, receding_dx_px: 20,
      create_if_missing: true
    }, {} as never, {} as never))

    const pack = JSON.parse(readFileSync(join(root, 'evidence_pack.json'), 'utf8'))
    expect(pack.calibration.knownDimensions[0].mm).toBe(3000)
    expect(pack.calibration.box.estHeightMm).toBe(2400)
    expect(pack.calibration.box.assumptions.length).toBeGreaterThan(0)
    expect(text).toContain('盒体估计')
    expect(recorded[0]).toMatchObject({ kind: 'perspective_calibration' })
  })

  it('calibrate_perspective 灭点求不出时明确报错', async () => {
    const ref = join(root, 'ref.png')
    writeFileSync(ref, 'png')
    const tool = tools().find((t) => t.name === TOOL_NAMES.CALIBRATE_PERSPECTIVE)!
    await expect(tool.func({
      reference_image: 'ref.png',
      evidence_pack: 'evidence_pack.json',
      line_a1: pt(0, 0), line_a2: pt(100, 0),
      line_b1: pt(0, 0), line_b2: pt(100, 0), // 与 line_a 完全重合
      known_mm: 3000, known_p1: pt(0, 0), known_p2: pt(100, 0),
      front_width_px: 100, front_height_px: 80,
      back_height_px: 60, receding_dx_px: 20,
      create_if_missing: true
    }, {} as never, {} as never)).rejects.toThrow('灭点')
  })

  it('plan_dimension_correction 兼容 snake_case 并产出防震荡 nextStep', async () => {
    const reportPath = join(root, 'dimensions.json')
    writeFileSync(reportPath, JSON.stringify({
      results: [{ id: 'storey_h', label: '层高', expected_mm: 3000, measured_mm: 3050, status: 'fail' }]
    }))
    const tool = tools().find((t) => t.name === TOOL_NAMES.PLAN_DIMENSION_CORRECTION)!
    const text = String(await tool.func({
      dimensions_json: 'dimensions.json',
      mapping: { storey_h: { component: 'Wall', param: 'height', scale: 1 } },
      current_params: { Wall: { height: 3000 } },
      rounds_used: 1,
      prev_total_deviation_mm: 20
    }, {} as never, {} as never))

    expect(text).toContain('修正计划')
    expect(text).toContain('总偏差：50.0mm')
    expect(text).toContain('nextStep')
    expect(recorded[0]).toMatchObject({ kind: 'dimension_correction', correctionCount: 1 })
  })

  it('plan_dimension_correction 报告缺测时无修正项但如实返回', async () => {
    const reportPath = join(root, 'dimensions.json')
    writeFileSync(reportPath, JSON.stringify({
      results: [{ id: 'storey_h', label: '层高', expected_mm: 3000, measured_mm: null }]
    }))
    const tool = tools().find((t) => t.name === TOOL_NAMES.PLAN_DIMENSION_CORRECTION)!
    const text = String(await tool.func({
      dimensions_json: 'dimensions.json',
      mapping: {},
      current_params: {}
    }, {} as never, {} as never))
    expect(text).toContain('0 项可自动修正')
    expect(text).toContain('1 项不可修正')
  })
})
