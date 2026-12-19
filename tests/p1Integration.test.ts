import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createP1PlanTools } from '../src/runtime/tools/p1PlanTools'
import { createPlanTools } from '../src/runtime/tools/planTools'
import { createProjectDeliveryTool } from '../src/runtime/tools/projectDeliveryTool'
import { createProjectRulesTool } from '../src/runtime/tools/projectRulesTool'
import { TOOL_NAMES } from '../src/runtime/tools/toolNames'
import {
  loadEffectiveRulesText,
  loadRules,
  rulesPathForProfile
} from '../src/runtime/projectRules'

const skillsRoot = resolve('resources/skills')
const bundledPython = resolve('resources/runtime/python/python.exe')
const pythonExe = existsSync(bundledPython) ? bundledPython : process.platform === 'win32' ? 'python' : 'python3'

function bedroomPlan(): Record<string, any> {
  return {
    schema: 'design-agent/plan@1',
    bounds: { width: 4000, depth: 3000 },
    storey: { height: 2800, height_source: 'plan', height_status: 'confirmed' },
    walls: [
      { id: 'W1', start: [0, 0], end: [4000, 0], thickness: 200, height: 2800 },
      { id: 'W2', start: [4000, 0], end: [4000, 3000], thickness: 200, height: 2800 },
      { id: 'W3', start: [4000, 3000], end: [0, 3000], thickness: 200, height: 2800 },
      { id: 'W4', start: [0, 3000], end: [0, 0], thickness: 200, height: 2800 }
    ],
    openings: [],
    rooms: [
      { id: 'R1', name: '主卧', area_m2: 12, polygon: [[0, 0], [4000, 0], [4000, 3000], [0, 3000]] },
      { id: 'R2', name: '书房', area_m2: 1, polygon: [[0, 0], [1000, 0], [1000, 1000], [0, 1000]] }
    ]
  }
}

describe('P1 长期记忆、多方案、限额、碰撞、客户意见与交付中心', () => {
  let root = ''

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'p1-integration-'))
  })

  afterEach(() => {
    rmSync(root, { recursive: true, force: true })
  })

  it('project_rules 带作用域、预览、停用与撤销，客户规则可复用但不跨客户项目生效', async () => {
    const previousGlobal = process.env.DESIGN_AGENT_GLOBAL_RULES
    const globalRules = join(root, 'global-rules.json')
    process.env.DESIGN_AGENT_GLOBAL_RULES = globalRules
    try {
      const profileA = join(root, 'proj-a', '.design-agent', 'project.json')
      const profileB = join(root, 'proj-b', '.design-agent', 'project.json')
      mkdirSync(join(root, 'proj-a', '.design-agent'), { recursive: true })
      mkdirSync(join(root, 'proj-b', '.design-agent'), { recursive: true })
      writeFileSync(profileA, JSON.stringify({ schema: 'design-agent/project@1', client_id: 'client-A', name: '项目A' }))
      writeFileSync(profileB, JSON.stringify({ schema: 'design-agent/project@1', client_id: 'client-B', name: '项目B' }))
      const tool = createProjectRulesTool({ profilePath: profileA })

      const preview = String(await tool.invoke({ action: 'preview', text: '外墙采用石材', scope: 'project' }))
      expect(preview).toContain('尚未写入')
      expect(preview).toContain('是否会在当前项目生效：是')
      expect(existsSync(rulesPathForProfile(profileA))).toBe(false)

      const added = String(await tool.invoke({ action: 'add', text: '外墙采用石材', scope: 'project' }))
      expect(added).toContain('R1')
      expect(added).toContain('已写入规则')
      const dup = String(await tool.invoke({ action: 'add', text: '外墙采用石材', scope: 'project' }))
      expect(dup).toContain('未重复写入')

      const clientRule = String(await tool.invoke({ action: 'add', text: '客厅偏好暖色木饰面', scope: 'client' }))
      expect(clientRule).toContain('R2')
      expect(clientRule).toContain('client-A')
      expect(existsSync(globalRules)).toBe(true)
      expect(loadEffectiveRulesText(profileA)).toContain('客厅偏好暖色木饰面')

      // 同客户的新项目：客户规则可复用；项目规则不串项目
      const profileA2 = join(root, 'proj-a2', '.design-agent', 'project.json')
      mkdirSync(join(root, 'proj-a2', '.design-agent'), { recursive: true })
      writeFileSync(profileA2, JSON.stringify({ schema: 'design-agent/project@1', client_id: 'client-A', name: '项目A2' }))
      const effectiveA2 = loadEffectiveRulesText(profileA2)
      expect(effectiveA2).toContain('客厅偏好暖色木饰面')
      expect(effectiveA2).not.toContain('外墙采用石材')

      // 另一个客户的项目：客户 A 的规则不得加载
      const effectiveB = loadEffectiveRulesText(profileB)
      expect(effectiveB).not.toContain('客厅偏好暖色木饰面')
      expect(effectiveB).not.toContain('外墙采用石材')
      const mismatchPreview = String(await tool.invoke({ action: 'preview', text: '只服务客户A', scope: 'client', client_id: 'client-B' }))
      expect(mismatchPreview).toContain('不会在当前项目生效')

      const listed = String(await tool.invoke({ action: 'list' }))
      expect(listed).toContain('当前生效')
      const disabled = String(await tool.invoke({ action: 'disable', id: 'R1' }))
      expect(disabled).toContain('已停用')
      expect(loadEffectiveRulesText(profileA)).not.toContain('外墙采用石材')
      await tool.invoke({ action: 'enable', id: 'R1' })
      expect(loadEffectiveRulesText(profileA)).toContain('外墙采用石材')
      const revoked = String(await tool.invoke({ action: 'revoke', id: 'R2' }))
      expect(revoked).toContain('已撤销并删除')
      expect(loadRules(profileA).rules.some((rule) => rule.id === 'R2')).toBe(false)
      expect(loadEffectiveRulesText(profileA2)).not.toContain('客厅偏好暖色木饰面')
    } finally {
      if (previousGlobal === undefined) delete process.env.DESIGN_AGENT_GLOBAL_RULES
      else process.env.DESIGN_AGENT_GLOBAL_RULES = previousGlobal
    }
  })

  it('plan_budget 超预算给替代项，缺价不得宣称满足预算', async () => {
    const planPath = join(root, 'plan.json')
    writeFileSync(planPath, JSON.stringify(bedroomPlan()))
    const pricesPath = join(root, 'prices.json')
    writeFileSync(pricesPath, JSON.stringify({
      currency: 'CNY',
      items: [{ category: '地面', code: 'F01', name: '木地板', basis: 'floor_area_all', waste: 0, price: 100 }]
    }))
    const alternativesPath = join(root, 'alternatives.json')
    writeFileSync(alternativesPath, JSON.stringify({
      items: [{ id: 'A1', name: '强化复合地板', code: 'F01', price: 80, waste: 0, impact: '脚感略降，耐磨满足家用' }]
    }))
    const tool = createP1PlanTools({ rootDir: root, skillsRoot, pythonExe, projectProfileFile: join(root, 'missing-project.json') })
      .find((item) => item.name === TOOL_NAMES.PLAN_BUDGET)!

    const over = String(await tool.invoke({ plan: 'plan.json', prices: 'prices.json', alternatives: 'alternatives.json', budget: 1000 }))
    expect(over).toContain('over_budget')
    expect(over).toContain('推荐替代项')
    expect(over).toContain('强化复合地板')
    expect(over).toContain('耐磨满足家用')
    expect(over).toContain('节省')

    const ok = String(await tool.invoke({ plan: 'plan.json', prices: 'prices.json', budget: 2000 }))
    expect(ok).toContain('satisfied')

    const zeroPath = join(root, 'zero-prices.json')
    writeFileSync(zeroPath, JSON.stringify({
      items: [{ code: 'F01', name: '木地板', basis: 'floor_area_all', price: 0 }]
    }))
    const incomplete = String(await tool.invoke({ plan: 'plan.json', prices: 'zero-prices.json', budget: 999999 }))
    expect(incomplete).toContain('incomplete')
    expect(incomplete).toContain('不能判定满足预算')
  }, 60000)

  it('plan_schemes 自动生成候选、先查硬约束再排序并给出淘汰原因', async () => {
    const planPath = join(root, 'base.plan.json')
    writeFileSync(planPath, JSON.stringify(bedroomPlan()))
    const briefPath = join(root, 'brief.json')
    writeFileSync(briefPath, JSON.stringify({
      schema: 'design-agent/scheme-brief@1',
      name: '主卧方案比选',
      constraints: {
        min_area_m2: 10, max_area_m2: 20, required_functions: ['卧室'], min_rooms: 1,
        storey_height_mm: 2800, budget_max: 2000
      },
      objectives: { area_fit: 0.3, cost: 0.4, function_match: 0.2, room_count: 0.1 },
      variants: [
        { id: 'A', name: '标准卧室', overrides: { room_functions: { R1: '卧室' } } },
        { id: 'B', name: '改成书房', overrides: { room_functions: { R1: '书房', R2: '书房' } } }
      ],
      prices: {
        currency: 'CNY',
        items: [{ category: '地面', code: 'F01', name: '木地板', basis: 'floor_area_all', price: 100 }]
      }
    }))
    const tool = createP1PlanTools({ rootDir: root, skillsRoot, pythonExe, projectProfileFile: join(root, 'project.json') })
      .find((item) => item.name === TOOL_NAMES.PLAN_SCHEMES)!
    const output = String(await tool.invoke({ brief: 'brief.json', base_plan: 'base.plan.json' }))
    expect(output).toContain('多方案评估')
    expect(output).toContain('推荐方案：A 标准卧室')
    expect(output).toContain('淘汰方案及原因')
    expect(output).toContain('缺少必需功能')
    expect(existsSync(join(root, '.design-agent', 'plans', 'schemes', 'A.plan.json'))).toBe(true)
    expect(existsSync(join(root, '.design-agent', 'plans', 'schemes', 'B.plan.json'))).toBe(true)
    const report = JSON.parse(readFileSync(join(root, '.design-agent', 'report', 'scheme-evaluation.json'), 'utf8'))
    expect(report.schema).toBe('design-agent/scheme-evaluation@1')
    expect(report.ranking).toEqual(['A'])
    expect(report.eliminated[0].reasons.join('；')).toContain('缺少必需功能')
  }, 60000)

  it('plan_clash 输出构件/楼层/坐标/视图并复检区分新增、仍存在与已消除', async () => {
    const model = (ductY: number) => ({
      schema: 'design-agent/clash-model@1',
      levels: [{ id: '1F', elevation_mm: 0 }],
      components: [
        { id: 'B-101', discipline: 'structure', kind: 'beam', level: '1F',
          box: { min_x: 0, min_y: 0, min_z: 2400, max_x: 6000, max_y: 300, max_z: 2900 } },
        { id: 'D-201', discipline: 'hvac', kind: 'duct', level: '1F',
          box: { min_x: 1000, min_y: ductY, min_z: 2500, max_x: 3000, max_y: ductY + 300, max_z: 2800 } },
        { id: 'P-301', discipline: 'plumbing', kind: 'pipe', level: '1F',
          start: [1000, 1000, 2600], end: [5000, 1000, 2600], diameter: 100 },
        { id: 'O-401', discipline: 'architecture', kind: 'opening', level: '1F',
          box: { min_x: 3000, min_y: 900, min_z: 2500, max_x: 3800, max_y: 1200, max_z: 2800 } }
      ]
    })
    writeFileSync(join(root, 'model.json'), JSON.stringify(model(100)))
    const tool = createP1PlanTools({ rootDir: root, skillsRoot, pythonExe, projectProfileFile: join(root, 'project.json') })
      .find((item) => item.name === TOOL_NAMES.PLAN_CLASH)!
    const first = String(await tool.invoke({ model: 'model.json' }))
    expect(first).toContain('发现碰撞 2 处')
    expect(first).toContain('B-101')
    expect(first).toContain('D-201')
    expect(first).toContain('1F')
    expect(first).toContain('视图')
    const reportPath = join(root, '.design-agent', 'report', 'clash-check.json')
    expect(existsSync(reportPath)).toBe(true)
    const report = JSON.parse(readFileSync(reportPath, 'utf8'))
    expect(report.schema).toBe('design-agent/clash-check@1')
    expect(report.issues[0].view.center).toHaveLength(3)
    const glbPath = join(root, '.design-agent', 'report', 'clash-model.glb')
    expect(existsSync(glbPath)).toBe(true)
    expect(report.glb.replace(/\\/g, '/')).toBe(glbPath.replace(/\\/g, '/'))
    const glbRaw = readFileSync(glbPath)
    expect(glbRaw.subarray(0, 4).toString()).toBe('glTF')
    const glbJsonLen = glbRaw.readUInt32LE(12)
    const glbDoc = JSON.parse(glbRaw.subarray(20, 20 + glbJsonLen).toString('utf8'))
    const mepObjects = glbDoc.extras.designAgent.objects as Array<Record<string, any>>
    const beamObject = mepObjects.find((item) => item.id === 'B-101')
    expect(beamObject?.kind).toBe('mep')
    expect(beamObject?.mep_kind).toBe('beam')
    expect(beamObject?.clashes?.[0]?.pair).toBe('beam/duct')
    expect(beamObject?.clashes?.[0]?.other?.id).toBe('D-201')

    writeFileSync(join(root, 'model-moved.json'), JSON.stringify(model(2000)))
    const second = String(await tool.invoke({
      model: 'model-moved.json',
      previous: '.design-agent/report/clash-check.json'
    }))
    expect(second).toContain('复检差异')
    expect(second).toContain('新增 0')
    expect(second).toContain('仍存在 1')
    expect(second).toContain('已消除 1')
  }, 60000)

  it('client_feedback 合并重复、单列互斥要求并生成整改前后对照', async () => {
    const planPath = join(root, 'plan.json')
    writeFileSync(planPath, JSON.stringify({
      schema: 'design-agent/plan@1',
      rooms: [
        { id: 'R1', name: '客厅', area_m2: 24, polygon: [[0, 0], [6000, 0], [6000, 4000], [0, 4000]] },
        { id: 'R2', name: '主卧', area_m2: 14, polygon: [[6000, 0], [10000, 0], [10000, 3500], [6000, 3500]] }
      ]
    }))
    const tool = createP1PlanTools({ rootDir: root, skillsRoot, pythonExe, projectProfileFile: join(root, 'project.json') })
      .find((item) => item.name === TOOL_NAMES.CLIENT_FEEDBACK)!
    const output = String(await tool.invoke({
      plan: 'plan.json',
      items: [
        { source: 'chat_screenshot', text: '[客厅] 把沙发背景墙换成木饰面', file: 'chat.png' },
        { source: 'chat', text: '客厅：把沙发背景墙换成木饰面' },
        { source: 'minutes', text: '主卧：保留衣柜' },
        { source: 'minutes', text: '主卧：拆除衣柜' },
        { source: 'pdf_annotation', text: '厨房门改为推拉门', page: 4, rect: [100, 120, 300, 180] }
      ]
    }))
    expect(output).toContain('整改前后对照')
    expect(output).toContain('互斥要求')
    expect(output).toContain('已合并的重复意见')
    expect(output).toContain('需客户确认')
    const ledger = JSON.parse(readFileSync(join(root, '.design-agent', 'report', 'client-feedback.json'), 'utf8'))
    expect(ledger.schema).toBe('design-agent/client-feedback@1')
    expect(ledger.summary.merged_duplicates).toBe(1)
    expect(ledger.conflicts).toHaveLength(1)
    expect(ledger.conflicts[0].target).toBe('衣柜')
    expect(ledger.items.find((item: any) => item.source === 'pdf_annotation').source_ref.page).toBe(4)
    expect(existsSync(join(root, '.design-agent', 'report', '客户意见整改对照表.md'))).toBe(true)

    // PDF 批注直接提取：页码、矩形与定位
    const pdfPath = join(root, '客户批注.pdf')
    const makePdf = [
      'import sys',
      'from pypdf import PdfWriter',
      'from pypdf.annotations import FreeText',
      'w = PdfWriter()',
      'w.add_blank_page(width=400, height=300)',
      'w.add_annotation(page_number=0, annotation=FreeText(text="主卧：拆除衣柜", rect=(10, 20, 200, 60), font="Arial"))',
      'w.write(sys.argv[1])'
    ].join('\n')
    execFileSync(pythonExe, ['-c', makePdf, pdfPath], { encoding: 'utf8' })
    const pdfOutput = String(await tool.invoke({
      plan: 'plan.json',
      pdf_files: ['客户批注.pdf'],
      out: '.design-agent/report/pdf-feedback.json',
      report: '.design-agent/report/pdf-feedback.md'
    }))
    expect(pdfOutput).toContain('整改前后对照')
    const pdfLedger = JSON.parse(readFileSync(join(root, '.design-agent', 'report', 'pdf-feedback.json'), 'utf8'))
    expect(pdfLedger.items).toHaveLength(1)
    expect(pdfLedger.items[0].source).toBe('pdf_annotation')
    expect(pdfLedger.items[0].source_ref.page).toBe(1)
    expect(pdfLedger.items[0].source_ref.rect).toEqual([10, 20, 200, 60])
    expect(pdfLedger.items[0].location.room_name).toBe('主卧')
    expect(pdfLedger.items[0].action).toBe('remove')
  }, 60000)

  it('plan_evidence 生成构件证据台账，回查楼层/墙/沿墙范围与来源冲突', async () => {
    const plan = bedroomPlan()
    plan.walls = [{ id: 'W1', start: [0, 0], end: [10000, 0], thickness: 200, height: 2800 }]
    plan.openings = [
      { id: 'O1', type: 'window', code: 'C1515', wall: 'W1', offset: 1000, width: 1500, height: 1500, sill: 900, sill_source: 'elevation', height_source: 'elevation' },
      { id: 'O2', type: 'door', code: 'M0921', wall: 'W1', offset: 5000, width: 900, height: 2100, sill: 0 }
    ]
    plan.opening_evidence = {
      schema: 'design-agent/opening-evidence@1',
      evidence: [{
        code: 'C1515', floor: '1', opening_id: 'O1',
        sources: [
          { kind: 'plan', width: 1500, height: 1500, sill: 900 },
          { kind: 'schedule', code: 'C1515', width: 1800, height: 1500, count: 1 }
        ]
      }],
      issues: [{ kind: 'size_mismatch', severity: 'error', code: 'C1515', floor: '1', opening_id: 'O1', wall: 'W1', message: '尺寸不符' }]
    }
    writeFileSync(join(root, 'evidence.plan.json'), JSON.stringify(plan))
    const tool = createP1PlanTools({ rootDir: root, skillsRoot, pythonExe, projectProfileFile: join(root, 'project.json') })
      .find((item) => item.name === TOOL_NAMES.PLAN_EVIDENCE)!
    const output = String(await tool.invoke({ plan: 'evidence.plan.json' }))
    expect(output).toContain('构件证据台账')
    expect(output).toContain('1/O1')
    expect(output).toContain('宽度冲突')
    expect(output).toContain('来源明细')
    expect(output).toContain('elevation')
    const report = JSON.parse(readFileSync(join(root, '.design-agent', 'report', 'component-evidence.json'), 'utf8'))
    expect(report.schema).toBe('design-agent/component-evidence@1')
    expect(report.summary.components).toBe(2)
    expect(report.summary.conflicts).toBe(1)
    const windowComponent = report.components.find((item: any) => item.opening_id === 'O1')
    expect(windowComponent.location.span_mm).toEqual([1000, 2500])
    expect(windowComponent.sources.map((entry: any) => entry.kind)).toEqual(['plan', 'schedule', 'elevation'])
    expect(report.components.find((item: any) => item.opening_id === 'O2').status).toBe('plan_only')
  }, 60000)

  it('project_delivery 空目录阻断并列出缺件，不写归档目录', async () => {
    const reportDir = join(root, '.design-agent', 'report')
    mkdirSync(reportDir, { recursive: true })
    const tool = createProjectDeliveryTool({
      rootDir: root,
      skillsRoot,
      pythonExe,
      projectProfileFile: join(reportDir, 'project.json')
    })
    const output = String(await tool.invoke({ dry_run: true }))
    expect(output).toContain('项目自动交付中心')
    expect(output).toContain('尚不能交付')
    expect(output).toContain('缺件')
    expect(existsSync(join(root, '交付归档'))).toBe(false)
  }, 60000)

  it('plan_quantity 对不同楼层与整楼文件不覆盖各层层高', async () => {
    const makeFloor = (level: number, height: number) => ({
      ...bedroomPlan(),
      level,
      storey: { height, height_source: 'user', height_status: 'confirmed' },
      walls: bedroomPlan().walls.map((w: any) => ({ ...w, height, height_source: 'storey' }))
    })
    const f1Path = join(root, 'floor1.plan.json')
    const f2Path = join(root, 'floor2.plan.json')
    const bPath = join(root, 'demo.building.json')
    const pricesPath = join(root, 'prices.json')
    const profilePath = join(root, 'project.json')
    const f1 = makeFloor(1, 3000)
    const f2 = makeFloor(2, 3300)
    writeFileSync(f1Path, JSON.stringify(f1))
    writeFileSync(f2Path, JSON.stringify(f2))
    writeFileSync(bPath, JSON.stringify({
      schema: 'design-agent/building@1',
      units: 'mm',
      storey: { height: 3000 },
      floors: [
        { level: 1, name: '首层', elevation: 0, height: 3000, plan: f1 },
        { level: 2, name: '二层', elevation: 3000, height: 3300, plan: f2 }
      ]
    }))
    writeFileSync(pricesPath, JSON.stringify({
      currency: 'CNY',
      items: [{ category: '墙面', code: 'W01', name: '乳胶漆', basis: 'wall_area_dry', waste: 0, price: 100 }],
      fees: []
    }))
    // 档案绑定一层 3000mm
    writeFileSync(profilePath, JSON.stringify({
      schema: 'design-agent/project@1',
      plan_file: f1Path,
      storey_height_mm: 3000,
      storey_height_source: 'user',
      storey_height_status: 'confirmed'
    }))

    const qtyTool = createPlanTools({
      rootDir: root,
      skillsRoot,
      pythonExe,
      projectProfileFile: profilePath
    }).find((item) => item.name === TOOL_NAMES.PLAN_QUANTITY)!

    await qtyTool.invoke({ plan: 'floor1.plan.json', prices: 'prices.json', out: '.design-agent/plans/f1.quote.json' })
    await qtyTool.invoke({ plan: 'floor2.plan.json', prices: 'prices.json', out: '.design-agent/plans/f2.quote.json' })
    await qtyTool.invoke({ plan: 'demo.building.json', prices: 'prices.json', out: '.design-agent/plans/all.quote.json' })

    const q1 = JSON.parse(readFileSync(join(root, '.design-agent', 'plans', 'f1.quote.json'), 'utf8'))
    const q2 = JSON.parse(readFileSync(join(root, '.design-agent', 'plans', 'f2.quote.json'), 'utf8'))
    const qa = JSON.parse(readFileSync(join(root, '.design-agent', 'plans', 'all.quote.json'), 'utf8'))

    expect(q1.parameters.storey_height).toBe(3000)
    expect(q2.parameters.storey_height).toBe(3300)
    expect(q2.quote.total).toBeGreaterThan(q1.quote.total)
    expect(qa.parameters.per_floor_heights).toEqual({ '1': 3000, '2': 3300 })
    expect(qa.quote.total).toBeCloseTo(q1.quote.total + q2.quote.total, 2)
  }, 60000)
})
