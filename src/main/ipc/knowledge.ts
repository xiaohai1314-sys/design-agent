import { ipcMain } from 'electron'
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { IPC_CHANNELS, type DiagnosticEntry, type PriceLibraryImportResult, type PriceLibraryMetaInput } from '@shared/ipc'
import { discoverSkills } from '../../runtime/prompts'
import { importPriceLibraryFile, updatePriceLibraryMeta } from '../priceLibrary'
import { capturePreEditSnapshot, listFileSnapshots, restoreFileSnapshot } from '@shared/fileSnapshots'
import type { MainIpcDeps } from './types'
import { dialog, shell, app } from 'electron'
import { exportLogsBundle } from '../appLogger'
import { RegulationClauseService } from '../regulationClauseService'
import type { SkillSyncStateInfo } from '@shared/ipc'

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
  ipcMain.handle(
    IPC_CHANNELS.SkillsSyncNow,
    (): Promise<SkillSyncStateInfo> =>
      deps.skillSyncService?.syncNow() ??
      Promise.resolve({ status: 'disabled', updatedFiles: [], updatedSkills: [], skippedFiles: 0 })
  )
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
    deps.regulationClauseService ??= new RegulationClauseService(() =>
      store.resolveRegulationFolder()
    )
    return deps.regulationClauseService.context(value)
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
  ipcMain.handle(IPC_CHANNELS.RegulationCorpusUpdate, (_e, manifestUrl?: string) =>
    deps.regulationCorpusService
      ? deps.regulationCorpusService.update(manifestUrl)
      : Promise.resolve({ ok: false, updatedFiles: 0, removedFiles: 0, error: '语料服务未初始化' })
  )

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
