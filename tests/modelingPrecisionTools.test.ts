import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createModelingPrecisionTools } from '../src/runtime/tools/modelingPrecisionTools'
import { TOOL_NAMES } from '../src/runtime/tools/toolNames'

describe('P1 精度闭环工具', () => {
  let root: string
  let outside: string
  const recorded: unknown[] = []

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'precision-tools-'))
    outside = mkdtempSync(join(tmpdir(), 'precision-attach-'))
    recorded.length = 0
  })
  afterEach(() => {
    rmSync(root, { recursive: true, force: true })
    rmSync(outside, { recursive: true, force: true })
  })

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
    // 防震荡触发时必须明确给出 stop，不能只含 nextStep 字样就放过
    expect(text).toContain('nextStep：stop')
    expect(recorded[0]).toMatchObject({ kind: 'dimension_correction', correctionCount: 1, nextStep: 'stop' })
  })

  it('plan_dimension_correction 总偏差只汇总 fail 项（pass 项容差抖动不计入）', async () => {
    const reportPath = join(root, 'dimensions.json')
    // 10 项 pass 各偏 3mm（容差内）+ 1 项 fail 偏 50mm → 总偏差必须是 50 而非 80
    const results = Array.from({ length: 10 }, (_, i) => ({
      id: `ok_${i}`, label: `通过项${i}`, expected_mm: 3000, measured_mm: 3003, status: 'pass'
    }))
    results.push({ id: 'bad', label: '超差项', expected_mm: 3000, measured_mm: 3050, status: 'fail' })
    writeFileSync(reportPath, JSON.stringify({ results }))
    const tool = tools().find((t) => t.name === TOOL_NAMES.PLAN_DIMENSION_CORRECTION)!
    const text = String(await tool.func({
      dimensions_json: 'dimensions.json',
      mapping: { bad: { component: 'Wall', param: 'height' } },
      current_params: { Wall: { height: 3000 } },
      rounds_used: 0
    }, {} as never, {} as never))
    expect(text).toContain('总偏差：50.0mm')
  })

  it('calibrate_perspective 已知线段 ≠ 正面宽时 scaleFront 与 localScale 数学一致', async () => {
    const ref = join(root, 'ref.png')
    writeFileSync(ref, 'png')
    const tool = tools().find((t) => t.name === TOOL_NAMES.CALIBRATE_PERSPECTIVE)!
    // 已知线段 2100mm 长 70px → localScale=30 mm/px；正面宽 400px → 等效真实宽 12000mm
    await tool.func({
      reference_image: 'ref.png',
      evidence_pack: 'evidence_pack.json',
      line_a1: pt(0, 0), line_a2: pt(100, 10),
      line_b1: pt(0, 20), line_b2: pt(100, 25),
      known_mm: 2100, known_p1: pt(0, 0), known_p2: pt(70, 0),
      front_width_px: 400, front_height_px: 80,
      back_height_px: 60, receding_dx_px: 20,
      create_if_missing: true
    }, {} as never, {} as never)
    const pack = JSON.parse(readFileSync(join(root, 'evidence_pack.json'), 'utf8'))
    expect(pack.calibration.box.scaleFrontMmPerPx).toBe(30)
    expect(pack.calibration.box.estHeightMm).toBe(80 * 30)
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

  it('allowedReadPaths 白名单里的工作区外参考图可读', async () => {
    const ref = join(outside, 'attach.png')
    writeFileSync(ref, 'png')
    const withAttach = createModelingPrecisionTools({
      rootDir: root,
      allowedReadPaths: [ref],
      recordToolData: (_id, data) => recorded.push(data)
    })
    const tool = withAttach.find((t) => t.name === TOOL_NAMES.CALIBRATE_PERSPECTIVE)!
    const text = String(await tool.func({
      reference_image: ref,
      evidence_pack: 'evidence_pack.json',
      line_a1: pt(0, 0), line_a2: pt(100, 10),
      line_b1: pt(0, 20), line_b2: pt(100, 25),
      known_mm: 3000, known_p1: pt(0, 0), known_p2: pt(100, 0),
      front_width_px: 100, front_height_px: 80,
      back_height_px: 60, receding_dx_px: 20,
      create_if_missing: true
    }, {} as never, {} as never))
    expect(text).toContain('盒体估计')
  })

  it('evidence_pack 越界（绝对路径指到工作区外）被严格拒绝', async () => {
    const ref = join(root, 'ref.png')
    writeFileSync(ref, 'png')
    const tool = tools().find((t) => t.name === TOOL_NAMES.CALIBRATE_PERSPECTIVE)!
    await expect(tool.func({
      reference_image: 'ref.png',
      evidence_pack: join(outside, 'pack.json'),
      line_a1: pt(0, 0), line_a2: pt(100, 10),
      line_b1: pt(0, 20), line_b2: pt(100, 25),
      known_mm: 3000, known_p1: pt(0, 0), known_p2: pt(100, 0),
      front_width_px: 100, front_height_px: 80,
      back_height_px: 60, receding_dx_px: 20,
      create_if_missing: true
    }, {} as never, {} as never)).rejects.toThrow()
    expect(existsSync(join(outside, 'pack.json'))).toBe(false)
  })

  it('两点透视入参走闭式定标路径：返回相机脚本并写回 twoPoint 字段', async () => {
    const ref = join(root, 'ref2.png')
    writeFileSync(ref, 'png')
    const tool = tools().find((t) => t.name === TOOL_NAMES.CALIBRATE_PERSPECTIVE)!
    // 合成两点场景（内联投影：f=1000px、W=2000、H=1500、偏航 25°、视高 1600）
    const yaw = (25 * Math.PI) / 180
    const f = 1000
    const w = 2000
    const h = 1500
    const R: number[][] = [
      [Math.cos(yaw), 0, -Math.sin(yaw)],
      [0, 1, 0],
      [Math.sin(yaw), 0, Math.cos(yaw)]
    ]
    const FW = [R[2][0], R[2][1], R[2][2]]
    const CAM = [-FW[0] * 8000, 1600, -FW[2] * 8000]
    const proj = (q: number[]): { x: number; y: number } => {
      const ww = [q[0] - CAM[0], q[1] - CAM[1], q[2] - CAM[2]]
      const xc = R[0][0] * ww[0] + R[0][1] * ww[1] + R[0][2] * ww[2]
      const yc = R[1][0] * ww[0] + R[1][1] * ww[1] + R[1][2] * ww[2]
      const zc = R[2][0] * ww[0] + R[2][1] * ww[1] + R[2][2] * ww[2]
      return { x: (f * xc) / zc + w / 2, y: h / 2 - (f * yc) / zc }
    }
    const line = (p: number[], v: number[]) => {
      const s = 6000 / Math.hypot(v[0], v[1], v[2])
      return { a: proj([p[0] - v[0] * s, p[1] - v[1] * s, p[2] - v[2] * s]), b: proj([p[0] + v[0] * s, p[1] + v[1] * s, p[2] + v[2] * s]) }
    }
    const text = String(await tool.func({
      reference_image: 'ref2.png',
      evidence_pack: 'evidence_pack2.json',
      image_width: w,
      image_height: h,
      line_a1: line([0, 0, 0], [1, 0, 0]).a, line_a2: line([0, 0, 0], [1, 0, 0]).b,
      line_b1: line([0, 0, 3000], [1, 0, 0]).a, line_b2: line([0, 0, 3000], [1, 0, 0]).b,
      line_y1a: line([0, 0, 0], [0, 0, 1]).a, line_y1b: line([0, 0, 0], [0, 0, 1]).b,
      line_y2a: line([3000, 0, 0], [0, 0, 1]).a, line_y2b: line([3000, 0, 0], [0, 0, 1]).b,
      vertical_segments: [
        { a: proj([0, 0, 0]), b: proj([0, 3000, 0]) },
        { a: proj([1500, 0, 0]), b: proj([1500, 3000, 0]) }
      ],
      known_mm: 3000, known_p1: proj([-1500, 0, 0]), known_p2: proj([1500, 0, 0]),
      create_if_missing: true
    }, {} as never, {} as never))
    expect(text).toContain('两点透视定标已写入')
    expect(text).toContain('Blender Python')
    expect(text).toContain('focal_length')
    const pack = JSON.parse(readFileSync(join(root, 'evidence_pack2.json'), 'utf8'))
    expect(pack.calibration.twoPoint.mode).toBe('closed-form')
    expect(pack.calibration.twoPoint.f35Mm).toBeCloseTo((36 * f) / w, 1)
    expect(recorded[recorded.length - 1]).toMatchObject({ kind: 'perspective_calibration', mode: 'closed-form' })
  })

  it('入参不全时明确报错（既非两点也非一点）', async () => {
    const ref = join(root, 'ref3.png')
    writeFileSync(ref, 'png')
    const tool = tools().find((t) => t.name === TOOL_NAMES.CALIBRATE_PERSPECTIVE)!
    await expect(tool.func({
      reference_image: 'ref3.png',
      evidence_pack: 'pack3.json',
      known_mm: 3000, known_p1: pt(0, 0), known_p2: pt(100, 0),
      create_if_missing: true
    }, {} as never, {} as never)).rejects.toThrow('入参不全')
  })
})

describe('ask_perspective_calibration 中断工具', () => {
  let root: string
  const recorded: unknown[] = []
  const line = (ax: number, ay: number, bx: number, by: number) => ({ a: { x: ax, y: ay }, b: { x: bx, y: by } })

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'ask-calib-'))
    writeFileSync(join(root, 'ref.png'), 'png')
    recorded.length = 0
  })
  afterEach(() => {
    rmSync(root, { recursive: true, force: true })
  })

  const build = (answer?: unknown) =>
    createModelingPrecisionTools({
      rootDir: root,
      recordToolData: (_id, data) => recorded.push(data),
      ...(answer
        ? { waitForPerspectiveCalibration: async () => answer as never }
        : {})
    })

  it('未注入中断能力时不注册该工具（避免工具存在但点了没反应）', () => {
    expect(build().some((t) => t.name === TOOL_NAMES.ASK_PERSPECTIVE_CALIBRATION)).toBe(false)
  })

  it('确认后把线映射成 calibrate_perspective 的入参名', async () => {
    const tool = build({
      action: 'confirm',
      lines: {
        x1: line(0, 0, 100, 0),
        x2: line(0, 20, 100, 20),
        y1: line(0, 0, 0, 100),
        y2: line(20, 0, 20, 100),
        known: line(0, 0, 50, 0),
        verticalSegments: [line(0, 0, 0, 100)]
      },
      knownMm: 3000,
      imageWidth: 800,
      imageHeight: 600
    }).find((t) => t.name === TOOL_NAMES.ASK_PERSPECTIVE_CALIBRATION)!

    const text = String(await tool.func(
      { reference_image: 'ref.png', hint: '请沿屋檐和窗台各拖一条 X 方向线' },
      {} as never,
      {} as never
    ))
    expect(text).toContain('已完成四点透视标定')
    expect(text).toContain('"line_a1":{"x":0,"y":0}')
    expect(text).toContain('"line_b1":{"x":0,"y":20}')
    expect(text).toContain('"known_mm":3000')
    expect(text).toContain('"image_width":800')
    expect(recorded[0]).toMatchObject({ kind: 'ask_perspective_calibration', result: 'confirmed', knownMm: 3000 })
  })

  it('取消时如实告知，不伪造标定结果', async () => {
    const tool = build({ action: 'cancel' }).find(
      (t) => t.name === TOOL_NAMES.ASK_PERSPECTIVE_CALIBRATION
    )!
    const text = String(await tool.func(
      { reference_image: 'ref.png', hint: 'h' },
      {} as never,
      {} as never
    ))
    expect(text).toContain('取消了透视标定')
    expect(recorded[0]).toMatchObject({ kind: 'ask_perspective_calibration', result: 'cancelled' })
  })

  it('参考图不存在时报错，不弹空标定器', async () => {
    const tool = build({ action: 'cancel' }).find(
      (t) => t.name === TOOL_NAMES.ASK_PERSPECTIVE_CALIBRATION
    )!
    await expect(
      tool.func({ reference_image: 'nope.png', hint: 'h' }, {} as never, {} as never)
    ).rejects.toThrow('参考图不存在')
  })
})
