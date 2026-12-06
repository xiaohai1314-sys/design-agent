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

  it('依据包登记路径存在但 refresh 后文件被删 → blocker 而非 warning 放行', async () => {
    mkdirSync(join(jobDir, 'modeling'), { recursive: true })
    writeFileSync(gatePath(), JSON.stringify({
      schema: 'design-agent/modeling-gate@1',
      visualRounds: 0, correctionRounds: 0, blockers: [], warnings: [], readyToDeliver: true,
      evidencePackPath: join(jobDir, 'evidence_pack.json'),
    }))
    // 文件存在但内容缺 sourceImage：refresh 会载入内容，这里验证的是「登记但无法校验」场景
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
