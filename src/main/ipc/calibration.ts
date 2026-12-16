import { createHash } from 'node:crypto'
import { dialog, ipcMain } from 'electron'
import { basename, join, resolve } from 'node:path'
import { existsSync, mkdirSync, statSync } from 'node:fs'
import { IPC_CHANNELS } from '@shared/ipc'
import { workRootFromProduct } from '../calibrationPaths'
import type { MainIpcDeps } from './types'

/** 图纸校准台域：校准挑选/检查/图层预览/模板/构建/决策/楼层修正/导出 */
export function registerCalibrationIpc(deps: MainIpcDeps): void {
  const { calibrationService, guards, assertAuthorizedReadPath, pickedFiles } = deps


  const resolveCalibrationRoot = (rootDir?: string): string => {
    if (rootDir?.trim()) return guards().assertWorkspaceRoot(rootDir)
    // 首页无活动任务时落在默认工作区根下的 _calibration，保证仍在 workspaceRoots() 授权范围内
    const fallback = join(deps.store.getDefaultWorkspaceRoot(), '_calibration')
    mkdirSync(fallback, { recursive: true })
    return fallback
  }

  ipcMain.handle(IPC_CHANNELS.CalibrationPickFiles, async () => {
    const mainWindow = deps.getMainWindow()
    if (!mainWindow) return []
    const res = await dialog.showOpenDialog(mainWindow, {
      title: '选择待校准的 CAD 图纸（支持多选）',
      properties: ['openFile', 'multiSelections'],
      filters: [
        { name: 'CAD 图纸 (DWG / DXF)', extensions: ['dwg', 'dxf'] },
        { name: '所有文件', extensions: ['*'] }
      ]
    })
    if (res.canceled) return []
    const out: Array<{ path: string; name: string }> = []
    for (const p of res.filePaths) {
      try {
        if (!statSync(p).isFile()) continue
        const resolved = resolve(p)
        pickedFiles.add(resolved)
        out.push({ path: resolved, name: basename(resolved) })
      } catch {
        // ignore unreadable
      }
    }
    return out
  })

  ipcMain.handle(
    IPC_CHANNELS.CalibrationInspect,
    async (_e, payload: { filePath: string; rootDir?: string }) => {
      const target = assertAuthorizedReadPath(payload.filePath)
      const workRoot = resolveCalibrationRoot(payload.rootDir)
      return calibrationService.inspect(target, workRoot)
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.CalibrationLayerPreview,
    async (_e, payload: { filePath: string; frame?: string; rootDir?: string }) => {
      const target = assertAuthorizedReadPath(payload.filePath)
      const workRoot = resolveCalibrationRoot(payload.rootDir)
      return calibrationService.layerPreview(target, payload.frame, workRoot)
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.CalibrationLayerVectors,
    async (_e, payload: { filePath: string; frame?: string; layer: string; rootDir?: string }) => {
      const target = assertAuthorizedReadPath(payload.filePath)
      const workRoot = resolveCalibrationRoot(payload.rootDir)
      return calibrationService.layerVectors(target, payload.frame, payload.layer, workRoot)
    }
  )

  ipcMain.handle(IPC_CHANNELS.CalibrationListTemplates, () => calibrationService.listTemplates())

  ipcMain.handle(
    IPC_CHANNELS.CalibrationSaveTemplate,
    (_e, template: { id?: string; name: string; description?: string; roles: Record<string, string> }) =>
      calibrationService.saveTemplate(template)
  )

  ipcMain.handle(IPC_CHANNELS.CalibrationDeleteTemplate, (_e, id: string) =>
    calibrationService.deleteTemplate(id)
  )

  ipcMain.handle(
    IPC_CHANNELS.CalibrationBuild,
    async (_e, payload: import('@shared/ipc').CalibrationBuildPayload) => {
      const workRoot = resolveCalibrationRoot(payload.rootDir)
      const checkedPayload = {
        ...payload,
        planEntries: (payload.planEntries ?? []).map((e) => ({ ...e, file: assertAuthorizedReadPath(e.file) })),
        elevEntries: (payload.elevEntries ?? []).map((e) => ({ ...e, file: assertAuthorizedReadPath(e.file) }))
      }
      const version = (file: string): number[] => {
        const st = statSync(file)
        return [st.size, st.mtimeMs]
      }
      const fingerprint = createHash('sha256').update(JSON.stringify([
        workRoot, checkedPayload.defaultHeight, checkedPayload.buildingType,
        Object.entries(checkedPayload.layerRoles ?? {}).sort(([a], [b]) => a.localeCompare(b)),
        checkedPayload.planEntries.map(e => [e.file, version(e.file), e.frame, e.level]),
        checkedPayload.elevEntries.map(e => [e.file, version(e.file), e.frame, e.kind])
      ])).digest('hex')
      const tracked = await deps.jobManager.track({
        kind: 'calibration-build',
        title: '图纸校准构建',
        idempotencyKey: `calibration-build:${fingerprint}`,
        input: { workRoot, payload: checkedPayload },
        cancellable: true,
        execute: async (task) => calibrationService.build(checkedPayload, workRoot, task),
        artifactOf: (result) => result.outputPath
      })
      if (tracked.reused) throw new Error('相同图幅的校准构建已在进行中，请稍候')
      return tracked.result!
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.CalibrationApplyDecisions,
    async (
      _e,
      payload: { outputPath: string; decisions: import('@shared/ipc').CalibrationDecisionPayload }
    ) => {
      const target = guards().assertWritableWorkspacePath(payload.outputPath)
      return calibrationService.applyDecisions(target, payload.decisions, workRootFromProduct(target))
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.CalibrationReviseFloor,
    async (
      _e,
      payload: { planPath: string; buildingPath?: string; level?: number; editedPlan: Record<string, unknown> }
    ) => {
      const target = guards().assertWritableWorkspacePath(payload.planPath)
      const bPath = payload.buildingPath ? guards().assertWritableWorkspacePath(payload.buildingPath) : undefined
      return calibrationService.reviseFloor(
        { ...payload, planPath: target, buildingPath: bPath },
        workRootFromProduct(target)
      )
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.CalibrationReextractFloor,
    async (
      _e,
      payload: { planPath: string; buildingPath?: string; level?: number; layers: Record<string, string[]> }
    ) => {
      const target = guards().assertWritableWorkspacePath(payload.planPath)
      const bPath = payload.buildingPath ? guards().assertWritableWorkspacePath(payload.buildingPath) : undefined
      return calibrationService.reextractFloor(
        { ...payload, planPath: target, buildingPath: bPath },
        workRootFromProduct(target)
      )
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.CalibrationExportDxf,
    async (_e, payload: { outputPath: string; levels?: string }) => {
      const target = guards().assertWritableWorkspacePath(payload.outputPath)
      return calibrationService.exportDxf(target, workRootFromProduct(target), payload.levels)
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.CalibrationExportGlb,
    async (_e, payload: { sourcePath: string }) => {
      const source = guards().assertWritableWorkspacePath(payload.sourcePath)
      return calibrationService.exportGlb(source, workRootFromProduct(source))
    }
  )

  ipcMain.handle(IPC_CHANNELS.CalibrationCancel, (_e, requestId?: string) => {
    // 未带请求号的检查和导出不得中止其他窗口或后台续跑中的构建。
    if (!requestId) return { ok: true, cancelled: calibrationService.cancelAll(false) }
    const job = deps.jobManager.list().find(j => j.kind === 'calibration-build' &&
      j.status === 'running' && (j.input as { payload?: { requestId?: string } })?.payload?.requestId === requestId)
    return { ok: true, cancelled: job && deps.jobManager.cancel(job.id) ? 1 : 0 }
  })
}
