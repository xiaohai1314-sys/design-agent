import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CalibrationBuildPayload } from '@shared/ipc'
import { IPC_CHANNELS } from '@shared/ipc'
import { CalibrationService } from '../src/main/calibrationService'
import { JobManager } from '../src/main/jobManager'
import { registerCalibrationIpc } from '../src/main/ipc/calibration'
import { workRootFromProduct } from '../src/main/calibrationPaths'

const handlers = vi.hoisted(() => new Map<string, (...args: any[]) => any>())
vi.mock('electron', () => ({ dialog: {}, ipcMain: { handle: (k: string, fn: (...args: any[]) => any) => handlers.set(k, fn) } }))

describe('校准版本与任务隔离', () => {
  let root: string
  let service: CalibrationService
  let payload: CalibrationBuildPayload
  const file = resolve('resources/presets/cad-plan-modeling-v1/seed/plan.dxf')
  const bundled = resolve('resources/runtime/python/python.exe')

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'calibration-test-'))
    service = new CalibrationService({
      skillsRoot: resolve('resources/skills'), userDataDir: root,
      pythonExe: existsSync(bundled) ? bundled : process.platform === 'win32' ? 'python' : 'python3'
    })
    payload = {
      rootDir: root, defaultHeight: 3300, layerRoles: {}, elevEntries: [],
      planEntries: [{ file, level: 1, frame: '__full__', label: '一层' }]
    }
  })
  afterEach(() => {
    vi.restoreAllMocks()
    rmSync(root, { recursive: true, force: true })
  })

  it('重建保留已确认版本及房名，新版本使用新层高，旧版不允许原地强制重提', async () => {
    const a = await service.build(payload, root)
    const plan = JSON.parse(readFileSync(a.outputPath, 'utf8'))
    plan.review = { status: 'confirmed', count: 1 }
    plan.rooms[0].name = '人工修订房名'
    const approved = JSON.stringify(plan)
    writeFileSync(a.outputPath, approved)
    const b = await service.build({ ...payload, defaultHeight: 3100 }, root)
    expect(a.outputPath).not.toBe(b.outputPath)
    expect(a.floorPlans[0].prepPath).not.toBe(b.floorPlans[0].prepPath)
    expect(workRootFromProduct(b.outputPath)).toBe(root)
    expect(JSON.parse(readFileSync(b.outputPath, 'utf8')).storey.height).toBe(3100)
    await expect(service.reextractFloor({ planPath: a.outputPath, layers: {} }, root)).rejects.toThrow(/审核|人工/)
    expect(readFileSync(a.outputPath, 'utf8')).toBe(approved)
  }, 90000)

  it('拒绝重复楼层编号，不让合并时错用其他计划', async () => {
    await expect(service.build({ ...payload, planEntries: [...payload.planEntries, ...payload.planEntries] }, root))
      .rejects.toThrow('楼层编号重复')
  })

  it('仅相同参数判重，进度和停止操作跟随具体构建', async () => {
    const jm = new JobManager(join(root, 'jobs'))
    const calls: Array<() => void> = []
    vi.spyOn(service, 'build').mockImplementation(async (p, _, task) => {
      task!.report({ step: String(p.defaultHeight) })
      await new Promise<void>((done) => { calls.push(done); task!.signal.addEventListener('abort', () => done()) })
      if (task!.signal.aborted) throw new Error('校准任务已取消')
      return { outputPath: 'ok' } as Awaited<ReturnType<typeof service.build>>
    })
    registerCalibrationIpc({
      jobManager: jm, calibrationService: service, guards: () => ({ assertWorkspaceRoot: () => root }),
      assertAuthorizedReadPath: (p: string) => p
    } as unknown as Parameters<typeof registerCalibrationIpc>[0])
    const run = handlers.get(IPC_CHANNELS.CalibrationBuild)!
    const a = run(null, { ...payload, requestId: 'A' })
    const b = run(null, { ...payload, requestId: 'B', defaultHeight: 3500 })
    await expect(run(null, { ...payload, requestId: 'C' })).rejects.toThrow('相同图幅')
    const first = jm.list().find(j => j.step === '3300')!
    const second = jm.list().find(j => j.step === '3500')!
    expect(jm.cancel(first.id)).toBe(true)
    await expect(a).rejects.toThrow('取消')
    expect(second.status).toBe('running')
    calls[1]()
    await expect(b).resolves.toEqual({ outputPath: 'ok' })
    expect(jm.get(first.id)?.status).toBe('cancelled')
    expect(jm.get(second.id)?.status).toBe('succeeded')
  })

  it('精修修改二层层高后同步更新 building.json 三层标高且无连续性冲突', async () => {
    const makeFloor = (level: number, height: number) => ({
      schema: 'design-agent/plan@1',
      units: 'mm',
      level,
      storey: { height, height_source: 'explicit', height_status: 'confirmed' },
      walls: [
        { id: 'W1', start: [0, 0], end: [4000, 0], thickness: 200, height, height_source: 'storey' },
        { id: 'W2', start: [4000, 0], end: [4000, 3000], thickness: 200, height, height_source: 'storey' },
        { id: 'W3', start: [4000, 3000], end: [0, 3000], thickness: 200, height, height_source: 'storey' },
        { id: 'W4', start: [0, 3000], end: [0, 0], thickness: 200, height, height_source: 'storey' }
      ],
      openings: [],
      columns: [],
      rooms: [{ id: 'R1', name: '客厅', polygon: [[100, 100], [3900, 100], [3900, 2900], [100, 2900]], area_m2: 10.64 }]
    })
    const f2Path = join(root, 'floor2.plan.json')
    const bPath = join(root, 'building.json')
    const f1 = makeFloor(1, 3000)
    const f2 = makeFloor(2, 3000)
    const f3 = makeFloor(3, 3000)
    writeFileSync(f2Path, JSON.stringify(f2, null, 1), 'utf8')
    writeFileSync(
      bPath,
      JSON.stringify({
        schema: 'design-agent/building@1',
        units: 'mm',
        storey: { height: 3000 },
        floors: [
          { level: 1, name: '首层', elevation: 0, height: 3000, plan: f1 },
          { level: 2, name: '二层', elevation: 3000, height: 3000, plan_path: f2Path, plan: f2 },
          { level: 3, name: '三层', elevation: 6000, height: 3000, plan: f3 }
        ]
      }, null, 1),
      'utf8'
    )
    const edited = { ...f2, storey: { ...f2.storey, height: 3300 } }
    const res = await service.reviseFloor({ planPath: f2Path, buildingPath: bPath, level: 2, editedPlan: edited }, root)
    expect(res.ok).toBe(true)
    expect(res.warnings).toEqual([])
    const updatedBuilding = JSON.parse(readFileSync(bPath, 'utf8'))
    expect(updatedBuilding.floors.map((fl: { height: number; elevation: number }) => [fl.height, fl.elevation])).toEqual([
      [3000, 0],
      [3300, 3000],
      [3000, 6300]
    ])
    expect(res.report?.conflicts.some((c) => c.title.includes('不连续'))).toBe(false)

    // 路径与楼层号冲突时，在修改单层前即拒绝，单层与整楼文件均不被改写
    const beforeF2 = readFileSync(f2Path, 'utf8')
    const beforeB = readFileSync(bPath, 'utf8')
    await expect(
      service.reviseFloor(
        { planPath: f2Path, buildingPath: bPath, level: 3, editedPlan: { ...f2, storey: { ...f2.storey, height: 3500 } } },
        root
      )
    ).rejects.toThrow('冲突')
    expect(readFileSync(f2Path, 'utf8')).toBe(beforeF2)
    expect(readFileSync(bPath, 'utf8')).toBe(beforeB)

    // 未绑定路径且传入不存在的楼层号 9：单层保存但必须显式返回未同步告警
    const extraPath = join(root, 'floor9.plan.json')
    const f9 = makeFloor(9, 3000)
    writeFileSync(extraPath, JSON.stringify(f9, null, 1), 'utf8')
    const res9 = await service.reviseFloor(
      { planPath: extraPath, buildingPath: bPath, level: 9, editedPlan: { ...f9, storey: { ...f9.storey, height: 3400 } } },
      root
    )
    expect(res9.ok).toBe(true)
    expect(res9.warnings && res9.warnings.length > 0).toBe(true)
    expect(res9.warnings?.[0]).toContain('未同步')
    expect(readFileSync(bPath, 'utf8')).toBe(beforeB)
  }, 60000)
})
