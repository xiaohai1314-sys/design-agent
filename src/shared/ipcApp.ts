/** 共享通用数据结构：项目、设置、单价库、技能/诊断、工作区文件。由 ipc.ts 统一转出。 */
export interface ProjectSummary {
  id: string
  name: string
  folderPath: string
  createdAt: number
  updatedAt: number
}

export interface ProjectMeta {
  domain?: string
  projectType?: string
  region?: string
  area?: string
  budget?: string
  brief?: string
}

export interface RecentFileEntry {
  path: string
  name: string
  kind: 'image' | 'file'
  size?: number
  lastUsedAt: number
}

export interface LocalLibraryEntry {
  path: string
  name: string
  group: 'image' | 'cad3d' | 'doc'
  sourceLabel: 'AI 交付成果' | '近期使用文件' | '工作区成果'
  size: number
  updatedAt: number
}

export interface LocalLibrarySnapshot {
  items: LocalLibraryEntry[]
  folders: string[]
  defaultWorkspaceRoot: string
}

export type AppThemeMode = 'light' | 'dark' | 'system'

export interface AppGeneralSettings {
  closeToTray: boolean
  desktopNotifications: boolean
  themeMode: AppThemeMode
  /** 全局取色器（Alt+F2）系统级快捷键是否启用；默认 true */
  eyedropperShortcutEnabled: boolean
}

export interface EyedropperShortcutState {
  accelerator: string
  enabled: boolean
  registered: boolean
  error: string | null
}

/** 全局造价单价库（userData/price-library.json）的状态 */
export interface PriceLibraryMetaInput {
  region?: string
  effectiveDate?: string
  note?: string
}

export interface PriceLibraryStats {
  path: string
  exists: boolean
  itemCount: number
  currency?: string
  region?: string
  effectiveDate?: string
  note?: string
  updatedAt?: string
}

/** 单价明细读取结果（设置页明细表用） */
export interface PriceLibraryItemsResult {
  exists: boolean
  items: Array<{
    category?: string
    code?: string
    name: string
    spec?: string
    basis?: string
    basisSource?: 'inferred' | 'manual'
    waste?: number
    price: number
    unit?: string
  }>
  meta: {
    currency?: string
    region?: string
    effectiveDate?: string
    note?: string
    fees?: Array<{ name: string; rate: number }>
  }
}

export interface PriceLibrarySaveResult {
  ok: boolean
  error?: string
  stats?: PriceLibraryStats
}

export interface PriceLibraryImportResult {
  ok: boolean
  canceled?: boolean
  error?: string
  stats?: PriceLibraryStats
}

export interface SkillInfo {
  name: string
  description: string
  path: string
  /**
   * 技能契约（A+ 隔离）：SKILL.md frontmatter 可声明 `allowed-tools`（逗号分隔，
   * 该技能工作流依赖的内置/MCP 工具名）与 `min-runtime`（契约版本，现恒为 1）。
   * 未声明则视为无契约约束（legacy 技能，缺省可用）。
   */
  contract?: {
    /** 声明的依赖工具名（规范化小写） */
    allowedTools: string[]
    /** 契约版本（当前恒为 1；将来 runtime 工具语义大改时升版拒绝旧技能） */
    minRuntime: number
  }
  /** 契约校验失败：声明的工具在当前 runtime 不存在（该技能不进 system prompt，模型不会调用必然失败的技能） */
  contractBroken?: { missingTools: string[] }
}

/** 远端技能热更新的状态快照（主进程唯一持有，界面只读） */
export interface SkillSyncStateInfo {
  status: 'idle' | 'disabled' | 'syncing' | 'updated' | 'up-to-date' | 'error'
  manifestUrl?: string
  version?: string
  lastCheckedAt?: string
  updatedFiles: string[]
  updatedSkills: string[]
  skippedFiles: number
  error?: string
}

/** 运行时落盘的结构化错误诊断（.design-agent/diagnostics） */
export interface DiagnosticEntry {
  schema?: string
  at: string
  kind: string
  code: string
  title: string
  hint: string
  tool?: string
  args?: Record<string, unknown>
  message: string
}

/** 一键导出用户现场日志包（appLogger.exportLogsBundle） */
export interface LogsExportResult {
  ok: boolean
  exportPath?: string
  fileCount?: number
  error?: string
}

export interface WorkspaceEntry {
  name: string
  path: string
  isDirectory: boolean
  size: number
  updatedAt: number
}

// ---------- 存储 / 缓存管理（体验第三批） ----------

export type StorageEntryKind = 'cache' | 'data' | 'logs'

export interface StorageEntryInfo {
  id: string
  label: string
  description: string
  path: string
  kind: StorageEntryKind
  sizeBytes: number
  fileCount: number
  exists: boolean
  /** 是否允许一键清理（只对可重建的缓存/日志开放） */
  clearable: boolean
}

export interface StorageSummary {
  userDataDir: string
  entries: StorageEntryInfo[]
  totalBytes: number
  scannedAt: number
}

export interface StorageClearResult {
  ok: boolean
  id?: string
  freedBytes?: number
  error?: string
}
