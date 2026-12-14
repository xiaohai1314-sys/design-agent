import { existsSync, mkdirSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import type {
  AppGeneralSettings,
  LocalLibraryEntry,
  LocalLibrarySnapshot,
  ModelSettingsState,
  PersistedTurnItem,
  ProjectMeta,
  ProjectSummary,
  RecentFileEntry,
  RegulationStatsResult,
  TaskSummary
} from '@shared/ipc'
import type { TaskSnapshot } from '@shared/taskSnapshot'
import type { AgentAttachment, ConversationRef, ModelAnnotationRef, PermissionMode, RuntimeOutbound, SceneParam } from '@shared/protocol'
import type { SelectedMcpConnector } from '@shared/mcp'
import type { ProjectProfile } from '../runtime/projectProfile'
import { SettingsDomain } from './storeSettings'
import { LibraryDomain } from './storeLibrary'
import { TasksDomain } from './storeTasks'

// JSON 读写 / 安全 ID / API Key 加密原语迁至 storeInternals.ts（域模块共用），
// 存量消费方（tests 等）从这里 re-export 拿到同一路径。
import { assertSafeStorageId } from './storeInternals'

export {
  isSafeStorageId,
  assertSafeStorageId,
  readJsonSafe,
  writeJsonAtomic,
  encryptSecret,
  decryptSecret,
  mapApiKeys,
  hasPlaintextKeys
} from './storeInternals'

/**
 * 应用本地存储（ADR #13 拆分纪律下的域拆分）：
 * - storeSettings.ts：权限模式 / 通用设置 / 模型设置 / 规范目录
 * - storeLibrary.ts：项目 / 项目档案 / 最近文件 / 本地资料库 / 宪章 / 项目记忆
 * - storeTasks.ts：任务 CRUD / 分支 / 会话记录 / 终态快照
 * 本类只保留路径常量、构造器与域装配，方法一行转发到域对象，消费方调用点零改动。
 */
export class LocalAppStore {
  private readonly baseDir: string
  private readonly workspacesDir: string
  private readonly defaultWorkspaceRoot: string
  private readonly defaultRegulationDir: string

  private readonly defaultDocumentsDir: string
  private readonly defaultInspirationDir: string
  private readonly defaultClipModelDir: string

  private readonly transcriptCache = new Map<string, PersistedTurnItem[]>()
  private readonly dirtyTranscripts = new Set<string>()
  private transcriptFlushTimer: NodeJS.Timeout | null = null

  private readonly settingsDomain: SettingsDomain
  private readonly libraryDomain: LibraryDomain
  private readonly tasksDomain: TasksDomain

  constructor(
    userDataDir: string,
    defaultProjectsHome: string,
    bundledResourcesDir: string
  ) {
    this.baseDir = userDataDir
    this.workspacesDir = join(userDataDir, 'workspaces')
    this.defaultWorkspaceRoot = join(defaultProjectsHome, 'DesignAgentProjects', 'default-workspace')
    const bundledReg = join(bundledResourcesDir, 'regulations')
    const userReg = join(userDataDir, 'regulations')
    // 内置目录可能是空的或只剩旧索引库（隐藏文件），这些都不该让用户目录里的语料失效
    const hasBundledReg =
      existsSync(bundledReg) && readdirSync(bundledReg).some((name) => !name.startsWith('.'))
    this.defaultRegulationDir = hasBundledReg ? bundledReg : userReg
    this.defaultDocumentsDir = join(userDataDir, 'documents')
    this.defaultInspirationDir = join(userDataDir, 'inspiration')
    this.defaultClipModelDir = join(userDataDir, 'models', 'chinese-clip-vit-b16')
    mkdirSync(this.workspacesDir, { recursive: true })
    mkdirSync(this.defaultWorkspaceRoot, { recursive: true })
    mkdirSync(this.defaultRegulationDir, { recursive: true })
    mkdirSync(this.defaultDocumentsDir, { recursive: true })
    mkdirSync(this.defaultInspirationDir, { recursive: true })
    mkdirSync(this.defaultClipModelDir, { recursive: true })
    // 域构造时需要访问本实例的 private 字段与转发方法，经 as 断言开一次窄门（字段名单固定）
    const self = this as unknown as LocalAppStore & {
      baseDir: string
      workspacesDir: string
      defaultWorkspaceRoot: string
      defaultRegulationDir: string
      defaultDocumentsDir: string
      defaultInspirationDir: string
      defaultClipModelDir: string
      transcriptCache: Map<string, PersistedTurnItem[]>
      dirtyTranscripts: Set<string>
      transcriptFlushTimer: NodeJS.Timeout | null
      settingsPath: () => string
      transcriptPath: (threadId: string, projectId: string | null) => string
    }
    this.settingsDomain = new SettingsDomain(self)
    this.libraryDomain = new LibraryDomain(self)
    this.tasksDomain = new TasksDomain(self)
  }

  getWorkspacesDir(): string {
    return this.workspacesDir
  }

  getDefaultWorkspaceRoot(): string {
    return this.defaultWorkspaceRoot
  }

  /** 域模块跨域共用：app-settings.json 路径（原 store.ts 私有方法提为公开） */
  settingsPath(): string {
    return join(this.baseDir, 'app-settings.json')
  }

  /** 域模块跨域共用：会话 transcript 落盘路径（保留原安全 ID 断言） */
  transcriptPath(threadId: string, projectId: string | null): string {
    const bucket = projectId ? assertSafeStorageId(projectId, '项目标识') : '_default'
    const taskId = assertSafeStorageId(threadId, '任务标识')
    return join(this.workspacesDir, bucket, 'conversations', taskId, 'transcript.json')
  }

  // ── 设置域转发 ──
  getPermissionMode(): PermissionMode { return this.settingsDomain.getPermissionMode() }
  setPermissionMode(mode: PermissionMode): PermissionMode { return this.settingsDomain.setPermissionMode(mode) }
  getGeneralSettings(): AppGeneralSettings { return this.settingsDomain.getGeneralSettings() }
  saveGeneralSettings(next: AppGeneralSettings): AppGeneralSettings { return this.settingsDomain.saveGeneralSettings(next) }
  getModelSettings(): ModelSettingsState { return this.settingsDomain.getModelSettings() }
  saveModelSettings(settings: ModelSettingsState): ModelSettingsState { return this.settingsDomain.saveModelSettings(settings) }
  resolveRegulationFolder(): string { return this.settingsDomain.resolveRegulationFolder() }
  getDefaultRegulationDir(): string { return this.defaultRegulationDir }
  getRegulationStats(): RegulationStatsResult { return this.settingsDomain.getRegulationStats() }
  getRegulationStatsAsync(): Promise<RegulationStatsResult> { return this.settingsDomain.getRegulationStatsAsync() }

  // ── 项目/资料库域转发 ──
  listProjects(): ProjectSummary[] { return this.libraryDomain.listProjects() }
  createProject(name: string, folderPath: string): ProjectSummary { return this.libraryDomain.createProject(name, folderPath) }
  deleteProject(projectId: string): void { this.libraryDomain.deleteProject(projectId) }
  renameProject(projectId: string, name: string): ProjectSummary[] { return this.libraryDomain.renameProject(projectId, name) }
  readProjectMeta(projectId: string): ProjectMeta { return this.libraryDomain.readProjectMeta(projectId) }
  updateProjectMeta(projectId: string, meta: ProjectMeta): ProjectMeta { return this.libraryDomain.updateProjectMeta(projectId, meta) }
  readProjectProfile(projectId: string): ProjectProfile { return this.libraryDomain.readProjectProfile(projectId) }
  saveProjectProfile(projectId: string, profile: ProjectProfile): ProjectProfile { return this.libraryDomain.saveProjectProfile(projectId, profile) }
  listRecentFiles(): RecentFileEntry[] { return this.libraryDomain.listRecentFiles() }
  projectRecentDeliverables(projectId: string, limit = 12): LocalLibraryEntry[] { return this.libraryDomain.projectRecentDeliverables(projectId, limit) }
  addRecentFiles(entries: Array<Omit<RecentFileEntry, 'lastUsedAt'>>): void { this.libraryDomain.addRecentFiles(entries) }
  removeRecentFile(targetPath: string): RecentFileEntry[] { return this.libraryDomain.removeRecentFile(targetPath) }
  getLibraryFolders(): string[] { return this.libraryDomain.getLibraryFolders() }
  addLibraryFolder(folderPath: string): LocalLibrarySnapshot { return this.libraryDomain.addLibraryFolder(folderPath) }
  removeLibraryFolder(folderPath: string): LocalLibrarySnapshot { return this.libraryDomain.removeLibraryFolder(folderPath) }
  scanLocalLibrary(): LocalLibrarySnapshot { return this.libraryDomain.scanLocalLibrary() }
  readProjectMemory(projectId: string): { memory: string; decisions: string } { return this.libraryDomain.readProjectMemory(projectId) }
  readCharter(rootDir: string): string { return this.libraryDomain.readCharter(rootDir) }
  saveCharter(rootDir: string, content: string): void { this.libraryDomain.saveCharter(rootDir, content) }

  // ── 任务域转发 ──
  listTasks(): TaskSummary[] { return this.tasksDomain.listTasks() }
  getTask(threadId: string): TaskSummary | undefined { return this.tasksDomain.getTask(threadId) }
  createTask(params: { id?: string; title?: string; projectId?: string | null; rootDir?: string }): TaskSummary { return this.tasksDomain.createTask(params) }
  updateTaskTitle(threadId: string, title: string): void { this.tasksDomain.updateTaskTitle(threadId, title) }
  branchTask(sourceTaskId: string, turnId: string, titleSuffix = '（分支）'): TaskSummary | undefined { return this.tasksDomain.branchTask(sourceTaskId, turnId, titleSuffix) }
  touchTask(threadId: string): void { this.tasksDomain.touchTask(threadId) }
  deleteTask(threadId: string): void { this.tasksDomain.deleteTask(threadId) }
  getTranscriptPath(threadId: string): string { return this.tasksDomain.getTranscriptPath(threadId) }
  readTranscript(threadId: string): PersistedTurnItem[] { return this.tasksDomain.readTranscript(threadId) }
  flushTranscripts(): void { this.tasksDomain.flushTranscripts() }
  applyRuntimeEventToTranscript(event: RuntimeOutbound): void { this.tasksDomain.applyRuntimeEventToTranscript(event) }
  clearPendingInteraction(threadId: string): void { this.tasksDomain.clearPendingInteraction(threadId) }
  reconcileTranscriptOnRead(threadId: string, isLive: boolean): PersistedTurnItem[] { return this.tasksDomain.reconcileTranscriptOnRead(threadId, isLive) }
  readTaskSnapshot(threadId: string): TaskSnapshot | null { return this.tasksDomain.readTaskSnapshot(threadId) }
  listTaskSnapshots(): Record<string, TaskSnapshot> { return this.tasksDomain.listTaskSnapshots() }
  appendUserTurn(params: {
    threadId: string
    requestId: string
    text: string
    attachments?: AgentAttachment[]
    annotations?: ModelAnnotationRef[]
    conversationRefs?: ConversationRef[]
    mcp?: SelectedMcpConnector[]
    sceneParam?: SceneParam
  }): void { this.tasksDomain.appendUserTurn(params) }
  appendSteerUserTurn(params: { threadId: string; requestId: string; text: string }): void {
    this.tasksDomain.appendSteerUserTurn(params)
  }
}
