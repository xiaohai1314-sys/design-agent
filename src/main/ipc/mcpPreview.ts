import { ipcMain } from 'electron'
import { IPC_CHANNELS } from '@shared/ipc'
import type { MainIpcDeps } from './types'

/** 连接器与预览域：MCP 连接器管理、CAD/三维模型预览准备 */
export function registerMcpPreviewIpc(deps: MainIpcDeps): void {
  const { mcpManager, runtimeHost, assertAuthorizedReadPath } = deps

  ipcMain.handle(IPC_CHANNELS.McpListConnectors, (_e, force?: boolean) => mcpManager.listConnectors(Boolean(force)))
  ipcMain.handle(
    IPC_CHANNELS.McpSetEnabled,
    (_e, payload: { name: string; enabled: boolean }) =>
      mcpManager.setEnabled(payload.name, payload.enabled)
  )
  ipcMain.handle(IPC_CHANNELS.McpCheckConnection, async (_e, name: string) => {
    const spec = mcpManager.resolveServerSpec(name)
    if (!spec) return { ok: false, reason: '本地未找到该连接器服务包或宿主插件未安装' }
    return runtimeHost.checkMcpServer(spec)
  })
  ipcMain.handle(IPC_CHANNELS.McpInstallPlugin, (_e, name: string) =>
    mcpManager.installPlugin(name)
  )
  ipcMain.handle(IPC_CHANNELS.McpCheckUpdates, () => mcpManager.checkPackageUpdates())
  ipcMain.handle(IPC_CHANNELS.McpQuarantineGet, () => runtimeHost.getMcpQuarantine())
  ipcMain.handle(IPC_CHANNELS.McpQuarantineReset, (_e, name?: string) =>
    runtimeHost.resetMcpQuarantine(name)
  )

  ipcMain.handle(IPC_CHANNELS.CadPreviewPrepare, (_e, filePath: string) =>
    deps.cadService.prepare(assertAuthorizedReadPath(filePath), deps.workspaceRoots())
  )
  ipcMain.handle(IPC_CHANNELS.ModelPreviewPrepare, (_e, filePath: string) =>
    deps.modelService.prepare(assertAuthorizedReadPath(filePath))
  )
}
