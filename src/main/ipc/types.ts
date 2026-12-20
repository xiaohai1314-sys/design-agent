import type { BrowserWindow } from 'electron'
import type {
  AppGeneralSettings,
  PriceLibraryStats
} from '@shared/ipc'
import type { LocalAppStore } from '../store'
import type { AgentRuntimeHost } from '../runtimeHost'
import type { CadPreviewService } from '../cadService'
import type { CalibrationService } from '../calibrationService'
import type { ModelPreviewService } from '../modelService'
import type { McpConnectorManager } from '../mcpManager'
import type { UpdateService } from '../updateService'
import type { SkillSyncService } from '../skillSyncService'
import type { JobManager } from '../jobManager'
import type { WorkspaceGuards } from '../security'
import type { CcSwitchKeyResolver } from '../ccSwitchService'

/**
 * P1-1：IPC 按域拆分的共享依赖。
 * index.ts 在 whenReady 里服务创建完毕后组装一次，各域模块只经此接口取依赖，
 * 不直接 import index.ts（避免环）。
 */
export interface MainIpcDeps {
  store: LocalAppStore
  runtimeHost: AgentRuntimeHost
  mcpManager: McpConnectorManager
  cadService: CadPreviewService
  modelService: ModelPreviewService
  calibrationService: CalibrationService
  updateService: UpdateService | null
  skillSyncService: SkillSyncService | null
  /** 统一任务账本（长任务持久化/广播/取消） */
  jobManager: JobManager
  regulationClauseService: import('../regulationClauseService').RegulationClauseService | null
  pptEditService: import('../pptEditService').PptEditService | null
  liveRuntimeThreads: Set<string>
  liveRequestIds: Map<string, string>
  threadModelChoice: Map<string, { profileId: string; thinking?: boolean }>
  getMainWindow: () => BrowserWindow | null
  /** 在独立窗口（双屏）打开指定任务 */
  openTaskWindow: (taskId: string, title?: string) => { ok: boolean; error?: string }
  /** 把主窗口带到前台 */
  focusMainWindow: () => void
  workspaceRoots: () => string[]
  guards: () => WorkspaceGuards
  assertAuthorizedReadPath: (targetPath: string) => string
  assertAuthorizedModelFolder: (folderPath: string | undefined, configuredPath?: string) => string
  requireKnownTask: (threadId: string) => NonNullable<ReturnType<LocalAppStore['getTask']>>
  skillsRoots: () => string[]
  globalPreferencesPath: () => string
  priceLibraryPath: () => string
  readPriceLibraryStats: () => PriceLibraryStats
  pickedFiles: Set<string>
  pickedFolders: Set<string>
  pickedModelFolders: Set<string>
  resolveWindowBg: (themeMode: AppGeneralSettings['themeMode']) => string
  applyEyedropperShortcutSetting: () => void
  ccSwitch: CcSwitchKeyResolver
  pythonExe: string
  resourcesDir: () => string
}

export type ThemeMode = AppGeneralSettings['themeMode']
