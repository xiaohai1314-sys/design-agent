import type { WorkspaceState } from '../workspaceState'
import type { StateSliceCreator } from '../sliceTypes'
import { applyThemeMode } from '../../lib/theme'
import type { AppThemeMode } from '@shared/ipc'

// 设置与目录切片：常规设置、最近文件、规范统计、MCP 连接器
// 每个方法体逐行原样外移，行为不变；set/get 仍是完整 WorkspaceState 的句柄。
export const createSettingsSlice: StateSliceCreator = (set, get) => ({

  refreshRecentFiles: async () => {
    const recentFiles = await window.designAgent.recentFiles.list()
    set({ recentFiles })
  },

  refreshRegulationStats: async () => {
    const regulationStats = await window.designAgent.regulations.stats()
    set({ regulationStats })
  },

  saveGeneralSettings: async (next) => {
    applyThemeMode(next.themeMode)
    const saved = await window.designAgent.settings.saveGeneral(next)
    set({ generalSettings: saved })
  },

  setThemeMode: async (mode) => {
    applyThemeMode(mode)
    const cur = get().generalSettings ?? {
      closeToTray: false,
      desktopNotifications: true,
      themeMode: 'light' as AppThemeMode,
      eyedropperShortcutEnabled: true
    }
    const saved = await window.designAgent.settings.saveGeneral({ ...cur, themeMode: mode })
    set({ generalSettings: saved })
  },

  refreshMcpConnectors: async (force = false) => {
    const mcpConnectors = await window.designAgent.mcp.listConnectors(force)
    set({ mcpConnectors })
  },

  toggleMcpConnector: async (name, enabled) => {
    const mcpConnectors = await window.designAgent.mcp.setEnabled({ name, enabled })
    set({ mcpConnectors })
  },
})
