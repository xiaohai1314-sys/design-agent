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
})
