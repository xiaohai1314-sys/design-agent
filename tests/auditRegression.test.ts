import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createDeliverTool } from '../src/runtime/tools/deliver'
import { createLocalRegulationTools } from '../src/runtime/tools/regulationTool'
import { createPlanTools } from '../src/runtime/tools/planTools'
import { createProjectProfileTool } from '../src/runtime/tools/projectProfileTool'
import { TOOL_NAMES } from '../src/runtime/tools/toolNames'
import { dedupeCorpusChunks } from '../src/shared/markdownCorpus'
import { exportWorkspaceBackup, restoreWorkspaceBackup } from '../src/main/workspaceBackup'
import { useFeatureActions } from '../src/renderer/src/hooks/useFeatureActions'
import { JobManager } from '../src/main/jobManager'
import { createWorkspaceSlice } from '../src/renderer/src/store/slices/workspaceSlice'
import { importPlanIntoProfile } from '../src/runtime/projectProfile'
import { PROJECT_SCHEMA } from '../src/shared/projectProfile'

describe('审计问题回归', () => {
  let root: string
  beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'da-accept-')) })
  afterEach(() => {
    vi.unstubAllGlobals()
    rmSync(root, { recursive: true, force: true })
  })

  it.each(['xlsx', 'pptx', 'mp4', 'html'])('拒绝空的 %s，批次内其他文件也不提前发出', async ext => {
    const onDeliver = vi.fn()
    const tool = createDeliverTool({ rootDir: root, onDeliver })
    const bad = 'bad.' + ext
    writeFileSync(join(root, bad), '')
    writeFileSync(join(root, 'ok.txt'), 'ready')
    await expect(tool.invoke({ items: [{ path: 'ok.txt' }, { path: bad }] })).rejects.toThrow('空文件')
    expect(onDeliver).not.toHaveBeenCalled()
    writeFileSync(join(root, bad), ext === 'html' ? '<html><body></body></html>' : 'broken')
    await expect(tool.invoke({ items: [{ path: bad }] })).rejects.toThrow()
    await tool.invoke({ items: [{ path: 'ok.txt' }] })
    expect(onDeliver).toHaveBeenCalledTimes(1)
  })

  it('指定严格审图后，拒绝没有审图结果的图片', async () => {
    const onDeliver = vi.fn()
    const tool = createDeliverTool({ rootDir: root, onDeliver, reviewGate: 'hard' })
    writeFileSync(join(root, 'sample.png'), 'test')
    await expect(tool.invoke({ items: [{ path: 'sample.png' }] })).rejects.toThrow('尚未审图')
    expect(onDeliver).not.toHaveBeenCalled()
  })

  it('默认层高不写入项目，不覆盖已知层高', () => {
    const path = join(root, 'plan.json')
    writeFileSync(path, JSON.stringify({ schema: 'design-agent/plan@1', storey: { height: 2800, height_source: 'default' } }))
    expect(importPlanIntoProfile({ schema: PROJECT_SCHEMA }, path).profile.storey_height_mm).toBeUndefined()
    const result = importPlanIntoProfile({ schema: PROJECT_SCHEMA, storey_height_mm: 3300 }, path)
    expect(result.profile.storey_height_mm).toBe(3300)
    expect(result.summary).toContain('未同步')
  })

  it('同条号的旧版不能挤掉现行，顺序互换结果一致', () => {
    const now = { cite: 'T-1', standardName: '样例', standardNo: 'T', clauseId: '1', text: '新', validityStatus: '现行', isMandatory: true }
    const old = { ...now, text: '旧', pageNo: 2, validityStatus: '旧版本' }
    for (const rows of [[old, now], [now, old]]) {
      const out = dedupeCorpusChunks(rows)
      expect(out.map(r => r.text)).toEqual(['新', '旧'])
      expect(out[0].cite).not.toBe(out[1].cite)
    }
  })

  it('缺少版本信息的同条号冲突全部保留并提示核对原文', () => {
    const a = { cite: 'T-2', standardName: '样例', standardNo: 'T', clauseId: '2', text: '冲突甲', validityStatus: '现行' }
    const b = { ...a, text: '冲突乙' }
    const out = dedupeCorpusChunks([a, b])
    expect(out).toHaveLength(2)
    expect(out.map(r => r.text).sort()).toEqual(['冲突甲', '冲突乙'].sort())
    expect(new Set(out.map(r => r.cite)).size).toBe(2)
    expect(out.every(r => r.warningText?.includes('核对原文'))).toBe(true)
    expect(out.every(r => r.versionConflict)).toBe(true)
    expect(out.every(r => r.validityStatus.includes('版本冲突') && r.validityStatus.includes('待核对'))).toBe(true)
  })

  it('同条号冲突规范的任一条都不能登记为已核准证据', async () => {
    const corpus = join(root, 'corpus')
    mkdirSync(corpus, { recursive: true })
    writeFileSync(
      join(corpus, 'conflict.json'),
      JSON.stringify({
        citations: [
          {
            cite: 'GB55038-2025-4.1.2',
            standardName: '住宅项目规范',
            standardNo: 'GB55038-2025',
            clauseId: '4.1.2',
            validityStatus: '现行',
            text: '住宅层高不应低于3.00m。'
          },
          {
            cite: 'GB55038-2025-4.1.2',
            standardName: '住宅项目规范',
            standardNo: 'GB55038-2025',
            clauseId: '4.1.2',
            validityStatus: '现行',
            text: '住宅层高不应低于2.80m。'
          }
        ]
      })
    )
    const run = async (cite: string) => {
      const tracker = { searched: false, submitted: false }
      const tools = createLocalRegulationTools({
        rootDir: root,
        regulationFolder: corpus,
        pythonExe: 'python',
        tracker,
        recordToolData() {}
      })
      const retrieve = tools.find(t => t.name === TOOL_NAMES.RETRIEVE_REGULATION_CHUNKS)!
      const submit = tools.find(t => t.name === TOOL_NAMES.SUBMIT_REGULATION_EVIDENCE)!
      const retrieved = JSON.parse(String(await retrieve.invoke({ query: '住宅 层高 不应 低于' })))
      expect(retrieved.chunks).toHaveLength(2)
      expect(retrieved.chunks.every((c: { versionConflict?: boolean; warningText?: string; validityStatus?: string }) =>
        c.versionConflict === true &&
        c.warningText?.includes('核对原文') &&
        c.validityStatus?.includes('待核对')
      )).toBe(true)
      const result = JSON.parse(String(await submit.invoke({
        question_type: '条文精准检索',
        selected_clause_keys: [cite],
        coverage: [{ question: '住宅层高要求', clause_keys: [cite] }]
      })))
      return { result, tracker }
    }
    for (const cite of ['GB55038-2025-4.1.2', 'GB55038-2025-4.1.2~conflict-1']) {
      const { result, tracker } = await run(cite)
      expect(result.status).toBe('review_evidence')
      expect(result.status).not.toBe('accepted')
      expect([...(result.issues ?? []), ...(result.warnings ?? [])].join(' ')).toContain('版本冲突')
      expect(tracker.submitted).toBe(false)
    }
  })

  it('同标准号同条号但 cite 写法不同的冲突记录也不能登记为已核准证据', async () => {
    const corpus = join(root, 'corpus-diff-cite')
    mkdirSync(corpus, { recursive: true })
    writeFileSync(
      join(corpus, 'conflict.json'),
      JSON.stringify({
        citations: [
          {
            cite: 'GB55038-2025-4.1.2',
            standardName: '住宅项目规范',
            standardNo: 'GB55038-2025',
            clauseId: '4.1.2',
            validityStatus: '现行',
            text: '住宅层高不应低于3.00m。'
          },
          {
            cite: 'GB 55038-2025 第4.1.2条',
            standardName: '住宅项目规范',
            standardNo: 'GB 55038-2025',
            clauseId: '第4.1.2条',
            validityStatus: '现行',
            text: '住宅层高不应低于2.80m。'
          }
        ]
      })
    )
    const tracker = { searched: false, submitted: false }
    const tools = createLocalRegulationTools({
      rootDir: root,
      regulationFolder: corpus,
      pythonExe: 'python',
      tracker,
      recordToolData() {}
    })
    const retrieve = tools.find(t => t.name === TOOL_NAMES.RETRIEVE_REGULATION_CHUNKS)!
    const submit = tools.find(t => t.name === TOOL_NAMES.SUBMIT_REGULATION_EVIDENCE)!
    const retrieved = JSON.parse(String(await retrieve.invoke({ query: '住宅 层高 不应 低于' })))
    expect(retrieved.chunks).toHaveLength(2)
    expect(retrieved.chunks.every((c: { versionConflict?: boolean; warningText?: string; validityStatus?: string }) =>
      c.versionConflict === true &&
      c.warningText?.includes('核对原文') &&
      c.validityStatus?.includes('待核对')
    )).toBe(true)
    for (const chunk of retrieved.chunks as Array<{ cite: string }>) {
      const result = JSON.parse(String(await submit.invoke({
        question_type: '条文精准检索',
        selected_clause_keys: [chunk.cite],
        coverage: [{ question: '住宅层高要求', clause_keys: [chunk.cite] }]
      })))
      expect(result.status).not.toBe('accepted')
      expect([...(result.issues ?? []), ...(result.warnings ?? [])].join(' ')).toContain('版本冲突')
      expect(tracker.submitted).toBe(false)
    }
  })

  it('两次提交不存在的引用也不能变成已核准', async () => {
    const tracker = { searched: false, submitted: false }
    const submit = createLocalRegulationTools({ rootDir: root, pythonExe: 'python', tracker, recordToolData() {} })
      .find(t => t.name === 'submit_regulation_evidence')!
    const args = { question_type: '综合咨询', selected_clause_keys: ['missing'], coverage: [{ question: '样例', clause_keys: ['missing'] }] }
    expect(JSON.parse(String(await submit.invoke(args))).status).toBe('review_evidence')
    expect(tracker.submitted).toBe(false)
    expect(JSON.parse(String(await submit.invoke(args))).status).toBe('unverified')
    expect(tracker.submitted).toBe(false)
  })

  it('超过字节上限的中文和英文任务均明确说明无法自动恢复', () => {
    const jm = new JobManager(root)
    const ids = ['校'.repeat(30000), 'A'.repeat(70000)].map(input => jm.create({ kind: 'calibration-build', title: '测试', input }).id)
    const restored = new JobManager(root)
    restored.load()
    for (const id of ids) {
      expect(readFileSync(join(root, id + '.json')).length).toBeLessThan(65536)
      expect(restored.get(id)?.error).toContain('无法自动恢复')
    }
  })

  it('备份中的空工作区不计入实际恢复数', async () => {
    const userData = join(root, 'user')
    const zipPath = join(root, 'backup.zip')
    const roots = [join(root, 'one'), join(root, 'two')]
    mkdirSync(join(roots[0], '.design-agent'), { recursive: true })
    mkdirSync(roots[1])
    writeFileSync(join(roots[0], '.design-agent', 'project.json'), '{}')
    writeFileSync(join(roots[1], 'drawing.dxf'), 'source')
    await exportWorkspaceBackup({ userData, rootDirs: roots, zipPath })
    const result = await restoreWorkspaceBackup({ userData, allowedRoots: roots, zipPath })
    expect(result.ok).toBe(true)
    expect(result.workspaces).toBe(1)
    expect(result.warnings.join(' ')).toContain(roots[1])
  })

  it('功能卡发送失败时，恢复功能、文本、附件和参数', async () => {
    const sub = {
      title: '测试', text: '美化', attachments: [{ kind: 'file' as const, name: 'a.png', path: 'a.png' }],
      sceneParam: { featureCode: 'B4.4', toolTitle: '美化', paramValues: { style: '浅色' } }
    }
    const setInputText = vi.fn(), setAttachments = vi.fn(), setActiveScenePreset = vi.fn(), setSceneParamValues = vi.fn()
    const actions = useFeatureActions({
      hasApiKey: true, openSettingsAt: vi.fn(), setSendError: vi.fn(), createNewTask: async () => ({}),
      setActiveView: vi.fn(), setComposerMode: vi.fn(), setInputText, setAttachments, setActiveScenePreset,
      setSceneParamValues, sendMessage: async () => ({ ok: false, error: '测试失败' }),
      activeTaskId: null, turnCount: 0, composerMode: 'general'
    })
    await actions.handleSubmitFeature(sub)
    expect(setActiveScenePreset).toHaveBeenLastCalledWith(expect.objectContaining({ sceneParam: sub.sceneParam }))
    expect(setSceneParamValues).toHaveBeenLastCalledWith(sub.sceneParam.paramValues)
    expect(setInputText).toHaveBeenLastCalledWith(sub.text)
    expect(setAttachments).toHaveBeenLastCalledWith(sub.attachments)
  })

  it('project_profile 更新其它字段时不清除层高待核状态', async () => {
    const profilePath = join(root, 'project.json')
    writeFileSync(profilePath, JSON.stringify({
      schema: PROJECT_SCHEMA,
      brief: '旧简介',
      storey_height_mm: 3300,
      storey_height_source: 'user',
      storey_height_status: 'pending',
      storey_height_plan_mm: 2800
    }))
    const tool = createProjectProfileTool({ profilePath, rootDir: root })
    await tool.invoke({ action: 'update', patch: { brief: '只改简介' } })
    let saved = JSON.parse(readFileSync(profilePath, 'utf8'))
    expect(saved.brief).toBe('只改简介')
    expect(saved.storey_height_status).toBe('pending')
    expect(saved.storey_height_plan_mm).toBe(2800)

    await tool.invoke({ action: 'update', patch: { brief: '再改一次', storey_height_mm: 3300 } })
    saved = JSON.parse(readFileSync(profilePath, 'utf8'))
    expect(saved.brief).toBe('再改一次')
    expect(saved.storey_height_status).toBe('pending')
    expect(saved.storey_height_source).toBe('user')
    expect(saved.storey_height_plan_mm).toBe(2800)

    await tool.invoke({
      action: 'update',
      patch: { storey_height_mm: 3300, storey_height_source: 'user', storey_height_status: 'confirmed' }
    })
    saved = JSON.parse(readFileSync(profilePath, 'utf8'))
    expect(saved.storey_height_status).toBe('confirmed')
  })

  it('方案切换后的工程量与规范初查引用档案确认层高并标记冲突待核', async () => {
    const profilePath = join(root, 'project.json')
    const planPath = join(root, 'room.plan.json')
    writeFileSync(planPath, JSON.stringify({
      schema: 'design-agent/plan@1', units: 'mm', bounds: { width: 4000, depth: 3000 },
      storey: { height: 2800, height_source: 'default', height_status: 'pending' },
      walls: [
        { id: 'W1', start: [0, 0], end: [4000, 0], thickness: 200, height: 2800 },
        { id: 'W2', start: [4000, 0], end: [4000, 3000], thickness: 200, height: 2800 },
        { id: 'W3', start: [4000, 3000], end: [0, 3000], thickness: 200, height: 2800 },
        { id: 'W4', start: [0, 3000], end: [0, 0], thickness: 200, height: 2800 }
      ],
      openings: [{ id: 'D1', wall: 'W1', offset: 1500, width: 900, height: 2100, sill: 0, type: 'door', style: 'swing' }],
      rooms: [{ id: 'R1', name: '卧室', area_m2: 12, polygon: [[0, 0], [4000, 0], [4000, 3000], [0, 3000]] }]
    }))
    writeFileSync(profilePath, JSON.stringify({
      schema: 'design-agent/project@1', building_type: 'residential',
      storey_height_mm: 3300, storey_height_source: 'user', storey_height_status: 'confirmed'
    }))
    const bundled = resolve('resources/runtime/python/python.exe')
    const pythonExe = existsSync(bundled) ? bundled : process.platform === 'win32' ? 'python' : 'python3'
    const tools = createPlanTools({
      rootDir: root, pythonExe, skillsRoot: resolve('resources/skills'), projectProfileFile: profilePath
    })
    const quantity = tools.find((t) => t.name === TOOL_NAMES.PLAN_QUANTITY)!
    await quantity.invoke({ plan: 'room.plan.json', out: 'room.quote.json' })
    const quote = JSON.parse(readFileSync(join(root, 'room.quote.json'), 'utf8'))
    expect(quote.parameters.storey_height).toBe(3300)
    expect(quote.parameters.storey_height_status).toBe('pending')
    expect(quote.quantities.assumptions.join('')).toContain('待确认层高')

    const check = tools.find((t) => t.name === TOOL_NAMES.PLAN_CHECK)!
    await check.invoke({ plan: 'room.plan.json' })
    const codecheck = JSON.parse(readFileSync(join(root, 'room.codecheck.json'), 'utf8'))
    expect(codecheck.storeyHeight).toBe(3300)
    expect(codecheck.heightStatus).toBe('pending')
  }, 30000)

  it('慢会话返回时保留最后一次点击或返回首页的选择', async () => {
    const waits = new Map<string, (v: unknown[]) => void>()
    vi.stubGlobal('window', { designAgent: { tasks: { readTranscript: (id: string) => new Promise(r => waits.set(id, r)) } } })
    let state: any = { slices: {}, liveThreadIds: [], openTabIds: [] }
    const set = (p: any) => { state = { ...state, ...(typeof p === 'function' ? p(state) : p) } }
    const slice = createWorkspaceSlice(set, () => state)
    const first = slice.selectTask!('A')
    const next = slice.selectTask!('B')
    waits.get('B')!([])
    await next
    waits.get('A')!([])
    await first
    expect(state.activeTaskId).toBe('B')
    const pending = slice.selectTask!('A')
    await slice.selectTask!(null)
    waits.get('A')!([])
    await pending
    expect(state.activeTaskId).toBeNull()
  })
})
