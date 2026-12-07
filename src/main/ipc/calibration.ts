import { dialog, ipcMain } from 'electron'
import { basename, dirname, join, resolve } from 'node:path'
import { existsSync, mkdirSync, statSync } from 'node:fs'
import { IPC_CHANNELS } from '@shared/ipc'
import type { MainIpcDeps } from './types'

/** 图纸校准台域：校准挑选/检查/图层预览/模板/构建/决策/楼层修正/导出 */
export function registerCalibrationIpc(deps: MainIpcDeps): void {
  const { calibrationService, guards, assertAuthorizedReadPath, pickedFiles } = deps

  /**
   * 从产物路径反推 workRoot：产物在 `<workRoot>/.design-agent/plans/<stem>.plan.json`
   * （calibrationService.build 的 plansDir 口径）。传给 calibrationService 的 workRoot
   * 会被再拼一层 `.design-agent/...`——只剥两层 dirname 会得到 `<workRoot>/.design-agent`，
   * 写出嵌套的 `.design-agent/.design-agent/` 目录。必须剥三层。
   */
  const workRootFromProduct = (target: string): string =>
    dirname(workRootFromProduct(target))

  const resolveCalibrationRoot = (rootDir?: string): string => {
    if (rootDir?.trim()) return guards().assertWorkspaceRoot(rootDir)
    const fallback = join(deps.store.getWorkspacesDir(), '_calibration')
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
      return calibrationService.build(checkedPayload, workRoot)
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
}
