import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createModelingGateTool } from '../src/runtime/tools/modelingGateTool'

describe('modelingGateTool 轮次持久化', () => {
  let root: string
  let jobDir: string

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'gate-tool-'))
    jobDir = join(root, 'job')
  })

  afterEach(() => rmSync(root, { recursive: true, force: true }))

  const SOURCE = 'dimension_source.json'
  const EVIDENCE = 'evidence_pack.json'
  const gatePath = () => join(jobDir, 'modeling/gate.json')
  const gateState = () => JSON.parse(readFileSync(gatePath(), 'utf8'))

  it('没有旧 gate.json 时 visual_round 也会落盘', async () => {
    const tool = createModelingGateTool({ rootDir: root, recordToolData: () => {} })
    await tool.func({ job_dir: jobDir, visual_round: true }, {} as never, {} as never)

    expect(gateState().visualRounds).toBe(1)
    expect(gateState().correctionRounds).toBe(0)
  })

  it('correction_round 同样落盘，无旧文件也能计数', async () => {
    const tool = createModelingGateTool({ rootDir: root, recordToolData: () => {} })
    await tool.func({ job_dir: jobDir, correction_round: true }, {} as never, {} as never)

    expect(gateState().correctionRounds).toBe(1)
  })

  it('refresh 时源文件被删会清空旧状态，不残留上一轮收敛/pass', async () => {
    mkdirSync(join(jobDir, 'modeling'), { recursive: true })
    writeFileSync(gatePath(), JSON.stringify({
      schema: 'design-agent/modeling-gate@1',
      visualRounds: 1,
      correctionRounds: 0,
      blockers: [],
      warnings: [],
      readyToDeliver: true,
      dimensionSourcePath: join(jobDir, SOURCE),
      evidencePackPath: join(jobDir, EVIDENCE),
      visualSummary: { total: 1, openHigh: 0, openMedium: 0, fixed: 1, converged: true },
      dimensionResults: [{ id: 'h', label: '层高', expectedMm: 3000, measuredMm: 3000, deviationMm: 0, toleranceMm: 10, status: 'pass' }]
    }))
    // 源文件都已不存在
    const tool = createModelingGateTool({ rootDir: root, recordToolData: () => {} })
    const text = String(await tool.func({ job_dir: jobDir, refresh: true }, {} as never, {} as never))

    expect(gateState().dimensionResults).toEqual([])
    expect(gateState().dimensionSourcePath).toBeUndefined()
    expect(text).toContain('缺 dimension_source.json')
    expect(text).toContain('缺视觉验收差异清单')
  })

  it('依据包已登记但本轮无法校验 → blocker 而非 warning 放行', async () => {
    mkdirSync(join(jobDir, 'modeling'), { recursive: true })
    writeFileSync(gatePath(), JSON.stringify({
      schema: 'design-agent/modeling-gate@1',
      visualRounds: 0, correctionRounds: 0, blockers: [], warnings: [], readyToDeliver: true,
      evidencePackPath: join(jobDir, 'evidence_pack.json'),
    }))
    // 登记了依据包路径但不调用 refresh 载入：本轮无法校验，必须 blocker
    const recorded: Array<{ blockers: string[] }> = []
    const tool = createModelingGateTool({
      rootDir: root,
      recordToolData: (_id: string, data: unknown) => recorded.push(data as { blockers: string[] })
    })
    await tool.func({ job_dir: jobDir }, {} as never, { configurable: { toolCallId: 'gate-evidence-test' } } as never)
    expect(recorded).toHaveLength(1)
    expect(recorded[0].blockers.some((b) => b.includes('依据包已登记'))).toBe(true)
    expect(gateState().readyToDeliver).toBe(false)
  })

  it('dimensions.json 内容非法时清空旧 dimensionResults，不残留上一轮 pass', async () => {
    // 先写一份有 pass 结果的 gate
    mkdirSync(join(jobDir, 'modeling'), { recursive: true })
    writeFileSync(gatePath(), JSON.stringify({
      schema: 'design-agent/modeling-gate@1',
      visualRounds: 0,
      correctionRounds: 0,
      blockers: [],
      warnings: [],
      readyToDeliver: true,
      dimensionResults: [{ id: 'h', label: '层高', expectedMm: 3000, measuredMm: 3000, deviationMm: 0, toleranceMm: 10, status: 'pass' }]
    }))
    // 宿主报告存在但条目全非法
    mkdirSync(join(jobDir, 'acceptance'), { recursive: true })
    writeFileSync(join(jobDir, 'acceptance/dimensions.json'), JSON.stringify({ results: [{ foo: 'bar' }] }))

    const tool = createModelingGateTool({ rootDir: root, recordToolData: () => {} })
    const text = String(await tool.func({ job_dir: jobDir, refresh: true }, {} as never, {} as never))

    expect(gateState().dimensionResults).toEqual([])
    expect(text).toMatch(/尺寸断言(未通过|结果)/)
  })
})

describe('geometry_lint 工具层集成', () => {
  let root: string
  let jobDir: string

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'gate-lint-'))
    jobDir = join(root, 'job')
  })

  afterEach(() => rmSync(root, { recursive: true, force: true }))

  const LINT_DIR = 'geometry'
  const lintPath = () => join(jobDir, 'geometry/geometry_lint.json')
  const gatePath = () => join(jobDir, 'modeling/gate.json')
  const gateState = () => JSON.parse(readFileSync(gatePath(), 'utf8'))

  /** 闸门全部其余条件就绪的最小任务包 */
  function seedReadyJob() {
    mkdirSync(join(jobDir, 'modeling'), { recursive: true })
    mkdirSync(join(jobDir, 'acceptance'), { recursive: true })
    writeFileSync(join(jobDir, 'dimension_source.json'), JSON.stringify({
      schema: 'design-agent/dimension-source@1',
      knownDimensions: [{ label: '层高', mm: 3000 }]
    }))
    writeFileSync(join(jobDir, 'evidence_pack.json'), JSON.stringify({
      schema: 'design-agent/evidence-pack@1',
      sourceImage: 'ref/source.png',
      calibration: { knownDimensions: [{ label: '门高', mm: 2100 }] },
      depthSkippedReason: '未配置深度渠道',
      supplementaryViews: [],
      createdAt: '2026-01-01T00:00:00.000Z'
    }))
    writeFileSync(join(jobDir, 'acceptance/diffs.json'), JSON.stringify([
      { id: 'D1', part: '南立面', kind: 'misaligned', severity: 'high', note: '已修正', status: 'fixed' }
    ]))
    writeFileSync(join(jobDir, 'acceptance/dimensions.json'), JSON.stringify({
      results: [{ id: 'h', label: '层高', expected_mm: 3000, measured_mm: 3000, deviation_mm: 0, tolerance_mm: 10, status: 'pass' }]
    }))
  }

  it('按源文件核对每项尺寸，漏测、更改期望或放宽容差均不能通过', async () => {
    seedReadyJob()
    const tool = createModelingGateTool({ rootDir: root, recordToolData: () => {} })
    const dimensions = [
      { id: 'h', label: '层高', expectedMm: 3000, provenance: 'given' },
      { id: 'w', label: '墙厚', expectedMm: 200, toleranceMm: 2, provenance: 'given' }
    ]
    writeFileSync(join(jobDir, 'dimension_source.json'), JSON.stringify({
      schema: 'design-agent/dimension-source@1', dimensions
    }))
    const check = async () => String(await tool.invoke({ job_dir: jobDir, refresh: true }))
    expect(await check()).toContain('缺测：w')
    const save = (expected_mm: number, measured_mm: number) =>
      writeFileSync(join(jobDir, 'acceptance/dimensions.json'), JSON.stringify({ results: [
        { id: 'h', expected_mm: 3000, measured_mm: 3000 },
        { id: 'w', expected_mm, measured_mm, tolerance_mm: 100, status: 'pass' }
      ] }))
    save(250, 250)
    expect(await check()).toContain('期望值不符')
    save(200, 203)
    expect(await check()).toContain('超过源数据容差')
    save(200, 202)
    expect(await check()).toContain('通过，可交付')
  })

  it('干净 geometry_lint.json 时不阻断，路径登记进 gate.json', async () => {
    seedReadyJob()
    mkdirSync(join(jobDir, LINT_DIR), { recursive: true })
    writeFileSync(lintPath(), JSON.stringify({ schema: 'design-agent/geometry-lint@1', passed: true, issues: [], issue_count: 0 }))
    const tool = createModelingGateTool({ rootDir: root, recordToolData: () => {} })
    const text = String(await tool.func({ job_dir: jobDir, refresh: true }, {} as never, {} as never))
    expect(gateState().geometryLintPath).toBe(lintPath())
    expect(text).not.toContain('几何体检未通过')
  })

  it('high 级 issue 阻断交付（不信任宿主自报 passed）', async () => {
    seedReadyJob()
    mkdirSync(join(jobDir, LINT_DIR), { recursive: true })
    writeFileSync(lintPath(), JSON.stringify({
      schema: 'design-agent/geometry-lint@1', passed: true,
      issues: [{ kind: 'clash', severity: 'high', pair: 'stair/wall', overlap_mm3: 120000000 }],
      issue_count: 1
    }))
    const tool = createModelingGateTool({ rootDir: root, recordToolData: () => {} })
    const text = String(await tool.func({ job_dir: jobDir, refresh: true }, {} as never, {} as never))
    expect(text).toContain('几何体检未通过')
    expect(gateState().readyToDeliver).toBe(false)
  })

  it('refresh 后仍要求已登记的几何体检，删除报告不能绕过验收', async () => {
    seedReadyJob()
    mkdirSync(join(jobDir, LINT_DIR), { recursive: true })
    writeFileSync(lintPath(), JSON.stringify({ passed: true, issues: [] }))
    const tool = createModelingGateTool({ rootDir: root, recordToolData: () => {} })
    await tool.func({ job_dir: jobDir, refresh: true }, {} as never, {} as never)
    expect(gateState().geometryLintPath).toBe(lintPath())
    rmSync(lintPath())
    await tool.func({ job_dir: jobDir, refresh: true }, {} as never, {} as never)
    expect(gateState().readyToDeliver).toBe(false)
    expect(gateState().blockers.join()).toContain('geometry_lint')
  })

  it('损坏 JSON 不崩工具，转成 blocker', async () => {
    seedReadyJob()
    mkdirSync(join(jobDir, LINT_DIR), { recursive: true })
    writeFileSync(lintPath(), '{ this is not json !!!')
    const tool = createModelingGateTool({ rootDir: root, recordToolData: () => {} })
    const text = String(await tool.func({ job_dir: jobDir, refresh: true }, {} as never, {} as never))
    expect(text).toContain('geometry_lint 已登记但未在本轮校验内容')
    expect(gateState().readyToDeliver).toBe(false)
  })

  it('medium 级 issue 进 warnings 不阻断', async () => {
    seedReadyJob()
    mkdirSync(join(jobDir, LINT_DIR), { recursive: true })
    writeFileSync(lintPath(), JSON.stringify({
      issues: [{ kind: 'column_offset', severity: 'medium', column: 'C1', offset_mm: 30 }],
      issue_count: 1
    }))
    const tool = createModelingGateTool({ rootDir: root, recordToolData: () => {} })
    const text = String(await tool.func({ job_dir: jobDir, refresh: true }, {} as never, {} as never))
    expect(text).not.toContain('几何体检未通过')
    expect(text).toContain('几何体检提醒')
  })

  it('损坏报告 {} 不假通过，按缺内容阻断', async () => {
    seedReadyJob()
    mkdirSync(join(jobDir, LINT_DIR), { recursive: true })
    writeFileSync(lintPath(), JSON.stringify({}))
    const tool = createModelingGateTool({ rootDir: root, recordToolData: () => {} })
    const text = String(await tool.func({ job_dir: jobDir, refresh: true }, {} as never, {} as never))
    expect(text).toContain('geometry_lint 已登记但未在本轮校验内容')
  })

  it('损坏 evidence_pack.json / diffs.json 不崩工具，如实报 blocker', async () => {
    seedReadyJob()
    writeFileSync(join(jobDir, 'evidence_pack.json'), '{ broken json !!!')
    writeFileSync(join(jobDir, 'acceptance/diffs.json'), '[not an array')
    const tool = createModelingGateTool({ rootDir: root, recordToolData: () => {} })
    const text = String(await tool.func({ job_dir: jobDir, refresh: true }, {} as never, {} as never))
    expect(text).toContain('建模闸门：未通过')
    expect(gateState().readyToDeliver).toBe(false)
  })

  it('仅 evidence_pack.json 损坏：保留登记路径报 blocker，不得静默放行', async () => {
    // 曾把损坏 JSON 清空路径 → 依据包「登记了才阻断」分支全跳过 → readyToDeliver 变 true
    seedReadyJob()
    writeFileSync(join(jobDir, 'evidence_pack.json'), '{ broken json !!!')
    const tool = createModelingGateTool({ rootDir: root, recordToolData: () => {} })
    const text = String(await tool.func({ job_dir: jobDir, refresh: true }, {} as never, {} as never))
    expect(text).toContain('依据包已登记但未在本轮校验内容')
    expect(gateState().readyToDeliver).toBe(false)
    expect(gateState().evidencePackPath).toBe(join(jobDir, 'evidence_pack.json'))
  })

  it('旧 gate.json 登记的 evidence_pack 路径损坏时同样阻断（非 refresh 路径）', async () => {
    seedReadyJob()
    writeFileSync(join(jobDir, 'modeling/gate.json'), JSON.stringify({
      schema: 'design-agent/modeling-gate@1',
      visualRounds: 1, correctionRounds: 0, blockers: [], warnings: [], readyToDeliver: true,
      evidencePackPath: join(jobDir, 'evidence_pack.json'),
      visualSummary: { total: 1, openHigh: 0, openMedium: 0, fixed: 1, converged: true },
      dimensionResults: [{ id: 'h', label: '层高', expectedMm: 3000, measuredMm: 3000, deviationMm: 0, toleranceMm: 10, status: 'pass' }]
    }))
    writeFileSync(join(jobDir, 'evidence_pack.json'), '{ broken !!!')
    const tool = createModelingGateTool({ rootDir: root, recordToolData: () => {} })
    const text = String(await tool.func({ job_dir: jobDir }, {} as never, {} as never))
    expect(text).toContain('依据包已登记但未在本轮校验内容')
    expect(gateState().readyToDeliver).toBe(false)
  })

  it('diffs.json 是合法 JSON 但非数组时不 TypeError，按缺视觉清单阻断', async () => {
    seedReadyJob()
    writeFileSync(join(jobDir, 'acceptance/diffs.json'), JSON.stringify({ oops: true }))
    const tool = createModelingGateTool({ rootDir: root, recordToolData: () => {} })
    const text = String(await tool.func({ job_dir: jobDir, refresh: true }, {} as never, {} as never))
    expect(text).toContain('缺视觉验收差异清单')
    expect(gateState().readyToDeliver).toBe(false)
  })

  it('diffs.json 数组内条目缺少字段（如 [{}]）不得判为已收敛', async () => {
    seedReadyJob()
    writeFileSync(join(jobDir, 'acceptance/diffs.json'), JSON.stringify([{}]))
    const tool = createModelingGateTool({ rootDir: root, recordToolData: () => {} })
    const text = String(await tool.func({ job_dir: jobDir, refresh: true }, {} as never, {} as never))
    expect(text).toContain('缺视觉验收差异清单')
    expect(gateState().readyToDeliver).toBe(false)

    // 合法条目与空对象混写同样整体判非法
    writeFileSync(
      join(jobDir, 'acceptance/diffs.json'),
      JSON.stringify([
        { id: 'D1', part: '南立面', kind: 'misaligned', severity: 'high', note: '已修正', status: 'fixed' },
        {}
      ])
    )
    const text2 = String(await tool.func({ job_dir: jobDir, refresh: true }, {} as never, {} as never))
    expect(text2).toContain('缺视觉验收差异清单')
    expect(gateState().readyToDeliver).toBe(false)
  })

  it('普通检查（非 refresh）在 diffs.json 刷新后被改坏时不得沿用旧收敛结果', async () => {
    seedReadyJob()
    const tool = createModelingGateTool({ rootDir: root, recordToolData: () => {} })
    const first = String(await tool.func({ job_dir: jobDir, refresh: true }, {} as never, {} as never))
    expect(first).toContain('建模闸门：通过')
    expect(gateState().readyToDeliver).toBe(true)

    // 刷新后把 diffs.json 改坏，再走普通检查
    writeFileSync(join(jobDir, 'acceptance/diffs.json'), JSON.stringify([{}]))
    const text = String(await tool.func({ job_dir: jobDir }, {} as never, {} as never))
    expect(text).toContain('缺视觉验收差异清单')
    expect(gateState().readyToDeliver).toBe(false)

    // 文件被删除同样必须立即报缺，不能残留旧收敛状态
    seedReadyJob()
    await tool.func({ job_dir: jobDir, refresh: true }, {} as never, {} as never)
    rmSync(join(jobDir, 'acceptance/diffs.json'))
    const deletedText = String(await tool.func({ job_dir: jobDir }, {} as never, {} as never))
    expect(deletedText).toContain('缺视觉验收差异清单')
    expect(gateState().readyToDeliver).toBe(false)
  })

  it('普通检查在 dimensions.json / dimension_source.json 刷新后被改坏时同样阻断', async () => {
    seedReadyJob()
    const tool = createModelingGateTool({ rootDir: root, recordToolData: () => {} })
    await tool.func({ job_dir: jobDir, refresh: true }, {} as never, {} as never)
    expect(gateState().readyToDeliver).toBe(true)

    writeFileSync(
      join(jobDir, 'acceptance/dimensions.json'),
      JSON.stringify({ results: [{ foo: 'bar' }] })
    )
    const dimText = String(await tool.func({ job_dir: jobDir }, {} as never, {} as never))
    expect(dimText).toMatch(/尺寸断言(未通过|结果)/)
    expect(gateState().readyToDeliver).toBe(false)

    seedReadyJob()
    await tool.func({ job_dir: jobDir, refresh: true }, {} as never, {} as never)
    writeFileSync(join(jobDir, 'dimension_source.json'), '{ broken json')
    const sourceText = String(await tool.func({ job_dir: jobDir }, {} as never, {} as never))
    expect(sourceText).toContain('缺 dimension_source.json')
    expect(gateState().readyToDeliver).toBe(false)
  })
})
