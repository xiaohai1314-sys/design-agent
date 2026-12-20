import { execFile, type ChildProcess } from 'node:child_process'
import { buildChildEnv } from '@shared/childEnv'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { basename, dirname, extname, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import type {
  CalibrationBuildPayload,
  CalibrationBuildResult,
  CalibrationBuildingReport,
  CalibrationDecisionPayload,
  CalibrationExportDxfResult,
  CalibrationExportGlbResult,
  CalibrationInspectResult,
  CalibrationLayerPreviewResult,
  CalibrationLayerTemplate,
  CalibrationLayerVectorsResult,
  CalibrationProgressEvent
} from '@shared/ipc'

/** 单个 Python 脚本的执行上限；超时后杀整棵进程树（含派生转换子进程） */
const PY_TIMEOUT_MS = 300000


const BUILTIN_TEMPLATES: CalibrationLayerTemplate[] = [
  {
    id: 'builtin-tangent',
    name: '天正建筑标准（WALL / DOOR / WIND）',
    builtin: true,
    description: '适用于绝大多数天正导出的 T3 施工图，含室外 GROUND / STAIR / KX 映射',
    roles: {
      WALL: 'wall',
      DOTE: 'axis',
      AXIS: 'axis',
      COLUMN: 'column',
      DOOR: 'door',
      WINDOW: 'window',
      STAIR: 'stair',
      BALCONY: 'railing',
      RAILING: 'railing',
      GROUND: 'ground',
      '2D_GROUND': 'ground',
      KX: 'canopy',
      立面墙线: 'trim'
    },
    updatedAt: 0
  },
  {
    id: 'builtin-pinyin',
    name: '国内设计院拼音缩写（QT / MC / LT）',
    builtin: true,
    description: '适用于墙体画在 QT、门窗画在 MC / 门窗、楼梯在 LT 的国内常见图纸',
    roles: {
      QT: 'wall',
      MC: 'window',
      门窗: 'window',
      ZZ: 'column',
      LT: 'stair',
      STAIR: 'stair',
      AXIS: 'axis',
      DOTE: 'axis',
      '2D_GROUND': 'ground',
      KX: 'canopy',
      立面墙线: 'trim'
    },
    updatedAt: 0
  },
  {
    id: 'builtin-aia',
    name: '国标 / AIA 建筑图层（A-WALL / A-DOOR）',
    builtin: true,
    description: '适用于英文标准前缀图层（A-WALL、A-GLAZ、A-COLS、A-GRID 等）',
    roles: {
      'A-WALL': 'wall',
      'A-COLS': 'column',
      'A-DOOR': 'door',
      'A-GLAZ': 'window',
      'A-WIND': 'window',
      'A-ROOM': 'room',
      'A-GRID': 'axis',
      'A-STAIR': 'stair',
      'A-RAIL': 'railing'
    },
    updatedAt: 0
  }
]

const ROLE_TO_FLAG: Record<string, string> = {
  wall: '--wall-layer',
  door: '--door-layer',
  window: '--window-layer',
  room: '--room-layer',
  column: '--column-layer',
  axis: '--axis-layer',
  stair: '--stair-layer',
  railing: '--railing-layer',
  ground: '--ground-layer',
  canopy: '--canopy-layer',
  trim: '--trim-layer'
}

export class CalibrationService {
  private readonly pythonExe: string
  private readonly scriptsDir: string
  private readonly templatesFile: string
  private readonly running = new Map<ChildProcess, AbortSignal | undefined>()
  /** 仅标记用户/退出触发的显式取消，避免 300s 超时杀进程被误判为「已取消」 */
  private readonly cancelledProcs = new WeakSet<ChildProcess>()
  private cancelEpoch = 0

  constructor(options: {
    pythonExe: string
    skillsRoot: string
    userDataDir: string
    /** 长任务分步进度回调（主进程广播到渲染进程；失败不影响主流程） */
    onProgress?: (ev: CalibrationProgressEvent) => void
  }) {
    this.pythonExe = options.pythonExe
    this.scriptsDir = join(options.skillsRoot, 'cad', 'scripts')
    this.templatesFile = join(options.userDataDir, 'layer-templates.json')
    this.onProgress = options.onProgress
  }

  private readonly onProgress?: (ev: CalibrationProgressEvent) => void

  private progress(ev: Omit<CalibrationProgressEvent, 'at'>): void {
    try {
      this.onProgress?.({ ...ev, at: Date.now() })
    } catch {
      // 进度广播失败不影响主流程
    }
  }

  /** 取消所有正在运行的校准 Python 子进程树（长任务常需数分钟，Windows 上需杀整棵进程树） */
  cancelAll(includeBuilds = true): number {
    if (includeBuilds) this.cancelEpoch += 1
    let n = 0
    for (const [child, signal] of this.running) {
      if (!includeBuilds && signal) continue
      if (child.killed || child.exitCode !== null) continue
      this.cancelledProcs.add(child)
      this.killProcessTree(child)
      n += 1
    }
    return n
  }

  /** 杀整棵进程树：Windows 用 taskkill /T，其余平台 kill 直接子进程 */
  private killProcessTree(child: ChildProcess): void {
    if (child.killed || child.exitCode !== null) return
    if (process.platform === 'win32' && child.pid) {
      execFile('taskkill', ['/F', '/T', '/PID', String(child.pid)], { windowsHide: true, env: buildChildEnv(process.env) }, () => {})
    } else {
      child.kill()
    }
  }

  private assertNotCancelled(epoch: number): void {
    if (this.cancelEpoch !== epoch) throw new Error('校准任务已取消')
  }

  private readBackdropPath(prepPath: string): string | null {
    try {
      const parsed = JSON.parse(readFileSync(prepPath, 'utf8')) as { image?: unknown }
      if (typeof parsed.image === 'string' && parsed.image && existsSync(parsed.image)) {
        return parsed.image
      }
    } catch {
      // ignore invalid review json
    }
    return null
  }

  private async runPy(script: string, args: string[], cwd: string, signal?: AbortSignal): Promise<{ code: number; stdout: string; stderr: string }> {
    let childRef: ChildProcess | null = null
    let timedOut = false
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      const { stdout, stderr } = await new Promise<{ stdout: string; stderr: string }>((resolve, reject) => {
        const child = execFile(
          this.pythonExe,
          [join(this.scriptsDir, script), ...args],
          {
            cwd,
            encoding: 'utf8',
            windowsHide: true,
            maxBuffer: 32 * 1024 * 1024,
            env: buildChildEnv(process.env, { PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' })
          },
          (err, out, errOut) => {
            if (timer) clearTimeout(timer)
            signal?.removeEventListener('abort', abort)
            this.running.delete(child)
            if (err) reject(Object.assign(err, { stdout: out, stderr: errOut }))
            else resolve({ stdout: out ?? '', stderr: errOut ?? '' })
          }
        )
        childRef = child
        this.running.set(child, signal)
        const abort = (): void => {
          this.cancelledProcs.add(child)
          this.killProcessTree(child)
        }
        signal?.addEventListener('abort', abort, { once: true })
        if (signal?.aborted) abort()
        // execFile 自带 timeout 只杀直接子进程；手动计时并杀整棵进程树，
        // 避免 Python 卡死时其派生的转换子进程成为孤儿
        timer = setTimeout(() => {
          timedOut = true
          this.killProcessTree(child)
        }, PY_TIMEOUT_MS)
      })
      return { code: 0, stdout: stdout ?? '', stderr: stderr ?? '' }
    } catch (err) {
      const e = err as { code?: number | string; stdout?: string; stderr?: string; message?: string; killed?: boolean }
      const cancelled = childRef !== null && this.cancelledProcs.has(childRef)
      return {
        code: typeof e.code === 'number' ? e.code : 1,
        stdout: e.stdout ?? '',
        stderr: cancelled
          ? '校准任务已取消'
          : timedOut || e.killed
            ? '脚本执行超时（300 秒）'
            : (e.stderr ?? e.message ?? '脚本执行失败')
      }
    }
  }

  private parseJsonStdout<T>(res: { code: number; stdout: string; stderr: string }, action: string): T {
    if (res.code !== 0) {
      throw new Error(`${action}失败：${(res.stderr || res.stdout || '未知错误').trim()}`)
    }
    const text = res.stdout.trim()
    const idx = text.indexOf('{')
    if (idx < 0) throw new Error(`${action}未返回有效 JSON：${text.slice(0, 200)}`)
    return JSON.parse(text.slice(idx)) as T
  }

  private calibrationDir(workRoot: string): string {
    const dir = join(workRoot, '.design-agent', 'calibration')
    mkdirSync(dir, { recursive: true })
    return dir
  }

  private plansDir(workRoot: string): string {
    const dir = join(workRoot, '.design-agent', 'plans')
    mkdirSync(dir, { recursive: true })
    return dir
  }

  // ---------------- 图层映射模板 ----------------

  private readCustomTemplates(): CalibrationLayerTemplate[] {
    if (!existsSync(this.templatesFile)) return []
    try {
      const raw = JSON.parse(readFileSync(this.templatesFile, 'utf8'))
      return Array.isArray(raw) ? raw : []
    } catch {
      return []
    }
  }

  private writeCustomTemplates(list: CalibrationLayerTemplate[]): void {
    mkdirSync(dirname(this.templatesFile), { recursive: true })
    writeFileSync(this.templatesFile, JSON.stringify(list, null, 2), 'utf8')
  }

  listTemplates(): CalibrationLayerTemplate[] {
    return [...this.readCustomTemplates(), ...BUILTIN_TEMPLATES]
  }

  saveTemplate(input: { id?: string; name: string; description?: string; roles: Record<string, string> }): CalibrationLayerTemplate[] {
    const name = input.name.trim()
    if (!name) throw new Error('模板名称不能为空')
    const cleanRoles: Record<string, string> = {}
    for (const [layer, role] of Object.entries(input.roles ?? {})) {
      if (layer.trim() && role.trim() && ROLE_TO_FLAG[role.trim()]) {
        cleanRoles[layer.trim()] = role.trim()
      }
    }
    const list = this.readCustomTemplates()
    const existingIdx = input.id
      ? list.findIndex((t) => t.id === input.id)
      : list.findIndex((t) => t.name === name)
    const entry: CalibrationLayerTemplate = {
      id: existingIdx >= 0 ? list[existingIdx].id : `tpl-${randomUUID().slice(0, 8)}`,
      name,
      description: input.description?.trim() || `自定义映射（${Object.keys(cleanRoles).length} 个图层）`,
      roles: cleanRoles,
      updatedAt: Date.now()
    }
    if (existingIdx >= 0) list[existingIdx] = entry
    else list.unshift(entry)
    this.writeCustomTemplates(list)
    return this.listTemplates()
  }

  deleteTemplate(id: string): CalibrationLayerTemplate[] {
    const list = this.readCustomTemplates().filter((t) => t.id !== id)
    this.writeCustomTemplates(list)
    return this.listTemplates()
  }

  // ---------------- Step 1: 体检与分幅 ----------------

  async inspect(filePath: string, workRoot: string): Promise<CalibrationInspectResult> {
    const thumbsDir = join(this.calibrationDir(workRoot), 'thumbs')
    mkdirSync(thumbsDir, { recursive: true })
    const res = await this.runPy('plan_calibrate.py', ['inspect', filePath, '--thumbs-dir', thumbsDir], workRoot)
    return this.parseJsonStdout<CalibrationInspectResult>(res, '图纸体检')
  }

  // ---------------- Step 2: 图层预览与悬停轻量矢量 ----------------

  async layerPreview(filePath: string, frame: string | undefined, workRoot: string): Promise<CalibrationLayerPreviewResult> {
    const previewsDir = join(this.calibrationDir(workRoot), 'previews')
    mkdirSync(previewsDir, { recursive: true })
    const args = ['layer-preview', filePath, '--out-dir', previewsDir]
    if (frame && frame !== '__full__') args.push('--frame', frame)
    const res = await this.runPy('plan_calibrate.py', args, workRoot)
    return this.parseJsonStdout<CalibrationLayerPreviewResult>(res, '图层底图预览')
  }

  async layerVectors(filePath: string, frame: string | undefined, layer: string, workRoot: string): Promise<CalibrationLayerVectorsResult> {
    const args = ['layer-vectors', filePath, '--layer', layer]
    if (frame && frame !== '__full__') args.push('--frame', frame)
    const res = await this.runPy('plan_calibrate.py', args, workRoot)
    return this.parseJsonStdout<CalibrationLayerVectorsResult>(res, '按需拉取图层全量线段')
  }

  /** 从校准后的 plan.json / building.json 生成同名 .glb 白模（不需要 SketchUp）。 */
  async exportGlb(sourcePath: string, workRoot: string): Promise<CalibrationExportGlbResult> {
    if (!/\.(plan|building)\.json$/i.test(sourcePath)) {
      throw new Error('只能从 .plan.json 或 .building.json 导出 GLB，请先完成校准')
    }
    this.progress({ action: 'export-glb', stage: 'export', label: '正在生成 GLB 白模…' })
    const res = await this.runPy('plan_export_glb.py', ['--input', sourcePath], workRoot)
    return this.parseJsonStdout<CalibrationExportGlbResult>(res, '导出 GLB 白模')
  }

  // ---------------- Step 2 → Step 3: 提取并整楼校准体检 ----------------

  private layerFlagsFromMap(layerRoles: Record<string, string>): string[] {
    const byRole: Record<string, string[]> = {}
    for (const [lname, role] of Object.entries(layerRoles ?? {})) {
      if (role && ROLE_TO_FLAG[role]) {
        byRole[role] = byRole[role] ?? []
        byRole[role].push(lname)
      }
    }
    const args: string[] = []
    for (const [role, names] of Object.entries(byRole)) {
      if (names.length > 0) args.push(ROLE_TO_FLAG[role], names.join(','))
    }
    return args
  }

  async build(
    payload: CalibrationBuildPayload,
    workRoot: string,
    task?: { signal: AbortSignal; report: (p: { step: string }) => void }
  ): Promise<CalibrationBuildResult> {
    if (!payload.planEntries?.length) {
      throw new Error('请至少勾选 1 个平面图幅后再开始提取')
    }
    const epoch = this.cancelEpoch
    const check = (): void => {
      this.assertNotCancelled(epoch)
      if (task?.signal.aborted) throw new Error('校准任务已取消')
    }
    const progress = (ev: Omit<CalibrationProgressEvent, 'at'>): void => {
      check()
      task?.report({ step: ev.label })
      this.progress({ ...ev, requestId: payload.requestId })
    }
    check()
    // 给 roof 分配紧接最高楼层的数字层号，便于 plan_building --use-plan 精确匹配
    const numericLevels = payload.planEntries
      .map((e) => (typeof e.level === 'number' ? e.level : null))
      .filter((n): n is number => n !== null)
    if (new Set(numericLevels).size !== numericLevels.length) {
      throw new Error('楼层编号重复，请为每个平面分配独立楼层')
    }
    let nextRoofLevel = (numericLevels.length ? Math.max(...numericLevels) : 0) + 1

    // 构建只创建新版本。历史审核、整楼、底图和导出文件均留在原目录。
    const plansDir = mkdtempSync(join(this.plansDir(workRoot), 'build-'))
    const reviewDir = join(plansDir, 'review')
    mkdirSync(reviewDir, { recursive: true })

    const layerArgs = this.layerFlagsFromMap(payload.layerRoles)
    const logs = [`新版本目录：${plansDir}。旧版审核结果保留在原路径，新版需重新确认。`]

    const resolvedPlans: Array<{
      entry: CalibrationBuildPayload['planEntries'][number]
      levelNum: number
      isRoof: boolean
      planPath: string
      prepPath: string
      backdropPath: string | null
    }> = []

    for (const [planIdx, entry] of payload.planEntries.entries()) {
      check()
      progress({
        action: 'build',
        stage: 'extract',
        label: `正在提取第 ${planIdx + 1}/${payload.planEntries.length} 层：${entry.label || '未命名图幅'}`,
        index: planIdx + 1,
        total: payload.planEntries.length
      })
      const isRoof = entry.level === 'roof'
      const levelNum = isRoof ? nextRoofLevel++ : Number(entry.level)
      const stem = basename(entry.file, extname(entry.file)).replace(/[^\w\u4e00-\u9fa5-]+/g, '_')
      const frameTag = entry.frame && entry.frame !== '__full__' ? `.${entry.frame.replace(/[^\w-]/g, '_')}` : ''
      const planPath = join(plansDir, `${stem}.L${levelNum}${frameTag}.plan.json`)

      const extArgs = [entry.file, '--out', planPath, ...layerArgs]
      if (entry.frame && entry.frame !== '__full__') extArgs.push('--frame', entry.frame)
      if (payload.defaultHeight) extArgs.push('--height', String(payload.defaultHeight))
      if (payload.buildingType) extArgs.push('--building-type', payload.buildingType)

      const extRes = await this.runPy('plan_extract.py', extArgs, workRoot, task?.signal)
      check()
      logs.push(`[提取 ${entry.label || `L${levelNum}`}] ${extRes.stdout.trim() || extRes.stderr.trim()}`)
      if (extRes.code !== 0 || !existsSync(planPath)) {
        throw new Error(`提取「${entry.label || entry.frame}」失败：${(extRes.stderr || extRes.stdout).trim()}`)
      }

      progress({
        action: 'build',
        stage: 'review-prep',
        label: `正在生成「${entry.label || '图幅'}」审核底图…`,
        index: planIdx + 1,
        total: payload.planEntries.length
      })
      const prepRes = await this.runPy('plan_review_prep.py', ['--plan', planPath, '--out-dir', reviewDir], workRoot, task?.signal)
      check()
      const planStem = basename(planPath).replace(/\.plan\.json$/i, '').replace(/\.json$/i, '')
      const prepPath = join(reviewDir, `${planStem}.review.json`)
      if (prepRes.code !== 0 || !existsSync(prepPath)) {
        throw new Error(`生成审核底图失败：${(prepRes.stderr || prepRes.stdout).trim()}`)
      }
      resolvedPlans.push({
        entry,
        levelNum,
        isRoof,
        planPath,
        prepPath,
        backdropPath: this.readBackdropPath(prepPath)
      })
    }

    const primaryFile = payload.planEntries[0].file
    const primaryStem = basename(primaryFile, extname(primaryFile)).replace(/[^\w\u4e00-\u9fa5-]+/g, '_')
    const hasElevs = (payload.elevEntries ?? []).length > 0
    const isBuilding = resolvedPlans.length > 1 || hasElevs

    let outputPath = resolvedPlans[0].planPath
    if (isBuilding) {
      outputPath = join(plansDir, `${primaryStem}.calibrated.building.json`)
      const bArgs: string[] = [primaryFile, '--out', outputPath]
      for (const item of resolvedPlans) {
        const frameArg = item.entry.frame && item.entry.frame !== '__full__' ? item.entry.frame : `L${item.levelNum}`
        bArgs.push('--level', `${item.isRoof ? 'roof' : item.levelNum}=${frameArg}`)
        bArgs.push('--use-plan', `${item.levelNum}=${item.planPath}`)
      }
      if (payload.buildingType) bArgs.push('--building-type', payload.buildingType)

      // 挂载用户选中的立面/剖面图幅（同文件用 --elev-frame，跨文件用 --elev-file）
      const sameFileElevFrames: string[] = []
      const externalElevFiles = new Set<string>()
      for (const ev of payload.elevEntries ?? []) {
        if (ev.file === primaryFile && ev.frame && ev.frame !== '__full__') {
          sameFileElevFrames.push(ev.frame)
        } else {
          externalElevFiles.add(ev.file)
        }
      }
      if (sameFileElevFrames.length > 0) {
        for (const fid of sameFileElevFrames) bArgs.push('--elev-frame', fid)
      } else if (externalElevFiles.size > 0) {
        bArgs.push('--no-auto-elev')
      }
      for (const ef of externalElevFiles) bArgs.push('--elev-file', ef)

      progress({ action: 'build', stage: 'building-merge', label: '正在合并整楼并做立面校准…' })
      const bRes = await this.runPy('plan_building.py', bArgs, workRoot, task?.signal)
      check()
      logs.push(`[整楼校准] ${bRes.stdout.trim() || bRes.stderr.trim()}`)
      if (bRes.code !== 0 || !existsSync(outputPath)) {
        throw new Error(`整楼合并与立面校准失败：${(bRes.stderr || bRes.stdout).trim()}`)
      }

      // 将各层的 plan_path 写进 building.json，并把立面校准后的层高/窗台回写到对应单层 plan.json
      const bJson = JSON.parse(readFileSync(outputPath, 'utf8')) as { floors?: Array<Record<string, unknown>> }
      for (const fl of bJson.floors ?? []) {
        const match = resolvedPlans.find((r) => r.levelNum === Number(fl.level))
        if (match) {
          fl.plan_path = match.planPath
          const flPlan = fl.plan as Record<string, unknown> | undefined
          if (flPlan && existsSync(match.planPath)) {
            writeFileSync(match.planPath, JSON.stringify(flPlan, null, 1) + '\n', 'utf8')
          }
        }
      }
      writeFileSync(outputPath, JSON.stringify(bJson, null, 1) + '\n', 'utf8')
    }

    check()
    progress({ action: 'build', stage: 'diagnose', label: '正在做平立剖体检…' })
    const diagRes = await this.runPy('plan_calibrate.py', ['diagnose-building', '--building', outputPath], workRoot, task?.signal)
    check()
    const report = this.parseJsonStdout<CalibrationBuildingReport>(diagRes, '平立剖体检')

    return {
      ok: true,
      outputPath,
      isBuilding,
      floorPlans: resolvedPlans.map((r) => ({
        level: r.levelNum,
        name: r.entry.label || (r.isRoof ? '屋顶层' : `${r.levelNum}F`),
        planPath: r.planPath,
        prepPath: r.prepPath,
        backdropPath: r.backdropPath
      })),
      report,
      log: logs.join('\n')
    }
  }

  // ---------------- Step 3: 应用平立剖裁决与平移微调 ----------------

  async applyDecisions(outputPath: string, decisions: CalibrationDecisionPayload, workRoot: string): Promise<CalibrationBuildingReport> {
    const tmpFile = join(this.calibrationDir(workRoot), `decisions-${Date.now()}.json`)
    writeFileSync(tmpFile, JSON.stringify(decisions, null, 2), 'utf8')
    this.progress({ action: 'apply-decisions', stage: 'apply', label: '正在应用校准裁决…' })
    try {
      const res = await this.runPy(
        'plan_calibrate.py',
        ['apply-decisions', '--building', outputPath, '--decisions', tmpFile],
        workRoot
      )
      return this.parseJsonStdout<CalibrationBuildingReport>(res, '应用校准裁决')
    } finally {
      try {
        unlinkSync(tmpFile)
      } catch {
        // ignore
      }
    }
  }

  // ---------------- Step 4: 单层精修确认 / 重新识别并同步回 building.json ----------------

  private async assertFloorSyncValid(
    planPath: string,
    buildingPath: string | undefined,
    level: number | undefined,
    workRoot: string
  ): Promise<void> {
    if (!buildingPath || !existsSync(buildingPath) || !existsSync(planPath)) return
    const args = ['sync-floor', '--building', buildingPath, '--plan', planPath, '--check-only']
    if (level !== undefined) args.push('--level', String(level))
    const res = await this.runPy('plan_calibrate.py', args, workRoot)
    if (res.code !== 0) {
      throw new Error(`楼层与整楼映射冲突，已取消保存：${(res.stderr || res.stdout).trim()}`)
    }
  }

  private async syncFloorBackToBuilding(
    planPath: string,
    buildingPath: string | undefined,
    level: number | undefined,
    workRoot: string
  ): Promise<string | null> {
    if (!buildingPath || !existsSync(buildingPath) || !existsSync(planPath)) return null
    try {
      const args = ['sync-floor', '--building', buildingPath, '--plan', planPath]
      if (level !== undefined) args.push('--level', String(level))
      const res = await this.runPy('plan_calibrate.py', args, workRoot)
      if (res.code !== 0) {
        return `单层已保存，但 building.json 里第 ${level ?? '?'} 层没同步上：${(res.stderr || res.stdout).trim()}`
      }
      const raw = res.stdout.trim()
      if (raw) {
        try {
          const parsed = JSON.parse(raw) as { synced?: boolean; reason?: string }
          if (parsed.synced === false) {
            const detail = parsed.reason || `未找到匹配楼层（level=${level ?? '?'}）`
            return `单层平面已保存，但 building.json 未同步：${detail}`
          }
        } catch {
          return `单层平面已保存，但 building.json 同步返回无法解析：${raw}`
        }
      }
      return null
    } catch (err) {
      // 不能静默吞掉：building.json 里这一层还是旧数据，后面建模型会用到它
      return `单层已保存，但 building.json 里第 ${level ?? '?'} 层没同步上：${err instanceof Error ? err.message : String(err)}`
    }
  }

  // ---------------- 导出标准分层 DXF ----------------

  async exportDxf(outputPath: string, workRoot: string, levels?: string): Promise<CalibrationExportDxfResult> {
    const args = ['export-dxf', '--building', outputPath]
    if (levels?.trim()) args.push('--levels', levels.trim())
    this.progress({ action: 'export-dxf', stage: 'export', label: '正在导出标准分层 DXF…' })
    const res = await this.runPy('plan_calibrate.py', args, workRoot)
    return this.parseJsonStdout<CalibrationExportDxfResult>(res, '导出 DXF')
  }

  async reviseFloor(
    payload: { planPath: string; buildingPath?: string; level?: number; editedPlan: Record<string, unknown> },
    workRoot: string
  ): Promise<{ ok: boolean; prepPath: string; backdropPath: string | null; summary: string; report?: CalibrationBuildingReport; warnings?: string[] }> {
    const epoch = this.cancelEpoch
    await this.assertFloorSyncValid(payload.planPath, payload.buildingPath, payload.level, workRoot)
    this.assertNotCancelled(epoch)
    const editedPath = join(dirname(payload.planPath), `${basename(payload.planPath, '.json')}.edited.json`)
    writeFileSync(editedPath, JSON.stringify(payload.editedPlan, null, 1), 'utf8')
    try {
      this.progress({ action: 'revise-floor', stage: 'merge', label: '正在合入精修修改…' })
      const revRes = await this.runPy('plan_revise.py', ['--plan', payload.planPath, '--edited', editedPath], workRoot)
      this.assertNotCancelled(epoch)
      if (revRes.code !== 0) {
        throw new Error(`合入精修失败：${(revRes.stderr || revRes.stdout).trim()}`)
      }
      const syncWarning = await this.syncFloorBackToBuilding(payload.planPath, payload.buildingPath, payload.level, workRoot)
      this.assertNotCancelled(epoch)
      const reviewDir = join(dirname(payload.planPath), 'review')
      this.progress({ action: 'revise-floor', stage: 'review-prep', label: '正在刷新审核视图…' })
      const prepRes = await this.runPy('plan_review_prep.py', ['--plan', payload.planPath, '--out-dir', reviewDir], workRoot)
      this.assertNotCancelled(epoch)
      const stem = basename(payload.planPath).replace(/\.plan\.json$/i, '').replace(/\.json$/i, '')
      const prepPath = join(reviewDir, `${stem}.review.json`)
      if (prepRes.code !== 0) {
        throw new Error(`刷新审核视图失败：${(prepRes.stderr || prepRes.stdout).trim()}`)
      }
      let report: CalibrationBuildingReport | undefined
      this.progress({ action: 'floor', stage: 'diagnose', label: '正在刷新体检报告…' })
      const diagTarget = payload.buildingPath && existsSync(payload.buildingPath) ? payload.buildingPath : payload.planPath
      const diagRes = await this.runPy('plan_calibrate.py', ['diagnose-building', '--building', diagTarget], workRoot)
      if (diagRes.code === 0) {
        report = this.parseJsonStdout<CalibrationBuildingReport>(diagRes, '刷新体检报告')
      }
      return {
        ok: true,
        prepPath,
        backdropPath: this.readBackdropPath(prepPath),
        summary: revRes.stdout.trim(),
        report,
        warnings: syncWarning ? [syncWarning] : []
      }
    } finally {
      try {
        unlinkSync(editedPath)
      } catch {
        // ignore
      }
    }
  }

  async reextractFloor(
    payload: { planPath: string; buildingPath?: string; level?: number; layers: Record<string, string[]> },
    workRoot: string
  ): Promise<{ ok: boolean; prepPath: string; backdropPath: string | null; summary: string; report?: CalibrationBuildingReport; warnings?: string[] }> {
    const epoch = this.cancelEpoch
    await this.assertFloorSyncValid(payload.planPath, payload.buildingPath, payload.level, workRoot)
    this.assertNotCancelled(epoch)
    const curPlan = JSON.parse(readFileSync(payload.planPath, 'utf8')) as {
      source?: { file?: string; frame?: string }
      storey?: { height?: number; height_source?: string }
      review?: { status?: string }
      building_type?: string
    }
    if (curPlan.review?.status === 'confirmed') {
      throw new Error('这层已经人工审核。请返回图层选择重新构建，新版本会保留在独立目录。')
    }
    const srcFile = curPlan.source?.file
    if (!srcFile || !existsSync(srcFile)) {
      throw new Error('原 CAD 图纸文件不存在，无法重新提取')
    }
    const args: string[] = [srcFile, '--out', payload.planPath]
    if (curPlan.source?.frame && curPlan.source.frame !== '__full__') args.push('--frame', curPlan.source.frame)
    if (curPlan.storey?.height && curPlan.storey.height_source !== 'default') args.push('--height', String(curPlan.storey.height))
    if (curPlan.building_type) args.push('--building-type', curPlan.building_type)
    for (const [role, names] of Object.entries(payload.layers ?? {})) {
      if (ROLE_TO_FLAG[role] && Array.isArray(names) && names.length > 0) {
        args.push(ROLE_TO_FLAG[role], names.join(','))
      }
    }
    this.progress({ action: 'reextract-floor', stage: 'extract', label: '正在重新识别楼层图元…' })
    const extRes = await this.runPy('plan_extract.py', args, workRoot)
    this.assertNotCancelled(epoch)
    if (extRes.code !== 0) {
      throw new Error(`重新识别失败：${(extRes.stderr || extRes.stdout).trim()}`)
    }
    const syncWarning = await this.syncFloorBackToBuilding(payload.planPath, payload.buildingPath, payload.level, workRoot)
    this.assertNotCancelled(epoch)
    const reviewDir = join(dirname(payload.planPath), 'review')
    this.progress({ action: 'reextract-floor', stage: 'review-prep', label: '正在刷新审核视图…' })
    const prepRes = await this.runPy('plan_review_prep.py', ['--plan', payload.planPath, '--out-dir', reviewDir], workRoot)
    this.assertNotCancelled(epoch)
    if (prepRes.code !== 0) {
      throw new Error(`刷新审核视图失败：${(prepRes.stderr || prepRes.stdout).trim()}`)
    }
    const stem = basename(payload.planPath).replace(/\.plan\.json$/i, '').replace(/\.json$/i, '')
    const prepPath = join(reviewDir, `${stem}.review.json`)
    let report: CalibrationBuildingReport | undefined
    const diagTarget = payload.buildingPath && existsSync(payload.buildingPath) ? payload.buildingPath : payload.planPath
    const diagRes = await this.runPy('plan_calibrate.py', ['diagnose-building', '--building', diagTarget], workRoot)
    if (diagRes.code === 0) {
      report = this.parseJsonStdout<CalibrationBuildingReport>(diagRes, '刷新体检报告')
    }
    return {
      ok: true,
      prepPath,
      backdropPath: this.readBackdropPath(prepPath),
      summary: extRes.stdout.trim(),
      report,
      warnings: syncWarning ? [syncWarning] : []
    }
  }
}
