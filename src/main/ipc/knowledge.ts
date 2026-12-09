import { ipcMain } from 'electron'
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, statSync, writeFileSync } from 'node:fs'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { basename, dirname, join, relative, sep } from 'node:path'
import { IPC_CHANNELS, type DiagnosticEntry, type PriceLibraryImportResult, type PriceLibraryMetaInput, type RegulationSemanticStatus } from '@shared/ipc'
import { discoverSkills } from '../../runtime/prompts'
import {
  buildPriceLibraryTemplate,
  importPriceLibraryFile,
  readPriceLibraryItems,
  savePriceLibraryItems,
  updatePriceLibraryMeta
} from '../priceLibrary'
import { capturePreEditSnapshot, listFileSnapshots, restoreFileSnapshot } from '@shared/fileSnapshots'
import type { MainIpcDeps } from './types'
import { dialog, shell, app } from 'electron'
import { exportLogsBundle } from '../appLogger'
import { RegulationClauseService } from '../regulationClauseService'
import { buildRegSemanticIndex, getRegSemanticBuildState, regSemanticPaths } from '../regSemanticIndex'
import {
  downloadTextEmbedModel,
  getTextEmbedDownloadState,
  getTextEmbedModelReady,
  resolveTextEmbedModelDir
} from '../textEmbedModelService'
import { readRegSemanticStatus } from '../../runtime/tools/regSemanticStore'
import type { SkillSyncStateInfo } from '@shared/ipc'

const execFileAsync = promisify(execFile)

/** 知识与记忆域：任务、技能、诊断、规范库、全局偏好、造价库、文件快照 */
export function registerKnowledgeIpc(deps: MainIpcDeps): void {
  const { store, guards, requireKnownTask } = deps

  ipcMain.handle(IPC_CHANNELS.TasksRename, (_e, payload: { threadId: string; title: string }) => {
    store.updateTaskTitle(requireKnownTask(payload.threadId).id, payload.title)
    return store.listTasks()
  })
  ipcMain.handle(IPC_CHANNELS.TasksList, () => store.listTasks())
  ipcMain.handle(IPC_CHANNELS.TasksSnapshots, () => store.listTaskSnapshots())
  ipcMain.handle(
    IPC_CHANNELS.TasksCreate,
    (_e, payload: { title?: string; projectId?: string | null; rootDir?: string }) => {
      if (payload.rootDir) guards().assertWorkspaceRoot(payload.rootDir)
      return store.createTask({ ...payload, projectId: guards().assertKnownProjectId(payload.projectId) })
    }
  )
  ipcMain.handle(IPC_CHANNELS.TasksDelete, (_e, threadId: string) => {
    const id = requireKnownTask(threadId).id
    store.deleteTask(id)
    // 通知运行时释放该会话的上下文缓存（运行中则不打扰，退出后自然回收）
    if (deps.runtimeHost.running) deps.runtimeHost.send({ type: 'forget_thread', threadId: id })
  })
  ipcMain.handle(
    IPC_CHANNELS.TasksBranch,
    (_e, payload: { sourceTaskId: string; turnId: string }) => {
      const source = requireKnownTask(payload.sourceTaskId)
      const created = store.branchTask(source.id, payload.turnId)
      return created ?? null
    }
  )
  ipcMain.handle(IPC_CHANNELS.TasksReadTranscript, (_e, threadId: string) => {
    const task = requireKnownTask(threadId)
    return store.reconcileTranscriptOnRead(task.id, deps.liveRuntimeThreads.has(task.id))
  })

  ipcMain.handle(IPC_CHANNELS.SkillsList, () =>
    discoverSkills(join(deps.resourcesDir(), 'skills'), join(app.getPath('userData'), 'skills-overlay'))
  )
  ipcMain.handle(
    IPC_CHANNELS.SkillsSyncState,
    (): SkillSyncStateInfo =>
      deps.skillSyncService?.getState() ?? { status: 'disabled', updatedFiles: [], updatedSkills: [], skippedFiles: 0 }
  )
  ipcMain.handle(IPC_CHANNELS.SkillsSyncNow, async (): Promise<SkillSyncStateInfo> => {
    const service = deps.skillSyncService
    if (!service) {
      return { status: 'disabled', updatedFiles: [], updatedSkills: [], skippedFiles: 0 }
    }
    // 纳入统一任务账本：JobDock 可见；进行中重复触发直接返回当前状态
    if (deps.jobManager.findActiveByIdempotency('skill-sync', 'skill-sync')) {
      return service.getState()
    }
    const job = deps.jobManager.create({
      kind: 'skill-sync',
      title: '检查并更新技能',
      idempotencyKey: 'skill-sync',
      input: {}
    })
    deps.jobManager.report(job.id, { step: '正在检查远端技能源…' })
    try {
      const state = await service.syncNow()
      if (state.status === 'error') {
        deps.jobManager.finish(job.id, 'failed', { error: state.error ?? '技能同步失败' })
      } else {
        deps.jobManager.finish(job.id, 'succeeded')
      }
      return state
    } catch (err) {
      deps.jobManager.finish(job.id, 'failed', {
        error: err instanceof Error ? err.message : String(err)
      })
      throw err
    }
  })
  ipcMain.handle(IPC_CHANNELS.DiagnosticsRecent, (_e, rootDir?: string) => {
    const root = rootDir?.trim() ? guards().assertWorkspaceRoot(rootDir) : store.getDefaultWorkspaceRoot()
    return { rootDir: root, entries: readRecentDiagnostics(root) }
  })
  ipcMain.handle(IPC_CHANNELS.LogsExport, () => {
    // 归集所有已登记工作区（默认 + 项目 + 任务）的 diagnostics，日志打包后自动定位
    const roots = [...new Set([store.getDefaultWorkspaceRoot(), ...store.listProjects().map((p) => p.folderPath), ...store.listTasks().map((t) => t.rootDir)].filter(Boolean))]
    const res = exportLogsBundle(roots)
    if (res.ok && res.exportPath) void shell.showItemInFolder(res.exportPath)
    return res
  })
  ipcMain.handle(IPC_CHANNELS.RegulationStats, () => store.getRegulationStatsAsync())
  ipcMain.handle(IPC_CHANNELS.RegulationListDocs, async () => {
    const folder = store.resolveRegulationFolder()
    const dbPath = join(folder, '.design-agent-reg-index.db')
    const exe = join(deps.resourcesDir(), 'runtime', 'reg-indexer.exe')
    if (!folder || !existsSync(dbPath) || !existsSync(exe)) return { documents: [] }
    try {
      const { stdout } = await execFileAsync(exe, ['list', '--db', dbPath], {
        timeout: 8000,
        encoding: 'utf8',
        windowsHide: true,
        maxBuffer: 8 * 1024 * 1024
      })
      return JSON.parse(stdout) as { documents: unknown[] }
    } catch (err) {
      return { documents: [], error: err instanceof Error ? err.message : String(err) }
    }
  })
  ipcMain.handle(IPC_CHANNELS.DocumentsIndexSummary, () => {
    const configured = store.getModelSettings().documents?.folderPath?.trim()
    const folder = configured || join(app.getPath('userData'), 'documents')
    const metaPath = join(folder, '.design-agent-doc-index.meta.json')
    try {
      const parsed = JSON.parse(readFileSync(metaPath, 'utf8')) as {
        builtAt?: string
        truncated?: string
        files?: Record<
          string,
          { chunks?: number; size?: number; mtimeMs?: number; error?: string; truncated?: string }
        >
      }
      const files = Object.entries(parsed.files ?? {})
        .map(([filePath, entry]) => ({
          file: relative(folder, filePath).split(sep).join('/') || basename(filePath),
          path: filePath,
          chunks: entry.chunks ?? 0,
          size: entry.size ?? 0,
          mtimeMs: entry.mtimeMs ?? 0,
          ...(entry.error ? { error: entry.error } : {}),
          ...(entry.truncated ? { truncated: entry.truncated } : {})
        }))
        .sort((a, b) => a.file.localeCompare(b.file))
      return {
        folder,
        builtAt: parsed.builtAt ?? '',
        files,
        ...(parsed.truncated ? { truncated: parsed.truncated } : {})
      }
    } catch {
      return { folder, builtAt: '', files: [] }
    }
  })
  ipcMain.handle(IPC_CHANNELS.RegulationClauseContext, (_e, cite?: string) => {
    const value = typeof cite === 'string' ? cite.trim() : ''
    if (!value) {
      return {
        ok: false,
        cite: '',
        standardNo: '',
        standardName: '',
        clauseId: '',
        current: null,
        before: [],
        after: [],
        error: '缺少条文标识'
      }
    }
    deps.regulationClauseService ??= new RegulationClauseService(
      () => store.resolveRegulationFolder(),
      { exePath: join(deps.resourcesDir(), 'runtime', 'reg-indexer.exe') }
    )
    return deps.regulationClauseService.context(value)
  })
  ipcMain.handle(IPC_CHANNELS.RegulationCompare, (_e, cite?: string) => {
    const value = typeof cite === 'string' ? cite.trim() : ''
    if (!value) {
      return { ok: false, cite: '', current: null, error: '缺少条文标识' }
    }
    deps.regulationClauseService ??= new RegulationClauseService(
      () => store.resolveRegulationFolder(),
      { exePath: join(deps.resourcesDir(), 'runtime', 'reg-indexer.exe') }
    )
    return deps.regulationClauseService.compare(value)
  })
  ipcMain.handle(
    IPC_CHANNELS.RegulationCorpusStatus,
    () =>
      deps.regulationCorpusService?.getStatus() ??
      Promise.resolve({
        folderPath: store.resolveRegulationFolder(),
        source: 'bundled' as const,
        fileCount: 0,
        chunkCount: 0
      })
  )
  ipcMain.handle(IPC_CHANNELS.RegulationCorpusCheck, (_e, manifestUrl?: string) =>
    deps.regulationCorpusService
      ? deps.regulationCorpusService.check(manifestUrl)
      : Promise.resolve({ ok: false, manifestUrl: '', hasUpdate: false, error: '语料服务未初始化' })
  )
  ipcMain.handle(IPC_CHANNELS.RegulationCorpusUpdate, async (_e, manifestUrl?: string) => {    const service = deps.regulationCorpusService
    if (!service) {
      return { ok: false, updatedFiles: 0, removedFiles: 0, error: '语料服务未初始化' }
    }
    // 纳入统一任务账本：JobDock 可见、可取消（取消经 track 的 AbortSignal 传到下载循环）。
    // 服务内部把失败/取消都吞成 ok:false 结果，这里再抛出让账本落 failed / cancelled。
    try {
      const tracked = await deps.jobManager.track({
        kind: 'regulation-corpus-update',
        title: '更新规范语料',
        idempotencyKey: 'regulation-corpus-update',
        input: { manifestUrl },
        cancellable: true,
        execute: async ({ report, signal }) => {
          const result = await service.update(manifestUrl, {
            signal,
            onProgress: (p) => {
              report({
                step:
                  p.phase === 'download'
                    ? `下载语料 ${p.done}/${p.total}${p.file ? `：${p.file}` : ''}`
                    : `替换语料文件 ${p.done}/${p.total}`,
                progress: p.total > 0 ? (p.done / p.total) * 100 : undefined
              })
            }
          })
          if (!result.ok) throw new Error(result.error ?? '语料更新失败')
          return result
        }
      })
      if (tracked.reused) {
        return { ok: false, updatedFiles: 0, removedFiles: 0, error: '已有语料更新任务在进行中' }
      }
      return tracked.result!
    } catch (err) {
      return {
        ok: false,
        updatedFiles: 0,
        removedFiles: 0,
        error: err instanceof Error ? err.message : String(err)
      }
    }
  })

  const semanticStatus = (): RegulationSemanticStatus => {
    const userData = app.getPath('userData')
    const folder = store.resolveRegulationFolder()
    const modelDir = resolveTextEmbedModelDir(userData)
    const build = getRegSemanticBuildState()
    return {
      modelReady: getTextEmbedModelReady(modelDir),
      modelDir,
      downloading: getTextEmbedDownloadState(),
      building: build.running
        ? { phase: build.phase, done: build.done, total: build.total }
        : null,
      index: folder
        ? readRegSemanticStatus(regSemanticPaths(userData, folder).dir)
        : { ready: false, count: 0 },
      ...(build.error ? { error: build.error } : {})
    }
  }

  ipcMain.handle(IPC_CHANNELS.RegulationSemanticStatus, semanticStatus)

  ipcMain.handle(IPC_CHANNELS.RegulationSemanticDownload, (_e, mirror?: boolean) =>
    downloadTextEmbedModel(resolveTextEmbedModelDir(app.getPath('userData')), {
      mirror: Boolean(mirror)
    })
  )

  ipcMain.handle(IPC_CHANNELS.RegulationSemanticBuild, () => {
    const userData = app.getPath('userData')
    const folder = store.resolveRegulationFolder()
    if (!folder) {
      return { ok: false, count: 0, embedded: 0, reused: 0, error: '规范库目录未配置' }
    }
    const modelDir = resolveTextEmbedModelDir(userData)
    if (!getTextEmbedModelReady(modelDir)) {
      return { ok: false, count: 0, embedded: 0, reused: 0, error: '语义模型尚未下载' }
    }
    return buildRegSemanticIndex({ userData, folder, pythonExe: deps.pythonExe, modelDir })
  })

  ipcMain.handle(IPC_CHANNELS.MemoryGetGlobalPreferences, () => {
    const path = deps.globalPreferencesPath()
    return { path, content: existsSync(path) ? readFileSync(path, 'utf8') : '' }
  })
  ipcMain.handle(IPC_CHANNELS.MemorySaveGlobalPreferences, (_e, content: string) => {
    if (typeof content !== 'string') throw new Error('全局偏好内容不合法')
    if (content.length > 200_000) throw new Error('全局偏好内容过长（上限 200KB）')
    const path = deps.globalPreferencesPath()
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, content, 'utf8')
    return { ok: true }
  })

  ipcMain.handle(IPC_CHANNELS.PricingGetLibrary, () => deps.readPriceLibraryStats())
  ipcMain.handle(
    IPC_CHANNELS.PricingImportLibrary,
    async (_e, meta?: PriceLibraryMetaInput): Promise<PriceLibraryImportResult> => {
      const picked = await dialog.showOpenDialog({
        title: '选择造价单价表（Excel 或 JSON）',
        filters: [{ name: '单价表（Excel / JSON）', extensions: ['xlsx', 'json'] }],
        properties: ['openFile']
      })
      const file = picked.filePaths[0]
      if (picked.canceled || !file) return { ok: false, canceled: true }
      return importPriceLibraryFile(file, deps.priceLibraryPath(), meta)
    }
  )
  ipcMain.handle(IPC_CHANNELS.PricingGetItems, () => readPriceLibraryItems(deps.priceLibraryPath()))
  ipcMain.handle(IPC_CHANNELS.PricingSaveItems, (_e, items: Parameters<typeof savePriceLibraryItems>[1]) =>
    savePriceLibraryItems(deps.priceLibraryPath(), items ?? [])
  )
  ipcMain.handle(IPC_CHANNELS.PricingDownloadTemplate, async () => {
    const picked = await dialog.showSaveDialog({
      title: '另存单价表模板',
      defaultPath: '单价表模板.xlsx',
      filters: [{ name: 'Excel', extensions: ['xlsx'] }]
    })
    const target = picked.filePath
    if (picked.canceled || !target) return { ok: false, canceled: true }
    try {
      const buf = await buildPriceLibraryTemplate()
      writeFileSync(target, buf)
      return { ok: true, path: target }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  })

  ipcMain.handle(
    IPC_CHANNELS.PricingUpdateMeta,
    (_e, meta?: { region?: string; effectiveDate?: string }) =>
      updatePriceLibraryMeta(deps.priceLibraryPath(), meta ?? {})
  )
  ipcMain.handle(IPC_CHANNELS.PricingOpenFolder, async () => {
    const file = deps.priceLibraryPath()
    if (existsSync(file)) {
      shell.showItemInFolder(file)
      return
    }
    await shell.openPath(app.getPath('userData'))
  })

  ipcMain.handle(
    IPC_CHANNELS.FilesSaveText,
    (_e, payload: { filePath: string; content: string; rootDir?: string }) => {
      try {
        const filePath = guards().assertWorkspacePath(payload.filePath, payload.rootDir)
        capturePreEditSnapshot({
          targetPath: filePath,
          rootDir: payload.rootDir,
          sourceTool: 'manual_edit',
          summary: '工作台编辑器手动保存'
        })
        writeFileSync(filePath, payload.content, 'utf8')
        return { ok: true }
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) }
      }
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.FilesListSnapshots,
    (_e, payload: { filePath: string; rootDir?: string }) => {
      try {
        const filePath = guards().assertWorkspacePath(payload.filePath, payload.rootDir)
        return listFileSnapshots({ filePath, rootDir: payload.rootDir })
      } catch {
        // 只读预览（技能 / 规范库 / 文档库）不在工作区内，没有版本历史
        return []
      }
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.FilesRestoreSnapshot,
    (_e, payload: { filePath: string; snapshotId: string; rootDir?: string }) => {
      const filePath = guards().assertWorkspacePath(payload.filePath, payload.rootDir)
      return restoreFileSnapshot({
        filePath,
        snapshotId: payload.snapshotId,
        rootDir: payload.rootDir
      })
    }
  )
}

/** 读取工作区里运行时落盘的结构化错误诊断（最多 20 条，新的在前）；超大日志只读尾部 */
function readRecentDiagnostics(rootDir: string): DiagnosticEntry[] {
  const historyPath = join(rootDir, '.design-agent', 'diagnostics', 'errors.jsonl')
  try {
    if (!existsSync(historyPath)) return []
    const size = statSync(historyPath).size
    const tailBytes = 512 * 1024
    let text: string
    if (size > 2 * 1024 * 1024) {
      const fd = openSync(historyPath, 'r')
      try {
        const start = size - tailBytes
        const buf = Buffer.alloc(tailBytes)
        readSync(fd, buf, 0, tailBytes, start)
        text = buf.toString('utf8')
        // 尾部截断处可能不是行首，丢掉第一行残片
        const nl = text.indexOf('\n')
        if (nl >= 0) text = text.slice(nl + 1)
      } finally {
        closeSync(fd)
      }
    } else {
      text = readFileSync(historyPath, 'utf8')
    }
    const entries: DiagnosticEntry[] = []
    for (const line of text.split('\n')) {
      const t = line.trim()
      if (!t) continue
      try {
        entries.push(JSON.parse(t) as DiagnosticEntry)
      } catch {
        // 跳过损坏行
      }
    }
    return entries.slice(-20).reverse()
  } catch {
    return []
  }
}
