import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createAutomaticModelingTool, checkAutomaticModelDelivery, runAutomaticModeling, type AutomaticModelingParams } from '../src/runtime/tools/automaticModelingTool'
import { createDeliverTool } from '../src/runtime/tools/deliver'
import { ModelingContinuation } from '../src/runtime/modelingContinuation'
import { registerModelingArtifacts, checkModelingArtifact } from '../src/runtime/tools/modelingArtifacts'
import { TOOL_NAMES } from '../src/runtime/tools/toolNames'
import { canUseAutomaticPlanRoute } from '../src/runtime/modelingRoute'
import { createModelDeliveryValidator } from '../src/runtime/tools/modelingDelivery'
import { createModelingGateTool } from '../src/runtime/tools/modelingGateTool'
import { createPlanTools } from '../src/runtime/tools/planTools'
import { AIMessage, HumanMessage, type BaseMessage } from '../src/runtime/modelAdapter'
import { runAgentLoop } from '../src/runtime/agentLoop'

const skillsRoot = resolve('resources/skills')
const bundledPython = resolve('resources/runtime/python/python.exe')
const pythonExe = existsSync(bundledPython) ? bundledPython : process.platform === 'win32' ? 'python' : 'python3'

describe('automatic modeling: real Python build, mesh readback and deliver', () => {
  let root: string
  let params: AutomaticModelingParams
  let recorded: Record<string, unknown>
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'automatic-model-'))
    recorded = {}
    params = { rootDir: root, skillsRoot, pythonExe,
      recordToolData: (_id, data) => { recorded = data as Record<string, unknown> } }
    writeFileSync(join(root, 'input.plan.json'), JSON.stringify({
      schema: 'design-agent/plan@1', units: 'mm', storey: { height: 3000 },
      walls: [{ id: 'W1', start: [0, 0], end: [6000, 0], thickness: 200, height: 3000 }],
      openings: [{ id: 'D1', type: 'door', wall: 'W1', offset: 1000, width: 900, height: 2100, sill: 0 }],
      rooms: [], columns: []
    }))
  })
  afterEach(() => rmSync(root, { recursive: true, force: true }))

  async function build() {
    const tool = createAutomaticModelingTool(params)
    return JSON.parse(String(await tool.func({ plan_path: 'input.plan.json' }, {} as never, {} as never)))
  }

  async function simulateTurn(reply: (step: number) => AIMessage | undefined) {
    const history: BaseMessage[] = [new HumanMessage('按平面图自动生成结构白模并交付')]
    const outputs = new Map<string, unknown>()
    const delivered: unknown[] = []
    const tokens: string[] = []
    let step = 0
    const auto = createAutomaticModelingTool({ ...params, recordToolData(id, data) {
      recorded = data as Record<string, unknown>
      outputs.set(id, data)
    } })
    const deliver = createDeliverTool({ rootDir: root, onDeliver: items => delivered.push(...items),
      validateModel: createModelDeliveryValidator(params) })
    await runAgentLoop({
      model: { async *stream() {
        const message = reply(step++)
        if (message) yield message
      } } as never,
      history, systemPrompt: '', tools: [...createPlanTools(params), auto, deliver],
      signal: new AbortController().signal, offloadRootDir: root, diagnosticsRoot: root, maxIterations: 8,
      onToken: text => tokens.push(text), onReasoning() {}, onToolStart() {}, onToolEnd() {},
      takeRecordedToolData: id => outputs.get(id)
    })
    return { delivered, tokens, history, step }
  }

  function call(name: string, args: Record<string, unknown>) {
    return new AIMessage({ content: '', tool_calls: [{ id: 'test_' + name, name, args }] })
  }

  it('runs the preset DXF through extraction, real build and validated delivery after an early stop', async () => {
    const file = resolve('resources/presets/cad-plan-modeling-v1/seed/plan.dxf')
    params.allowedReadPaths = [file]
    const plan = join(root, '.design-agent', 'plans', 'plan.plan.json')
    const result = await simulateTurn(step => {
      if (step === 0) return call(TOOL_NAMES.PLAN_EXTRACT, { file })
      if (step === 1) {
        // 正式交付前先确认层高（默认 2800 只可预览）
        const extracted = JSON.parse(readFileSync(plan, 'utf8'))
        extracted.storey = { ...(extracted.storey ?? {}), height_source: 'user', height_status: 'confirmed' }
        writeFileSync(plan, JSON.stringify(extracted))
        return call(TOOL_NAMES.AUTO_MODEL_PLAN, { plan_path: plan })
      }
      if (step === 2) return new AIMessage('过早声称已完成')
      if (step === 3) return call(TOOL_NAMES.DELIVER, { items: [{ path: recorded.modelPath }] })
      return new AIMessage('结构白模已交付')
    })
    const extracted = JSON.parse(readFileSync(plan, 'utf8'))
    expect(extracted.rooms).toHaveLength(8)
    expect(extracted.openings).toHaveLength(15)
    expect(extracted.walls).toHaveLength(11)
    expect(recorded.checks).toBeGreaterThan(100)
    expect(result.delivered).toHaveLength(1)
    expect(result.tokens).toEqual(['结构白模已交付'])
    expect(result.history.some(m => m.content === '过早声称已完成')).toBe(false)
  }, 30000)

  it('default pending height builds a preview model but blocks formal delivery until confirmed', async () => {
    const input = join(root, 'input.plan.json')
    const plan = JSON.parse(readFileSync(input, 'utf8'))
    plan.storey = { height: 2800, height_source: 'default', height_status: 'pending' }
    writeFileSync(input, JSON.stringify(plan))
    const report = await build()
    expect(report.readyToDeliver).toBe(false)
    expect(report.previewReady).toBe(true)
    expect(report.previewOnly).toBe(true)
    expect(report.nextStep).toBe('confirm_height')
    expect(report.pendingConfirmations?.join()).toContain('仅可预览')
    expect(report.blockers.join()).toContain('层高')
    expect(existsSync(report.modelPath!)).toBe(true)
    expect((report as { instruction?: string }).instruction).toContain('仅可预览')
    const deliver = createDeliverTool({
      rootDir: root,
      onDeliver: () => { throw new Error('preview must not be delivered') },
      validateModel: createModelDeliveryValidator(params)
    })
    await expect(deliver.func({ items: [{ path: report.modelPath! }] }, {} as never, {} as never))
      .rejects.toThrow(/仅可预览|建模验收未通过/)
    plan.storey = { height: 2800, height_source: 'user', height_status: 'confirmed' }
    writeFileSync(input, JSON.stringify(plan))
    const confirmed = await build()
    expect(confirmed.readyToDeliver).toBe(true)
    expect(confirmed.previewOnly).toBe(false)
    expect(await checkAutomaticModelDelivery(params, confirmed.modelPath!)).toEqual([])
  })

  it('blocks delivery when the recorded original drawing moves away and re-verifies after restore', async () => {
    const sourceDir = join(root, 'sources')
    mkdirSync(sourceDir)
    const original = join(sourceDir, 'plan.dxf')
    copyFileSync(resolve('resources/presets/cad-plan-modeling-v1/seed/plan.dxf'), original)
    const extract = createPlanTools(params).find(tool => tool.name === TOOL_NAMES.PLAN_EXTRACT)!
    await extract.func({ file: original }, {} as never, {} as never)
    const planPath = join(root, '.design-agent', 'plans', 'plan.plan.json')
    const plan = JSON.parse(readFileSync(planPath, 'utf8'))
    plan.storey = { ...(plan.storey ?? {}), height_source: 'user', height_status: 'confirmed' }
    writeFileSync(planPath, JSON.stringify(plan))
    const report = JSON.parse(String(await createAutomaticModelingTool(params).func({ plan_path: planPath }, {} as never, {} as never)))
    expect(report.readyToDeliver).toBe(true)
    const moved = join(sourceDir, 'moved.dxf')
    renameSync(original, moved)
    expect((await checkAutomaticModelDelivery(params, report.modelPath))?.join()).toContain('原图不存在')
    const verify = await runAutomaticModeling(params, planPath, report.jobDir, true)
    expect(verify.readyToDeliver).toBe(false)
    expect(verify.previewReady).toBe(true)
    expect(verify.previewOnly).toBe(true)
    expect(verify.nextStep).toBe('restore_original_source')
    expect(verify.blockers.join()).toContain('原图不存在')
    renameSync(moved, original)
    expect(await checkAutomaticModelDelivery(params, report.modelPath)).toEqual([])
  }, 60000)

  it('never displays a false success after failed delivery, even after empty streams or exhausted retries', async () => {
    const result = await simulateTurn(step => {
      if (step === 0) return call(TOOL_NAMES.AUTO_MODEL_PLAN, { plan_path: 'input.plan.json' })
      if (step === 1) {
        const modelPath = typeof recorded.modelPath === 'string' ? recorded.modelPath : ''
        if (!modelPath) throw new Error('自动建模失败时不应产出可交付的 modelPath')
        writeFileSync(modelPath, 'broken')
        return call(TOOL_NAMES.DELIVER, { items: [{ path: modelPath }] })
      }
      if (step === 2) return undefined
      return new AIMessage('模型已经交付')
    })
    expect(result.delivered).toEqual([])
    expect(result.tokens.join()).toContain('尚未交付')
    expect(result.tokens.join()).toContain('模型在验收后已修改')
    expect(result.tokens.join()).not.toContain('模型已经交付')
    expect(result.step).toBe(5)
  })

  it('does not let a report redirect the deliverable to an unmeasured sibling', async () => {
    const report = await build()
    const sibling = join(report.jobDir, 'other.glb')
    writeFileSync(sibling, 'not a model')
    writeFileSync(join(report.jobDir, 'modeling/automatic.json'), JSON.stringify({ ...report, modelPath: sibling }))
    expect((await checkAutomaticModelDelivery(params, sibling))?.join()).toContain('不一致')
  })

  it('builds a real GLB, verifies geometry again in deliver and emits one artifact', async () => {
    const report = await build()
    expect(report.readyToDeliver).toBe(true)
    expect(readFileSync(report.modelPath).subarray(0, 4).toString()).toBe('glTF')
    expect(recorded.kind).toBe('modeling_gate')
    expect(report.checks).toBeGreaterThan(6)
    const delivered: unknown[] = []
    const deliver = createDeliverTool({ rootDir: root, onDeliver: (items) => delivered.push(...items),
      validateModel: createModelDeliveryValidator(params) })
    await deliver.func({ items: [{ path: report.modelPath }] }, {} as never, {} as never)
    expect(delivered).toHaveLength(1)
  })

  it('blocks stale/corrupt models and auto rebuild restores them without changing the source', async () => {
    const report = await build()
    const sourceBefore = readFileSync(join(root, 'input.plan.json'))
    writeFileSync(report.modelPath, 'corrupted')
    expect(await checkAutomaticModelDelivery(params, report.modelPath)).not.toEqual([])
    const delivered: unknown[] = []
    const deliver = createDeliverTool({ rootDir: root, onDeliver: (items) => delivered.push(...items),
      validateModel: createModelDeliveryValidator(params) })
    await expect(deliver.func({ items: [{ path: report.modelPath }] }, {} as never, {} as never)).rejects.toThrow('建模验收未通过')
    expect(delivered).toHaveLength(0)
    const rebuilt = await build()
    expect(rebuilt.jobDir).not.toBe(report.jobDir)
    expect(readFileSync(report.modelPath, 'utf8')).toBe('corrupted')
    expect(rebuilt.readyToDeliver).toBe(true)
    expect(readFileSync(join(root, 'input.plan.json'))).toEqual(sourceBefore)
    expect(await checkAutomaticModelDelivery(params, rebuilt.modelPath)).toEqual([])
  })

  it('keeps layer gaps blocking after column cuts and points to a usable source drawing', async () => {
    const input = join(root, 'input.plan.json')
    const plan = JSON.parse(readFileSync(input, 'utf8'))
    plan.columns = [{ id: 'K1', center: [800, 0], width: 400, depth: 400, height: 3000 }]
    plan.walls[0].column_spans = [[600, 1000]]
    plan.warnings = ['图中含天正（Tangent）自定义对象，读取时已全部丢弃']
    plan.layer_coverage = { coverage_gaps: [{ layer: 'DOTE', role: 'axis', entity_count: 14 }] }
    writeFileSync(input, JSON.stringify(plan))
    const blocked = await build()
    expect(blocked.readyToDeliver).toBe(false)
    expect(blocked.checks).toBeGreaterThan(10)
    expect(blocked.nextStep).toBe('review_tangent_source')
    expect(blocked.instruction).toContain('T3')
    expect(blocked.blockers.join()).toContain('DOTE')
    expect((await checkAutomaticModelDelivery(params, blocked.modelPath))?.length).toBeGreaterThan(0)
    const cleanSource = { ...plan, warnings: [], layer_coverage: { coverage_gaps: [] } }
    writeFileSync(input, JSON.stringify(cleanSource))
    const clean = await build()
    expect(clean.readyToDeliver).toBe(true)
    expect(await checkAutomaticModelDelivery(params, clean.modelPath)).toEqual([])
  })

  it('returns blockers for missing hard dimensions instead of a fabricated successful result', async () => {
    const input = join(root, 'input.plan.json')
    const plan = JSON.parse(readFileSync(input, 'utf8'))
    delete plan.openings[0].height
    writeFileSync(input, JSON.stringify(plan))
    const report = await build()
    expect(report.readyToDeliver).toBe(false)
    expect(report.blockers.join()).toContain('height')
    expect(report.nextStep).toBe('repair_source_or_use_host')
  })

  it('rejects outside inputs and recognizes no automatic report as requiring host checks', async () => {
    await expect(createAutomaticModelingTool(params).func({ plan_path: '../outside.json' }, {} as never, {} as never)).rejects.toThrow()
    expect(await checkAutomaticModelDelivery(params, join(root, 'native.skp'))).toBeNull()
  })

  it('binds host gate reports to exact model bytes and invalidates changed evidence', () => {
    const model = join(root, 'host.skp')
    const other = join(root, 'other.skp')
    writeFileSync(model, 'native model')
    writeFileSync(other, 'another model')
    registerModelingArtifacts(root, [model])
    expect(checkModelingArtifact(root, model)).toEqual([])
    expect(checkModelingArtifact(root, other).length).toBeGreaterThan(0)
    writeFileSync(model, 'changed geometry')
    expect(checkModelingArtifact(root, model).join()).toContain('模型在验收后已修改')
    registerModelingArtifacts(root, [model])
    writeFileSync(join(root, 'dimension_source.json'), '{}')
    expect(checkModelingArtifact(root, model).join()).toContain('验收依据已修改')
  })

  it('the native model deliver path reruns the gate and rejects failed reports even with a matching byte binding', async () => {
    const model = join(root, 'host.skp')
    writeFileSync(model, 'native host model')
    mkdirSync(join(root, 'acceptance'), { recursive: true })
    writeFileSync(join(root, 'dimension_source.json'), JSON.stringify({
      schema: 'design-agent/dimension-source@1', unit: 'mm', dimensions: [
        { id: 'h', label: '层高', expectedMm: 3000, provenance: 'given' }
      ], storeys: [], components: []
    }))
    writeFileSync(join(root, 'acceptance/diffs.json'), '[]')
    const dimensions = join(root, 'acceptance/dimensions.json')
    const result = { id: 'h', label: '层高', expected_mm: 3000, measured_mm: 3000,
      deviation_mm: 0, tolerance_mm: 5, status: 'pass' }
    writeFileSync(dimensions, JSON.stringify({ results: [result] }))
    const gate = createModelingGateTool({ rootDir: root, recordToolData: () => {} })
    await gate.func({ job_dir: root, refresh: true, model_paths: [model] }, {} as never, {} as never)
    const validate = createModelDeliveryValidator(params)
    expect(await validate(model, root)).toEqual([])
    writeFileSync(model, 'new geometry')
    expect(await gate.invoke({ job_dir: root, refresh: true, model_paths: [model] })).toContain('须重新实测')
    expect((await validate(model, root)).join()).toContain('模型在验收后已修改')
    writeFileSync(model, 'native host model')
    writeFileSync(dimensions, JSON.stringify({ results: [{ ...result, measured_mm: 3100, deviation_mm: 100, status: 'fail' }] }))
    registerModelingArtifacts(root, [model])
    expect((await validate(model, root)).join()).toContain('尺寸断言未通过')
    const deliver = createDeliverTool({ rootDir: root, onDeliver: () => { throw new Error('must not deliver') }, validateModel: validate })
    await expect(deliver.func({ items: [{ path: model, modeling_job_dir: root }] }, {} as never, {} as never)).rejects.toThrow('建模验收未通过')
  })

  it('continues after a ready model until its relative path was actually delivered', () => {
    const continuation = new ModelingContinuation(root)
    expect(continuation.next()).toBeNull()
    const modelPath = join(root, 'model.glb')
    continuation.record(TOOL_NAMES.AUTO_MODEL_PLAN, {}, { modelPath, readyToDeliver: true, blockers: [] })
    expect(continuation.next()).toContain('立即调用 deliver')
    continuation.record(TOOL_NAMES.DELIVER, { items: [{ path: relative(root, modelPath) }] }, null)
    expect(continuation.next()).toBeNull()
  })

  it('tracks the latest attempt per input without retaining superseded failures', () => {
    const continuation = new ModelingContinuation(root)
    const inputPath = join(root, 'input.plan.json')
    continuation.record(TOOL_NAMES.AUTO_MODEL_PLAN, {}, { inputPath, jobDir: 'old', readyToDeliver: false, blockers: ['旧错误'] })
    continuation.record(TOOL_NAMES.AUTO_MODEL_PLAN, {}, { inputPath, modelPath: 'new/model.glb', readyToDeliver: true, blockers: [] })
    continuation.record(TOOL_NAMES.DELIVER, { items: [{ path: 'new/model.glb' }] }, null)
    expect(continuation.active).toBe(false)
  })

  it('bounds automatic recovery nudges and names the real blocker', () => {
    const continuation = new ModelingContinuation(root)
    continuation.record(TOOL_NAMES.AUTO_MODEL_PLAN, {}, { jobDir: root, readyToDeliver: false, blockers: ['缺少门高'] })
    expect(continuation.next()).toContain('缺少门高')
    expect(continuation.next()).toContain('未完成状态')
    expect(continuation.next()).toBeNull()
  })

  it('only resolves the matching failed input when a host delivers its replacement', () => {
    const continuation = new ModelingContinuation(root)
    continuation.record(TOOL_NAMES.AUTO_MODEL_PLAN, {}, { inputPath: 'a.json', readyToDeliver: false, blockers: ['需宿主'] })
    continuation.record(TOOL_NAMES.DELIVER, { items: [{ path: 'house.skp', replaces_plan_path: 'b.json' }] }, null)
    expect(continuation.active).toBe(true)
    continuation.record(TOOL_NAMES.DELIVER, { items: [{ path: 'house.skp', replaces_plan_path: 'a.json' }] }, null)
    expect(continuation.active).toBe(false)
  })

  it('does not wait for optional connectors for white models, but respects native format requests', () => {
    expect(canUseAutomaticPlanRoute({ mode: 'modeling', text: '按这张图自动完成', filelist: [{ name: '户型.dxf' }] })).toBe(true)
    expect(canUseAutomaticPlanRoute({ mode: 'modeling', text: '按这张照片自动完成' })).toBe(false)
    expect(canUseAutomaticPlanRoute({ mode: 'modeling', text: '修改当前模型' })).toBe(false)
    expect(canUseAutomaticPlanRoute({ text: '按图建模，做个三维白模' })).toBe(true)
    expect(canUseAutomaticPlanRoute({ mode: 'modeling', text: '导出可编辑的 skp 文件' })).toBe(false)
    expect(canUseAutomaticPlanRoute({ mode: 'modeling', text: '按图建模', sceneParam: { toolTitle: 'Rhino 建模' } })).toBe(false)
    expect(canUseAutomaticPlanRoute({ text: '帮我写一份报告' })).toBe(false)
  })
})
