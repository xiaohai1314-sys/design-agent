import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createPlanTools } from '../src/runtime/tools/planTools'
import { createProjectChangeTool } from '../src/runtime/tools/projectChangeTool'
import { createAutomaticModelingTool } from '../src/runtime/tools/automaticModelingTool'
import { TOOL_NAMES } from '../src/runtime/tools/toolNames'

const skillsRoot = resolve('resources/skills')
const bundledPython = resolve('resources/runtime/python/python.exe')
const pythonExe = existsSync(bundledPython) ? bundledPython : process.platform === 'win32' ? 'python' : 'python3'
const preset = resolve('resources/presets/cad-plan-modeling-v1/seed/plan.dxf')

describe('P0 变更联动与原图独立核对', () => {
  let root = ''

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'p0-integration-'))
  })

  afterEach(() => {
    rmSync(root, { recursive: true, force: true })
  })

  it('project_change 预览、应用、回滚层高变更', async () => {
    const profilePath = join(root, '.design-agent', 'project.json')
    mkdirSync(join(root, '.design-agent', 'plans'), { recursive: true })
    mkdirSync(join(root, '.design-agent', 'report'), { recursive: true })
    writeFileSync(profilePath, JSON.stringify({
      schema: 'design-agent/project@1',
      storey_height_mm: 3000,
      storey_height_source: 'user',
      storey_height_status: 'confirmed',
      materials: [{ item: '外墙', spec: '石材' }],
      decisions: []
    }))
    const planPath = join(root, '.design-agent', 'plans', 'plan.plan.json')
    writeFileSync(planPath, JSON.stringify({
      schema: 'design-agent/plan@1',
      storey: { height: 3000 },
      walls: [{ id: 'W1', start: [0, 0], end: [6000, 0], thickness: 200, height: 3000 }],
      openings: [],
      rooms: []
    }))
    writeFileSync(join(root, '.design-agent', 'report', 'quantity.json'), '{}')
    writeFileSync(join(root, '.design-agent', 'report', 'deck.json'), '{}')

    const tool = createProjectChangeTool({ rootDir: root, profilePath, skillsRoot, pythonExe })
    const preview = String(await tool.invoke({ action: 'preview', change: { storey_height_mm: 3900 } }))
    expect(preview).toContain('影响分析')
    expect(preview).toContain('plan.plan.json')
    expect(preview).toContain('quantity.json')
    expect(JSON.parse(readFileSync(profilePath, 'utf8')).storey_height_mm).toBe(3000)

    const applied = String(await tool.invoke({ action: 'apply', change: { storey_height_mm: 3900 }, version_id: 'v_tool' }))
    expect(applied).toContain('已应用设计变更')
    expect(applied).toContain('v_tool')
    expect(JSON.parse(readFileSync(profilePath, 'utf8')).storey_height_mm).toBe(3900)
    expect(JSON.parse(readFileSync(planPath, 'utf8')).storey.height).toBe(3900)

    const rolled = String(await tool.invoke({ action: 'rollback', version_id: 'v_tool' }))
    expect(rolled).toContain('已回滚')
    expect(JSON.parse(readFileSync(profilePath, 'utf8')).storey_height_mm).toBe(3000)
    expect(JSON.parse(readFileSync(planPath, 'utf8')).storey.height).toBe(3000)
  }, 60000)

  it('删掉一扇窗后自动建模被原图独立核对拦截', async () => {
    const planPath = join(root, '.design-agent', 'plans', 'tampered.plan.json')
    const extractTool = createPlanTools({
      rootDir: root, skillsRoot, pythonExe, allowedReadPaths: [preset]
    }).find((tool) => tool.name === TOOL_NAMES.PLAN_EXTRACT)!
    await extractTool.invoke({ file: preset, out: '.design-agent/plans/tampered.plan.json' })
    const plan = JSON.parse(readFileSync(planPath, 'utf8'))
    const windowIndex = plan.openings.findIndex((opening: any) => opening.type === 'window')
    expect(windowIndex).toBeGreaterThanOrEqual(0)
    const removed = plan.openings.splice(windowIndex, 1)[0]
    writeFileSync(planPath, JSON.stringify(plan))

    const auto = createAutomaticModelingTool({
      rootDir: root, skillsRoot, pythonExe, recordToolData: () => {}
    })
    const report = JSON.parse(String(await auto.invoke({ plan_path: '.design-agent/plans/tampered.plan.json' })))
    expect(report.readyToDeliver).toBe(false)
    expect((report.blockers as string[]).some((blocker) => blocker.includes('原图独立核对'))).toBe(true)
    expect((report.blockers as string[]).join('；')).toContain(removed.code ?? removed.id)
  }, 90000)
})
