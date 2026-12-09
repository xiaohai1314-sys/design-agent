import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { readFile, readdir, stat as statAsync } from 'node:fs/promises'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { extname, join } from 'node:path'
import type {
  AppGeneralSettings,
  ModelSettingsState,
  RegulationStatsResult
} from '@shared/ipc'
import type {
  ImageGenConfig,
  InspirationConfig,
  RegulationConfig,
  VisionConfig,
  WebSearchConfig,
  PermissionMode
} from '@shared/protocol'
import { samePath } from '@shared/workspacePaths'
import { normalizeImageGenConfig } from '@shared/imageChannels'
import { readJsonSafe, writeJsonAtomic, mapApiKeys, encryptSecret, decryptSecret, getSafeStorage, hasPlaintextKeys } from './storeInternals'

const execFileAsync = promisify(execFile)

/**
 * 设置域（权限模式 / 通用设置 / 模型设置 / 规范目录）从 LocalAppStore 拆出（ADR #13 拆分纪律）。
 * 只搬家不改行为：方法体与原 store.ts 逐行一致；原实例字段经 this.store 访问。
 */
export class SettingsDomain {
  constructor(private store: {
    baseDir: string
    defaultRegulationDir: string
    managedRegulationDir: string
    defaultDocumentsDir: string
    defaultInspirationDir: string
    defaultClipModelDir: string
    regIndexerExe: string
  }) {}

  settingsPath(): string {
    return join(this.store.baseDir, 'app-settings.json')
  }

  getPermissionMode(): PermissionMode {
    const data = readJsonSafe<{ permissionMode?: PermissionMode }>(this.settingsPath(), {})
    return data.permissionMode === 'auto' ? 'auto' : 'default'
  }

  setPermissionMode(mode: PermissionMode): PermissionMode {
    const cur = readJsonSafe<Record<string, unknown>>(this.settingsPath(), {})
    writeJsonAtomic(this.settingsPath(), { ...cur, permissionMode: mode })
    return mode
  }

  getGeneralSettings(): AppGeneralSettings {
    const cur = readJsonSafe<{ general?: Partial<AppGeneralSettings> }>(this.settingsPath(), {})
    const rawTheme = cur.general?.themeMode
    const themeMode =
      rawTheme === 'dark' || rawTheme === 'system' || rawTheme === 'light' ? rawTheme : 'light'
    return {
      closeToTray: cur.general?.closeToTray ?? false,
      desktopNotifications: cur.general?.desktopNotifications ?? true,
      themeMode,
      eyedropperShortcutEnabled: cur.general?.eyedropperShortcutEnabled ?? true
    }
  }

  saveGeneralSettings(next: AppGeneralSettings): AppGeneralSettings {
    const cur = readJsonSafe<Record<string, unknown>>(this.settingsPath(), {})
    const rawTheme = next.themeMode
    const themeMode =
      rawTheme === 'dark' || rawTheme === 'system' || rawTheme === 'light' ? rawTheme : 'light'
    const normalized: AppGeneralSettings = {
      closeToTray: Boolean(next.closeToTray),
      desktopNotifications: Boolean(next.desktopNotifications),
      themeMode,
      eyedropperShortcutEnabled: next.eyedropperShortcutEnabled !== false
    }
    writeJsonAtomic(this.settingsPath(), { ...cur, general: normalized })
    return normalized
  }

  modelSettingsPath(): string {
    return join(this.store.baseDir, 'model-settings.json')
  }

  writeModelSettings(settings: ModelSettingsState): void {
    writeJsonAtomic(this.modelSettingsPath(), mapApiKeys(settings, encryptSecret))
  }

  getModelSettings(): ModelSettingsState {
    const defaultImageGen: ImageGenConfig = {
      enabled: false,
      baseUrl: 'https://api.siliconflow.cn/v1',
      apiKey: process.env.IMAGE_GEN_API_KEY ?? '',
      model: 'Kwai-Kolors/Kolors',
      editModel: '',
      defaultSize: '1024x1024'
    }
    const defaultRegulation: RegulationConfig = {
      folderPath: this.store.defaultRegulationDir,
      corpusManifestUrl: ''
    }
    const defaultDocuments: RegulationConfig = {
      folderPath: this.store.defaultDocumentsDir
    }
    const defaultInspiration: InspirationConfig = {
      folderPath: this.store.defaultInspirationDir,
      clipModelDir: this.store.defaultClipModelDir
    }
    const defaultWebSearch: WebSearchConfig = {
      enabled: true,
      provider: 'duckduckgo',
      apiKey: ''
    }
    const defaultVision: VisionConfig = {
      enabled: false,
      protocol: 'openai',
      baseUrl: '',
      apiKey: '',
      model: ''
    }
    // 启动时不再预置未填写 Key 的默认模型模板，仅保留通过环境变量显式配置的内置渠道
    const builtinTemplateIds = new Set([
      'deepseek-default',
      'dashscope-qwen',
      'openai-compatible',
      'anthropic-claude'
    ])
    const envProfiles: ModelSettingsState['profiles'] = [
      {
        id: 'deepseek-default',
        label: 'DeepSeek (OpenAI 兼容)',
        protocol: 'openai' as const,
        baseUrl: 'https://api.deepseek.com/v1',
        apiKey: process.env.DEEPSEEK_API_KEY ?? '',
        model: 'deepseek-chat',
        subagentModel: 'deepseek-chat',
        supportsThinking: true,
        maxOutputTokens: 8192
      },
      {
        id: 'dashscope-qwen',
        label: '通义千问 DashScope',
        protocol: 'openai' as const,
        baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
        apiKey: process.env.DASHSCOPE_API_KEY ?? '',
        model: 'qwen-plus',
        subagentModel: 'qwen-turbo',
        supportsThinking: true,
        maxOutputTokens: 16384
      },
      {
        id: 'openai-compatible',
        label: 'OpenAI / 自定义中转站',
        protocol: 'openai' as const,
        baseUrl: process.env.OPENAI_BASE_URL ?? 'https://api.openai.com/v1',
        apiKey: process.env.OPENAI_API_KEY ?? '',
        model: 'gpt-4o',
        subagentModel: 'gpt-4o-mini',
        supportsThinking: false,
        maxOutputTokens: 16384
      },
      {
        id: 'anthropic-claude',
        label: 'Anthropic Claude',
        protocol: 'anthropic' as const,
        baseUrl: process.env.ANTHROPIC_BASE_URL ?? 'https://api.anthropic.com',
        apiKey: process.env.ANTHROPIC_API_KEY ?? '',
        model: '',
        subagentModel: '',
        supportsThinking: true,
        maxOutputTokens: 16384
      }
    ].filter((p) => Boolean(p.apiKey.trim()))

    const defaultProfiles: ModelSettingsState = {
      activeProfileId: envProfiles[0]?.id ?? '',
      imageGen: defaultImageGen,
      regulation: defaultRegulation,
      documents: defaultDocuments,
      inspiration: defaultInspiration,
      webSearch: defaultWebSearch,
      vision: defaultVision,
      profiles: envProfiles
    }
    const savedRaw = readJsonSafe<ModelSettingsState | null>(this.modelSettingsPath(), null)
    if (!savedRaw || !Array.isArray(savedRaw.profiles)) {
      this.writeModelSettings(defaultProfiles)
      return defaultProfiles
    }
    const saved = mapApiKeys(savedRaw, decryptSecret)
    // 旧版本留下的明文 Key：加密可用时就地迁移为密文
    const needsEncryptMigration = Boolean(getSafeStorage()) && hasPlaintextKeys(savedRaw)
    const cleanedProfiles = saved.profiles.filter(
      (p) => !(builtinTemplateIds.has(p.id) && !p.apiKey?.trim())
    )
    const resolvedActiveId = cleanedProfiles.some((p) => p.id === saved.activeProfileId)
      ? saved.activeProfileId
      : (cleanedProfiles[0]?.id ?? '')
    // 生图配置迁移：旧版单槽 imageGen 自动规范化为多渠道（channels[0] 镜像平铺字段），值不丢失
    const rawImageGen = saved.imageGen ?? defaultImageGen
    const migratedImageGen = normalizeImageGenConfig(rawImageGen)
    const next: ModelSettingsState = {
      ...saved,
      activeProfileId: resolvedActiveId,
      profiles: cleanedProfiles,
      imageGen: migratedImageGen,
      regulation: saved.regulation ?? defaultRegulation,
      documents: saved.documents ?? defaultDocuments,
      vision: saved.vision ?? defaultVision,
      inspiration: {
        folderPath: saved.inspiration?.folderPath?.trim() || defaultInspiration.folderPath,
        clipModelDir: saved.inspiration?.clipModelDir?.trim() || defaultInspiration.clipModelDir,
        clipMirror:
          saved.inspiration?.clipMirror === 'hf-mirror' ||
          saved.inspiration?.clipMirror === 'custom'
            ? saved.inspiration.clipMirror
            : 'huggingface',
        clipMirrorUrl:
          typeof saved.inspiration?.clipMirrorUrl === 'string'
            ? saved.inspiration.clipMirrorUrl
            : undefined
      },
      webSearch: saved.webSearch ?? defaultWebSearch
    }
    if (
      cleanedProfiles.length !== saved.profiles.length ||
      resolvedActiveId !== saved.activeProfileId ||
      JSON.stringify(migratedImageGen) !== JSON.stringify(rawImageGen) ||
      needsEncryptMigration
    ) {
      this.writeModelSettings(next)
    }
    return next
  }

  saveModelSettings(settings: ModelSettingsState): ModelSettingsState {
    const normalized: ModelSettingsState = {
      ...settings,
      imageGen: normalizeImageGenConfig(settings.imageGen),
      // 界面「清空」会传空串；落盘前就归一化，saveModelSettings 的返回值与
      // 后续 getModelSettings 都必须是有效目录，下载按钮才不会静默失效
      inspiration: settings.inspiration
        ? {
            ...settings.inspiration,
            folderPath: settings.inspiration.folderPath?.trim() || this.store.defaultInspirationDir,
            clipModelDir: settings.inspiration.clipModelDir?.trim() || this.store.defaultClipModelDir
          }
        : settings.inspiration
    }
    this.writeModelSettings(normalized)
    return normalized
  }

  /** 实际生效的规范目录：用户自定义目录 > 在线更新的托管语料 > 内置示例 */
  resolveRegulationFolder(): string {
    const custom = this.getModelSettings().regulation?.folderPath?.trim()
    // Windows 路径大小写不敏感：用 samePath 比较，避免 `C:\Regulations` 变体被当成自定义目录
    if (custom && !samePath(custom, this.store.defaultRegulationDir)) return custom
    if (existsSync(join(this.store.managedRegulationDir, '.corpus-meta.json'))) return this.store.managedRegulationDir
    return this.store.defaultRegulationDir
  }

  /** 应用默认的规范目录（内置资源或用户数据目录），用于区分「用户自定义」 */
  getDefaultRegulationDir(): string {
    return this.store.defaultRegulationDir
  }

  /** 只读统计专用：直接 parse（带 BOM 容错），失败返回 null；绝不能用 readJsonSafe（损坏时会写 .corrupt-* 备份文件） */
  private parseJsonForStats(text: string): unknown {
    try {
      return JSON.parse(text.replace(/^﻿/, '')) as unknown
    } catch {
      return null
    }
  }

  getRegulationStats(): RegulationStatsResult {
    const folderPath = this.resolveRegulationFolder()
    const sampleFiles: string[] = []
    let fileCount = 0
    let chunkCount = 0
    let latestMtime = 0

    const walk = (dir: string): void => {
      if (!dir || !existsSync(dir)) return
      try {
        for (const entry of readdirSync(dir, { withFileTypes: true })) {
          if (entry.name.startsWith('.')) continue
          const full = join(dir, entry.name)
          if (entry.isDirectory()) {
            walk(full)
          } else if (entry.isFile()) {
            const ext = extname(entry.name).toLowerCase()
            if (['.json', '.md', '.txt', '.pdf', '.docx', '.html', '.htm'].includes(ext)) {
              fileCount += 1
              if (sampleFiles.length < 12) sampleFiles.push(entry.name)
              try {
                const mtime = statSync(full).mtimeMs
                if (mtime > latestMtime) latestMtime = mtime
              } catch {
                // 忽略单个文件的时间读取失败
              }
              if (ext === '.json') {
                const parsed = this.parseJsonForStats(readFileSync(full, 'utf8'))
                if (Array.isArray(parsed)) {
                  chunkCount += parsed.length
                } else if (parsed && typeof parsed === 'object') {
                  const obj = parsed as { citations?: unknown[]; chunks?: unknown[] }
                  if (Array.isArray(obj.citations)) chunkCount += obj.citations.length
                  else if (Array.isArray(obj.chunks)) chunkCount += obj.chunks.length
                }
              } else {
                chunkCount += 1
              }
            }
          }
        }
      } catch {
        // ignore unreadable dir
      }
    }
    walk(folderPath)

    return {
      folderPath,
      fileCount,
      chunkCount,
      sampleFiles,
      ...(latestMtime > 0 ? { updatedAt: new Date(latestMtime).toISOString() } : {})
    }
  }

  /**
   * 规范库统计：目录遍历与 JSON 解析全部异步（fs/promises），不再在主线程同步读大 JSON；
   * DB stats 子进程异步执行，避免在 Electron 主线程上阻塞。
   */
  async getRegulationStatsAsync(): Promise<RegulationStatsResult> {
    const stats = await this.getRegulationStatsFsAsync()
    const folderPath = this.resolveRegulationFolder()
    const dbPath = join(folderPath, '.design-agent-reg-index.db')
    if (!existsSync(dbPath) || !existsSync(this.store.regIndexerExe)) return stats
    try {
      const { stdout } = await execFileAsync(this.store.regIndexerExe, ['stats', '--db', dbPath], {
        timeout: 2500,
        encoding: 'utf8',
        windowsHide: true,
        maxBuffer: 4 * 1024 * 1024
      })
      const dbStats = JSON.parse(stdout) as { totalPages?: number }
      if (typeof dbStats.totalPages === 'number' && dbStats.totalPages > stats.chunkCount) {
        return { ...stats, chunkCount: dbStats.totalPages }
      }
    } catch {
      // fallback to file-walk count
    }
    return stats
  }

  private async getRegulationStatsFsAsync(): Promise<RegulationStatsResult> {
    const folderPath = this.resolveRegulationFolder()
    const sampleFiles: string[] = []
    let fileCount = 0
    let chunkCount = 0
    let latestMtime = 0

    const walk = async (dir: string): Promise<void> => {
      if (!dir) return
      let entries
      try {
        entries = await readdir(dir, { withFileTypes: true })
      } catch {
        return
      }
      for (const entry of entries) {
        if (entry.name.startsWith('.')) continue
        const full = join(dir, entry.name)
        if (entry.isDirectory()) {
          await walk(full)
          continue
        }
        if (!entry.isFile()) continue
        const ext = extname(entry.name).toLowerCase()
        if (!['.json', '.md', '.txt', '.pdf', '.docx', '.html', '.htm'].includes(ext)) continue
        fileCount += 1
        if (sampleFiles.length < 12) sampleFiles.push(entry.name)
        try {
          const mtime = (await statAsync(full)).mtimeMs
          if (mtime > latestMtime) latestMtime = mtime
        } catch {
          // 忽略单个文件的时间读取失败
        }
        if (ext === '.json') {
          let text = ''
          try {
            text = await readFile(full, 'utf8')
          } catch {
            continue
          }
          const parsed = this.parseJsonForStats(text)
          if (Array.isArray(parsed)) {
            chunkCount += parsed.length
          } else if (parsed && typeof parsed === 'object') {
            const obj = parsed as { citations?: unknown[]; chunks?: unknown[] }
            if (Array.isArray(obj.citations)) chunkCount += obj.citations.length
            else if (Array.isArray(obj.chunks)) chunkCount += obj.chunks.length
          }
        } else {
          chunkCount += 1
        }
      }
    }
    await walk(folderPath)

    return {
      folderPath,
      fileCount,
      chunkCount,
      sampleFiles,
      ...(latestMtime > 0 ? { updatedAt: new Date(latestMtime).toISOString() } : {})
    }
  }
}
