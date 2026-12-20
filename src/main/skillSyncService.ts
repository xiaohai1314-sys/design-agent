import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import type { SkillSyncStateInfo } from '@shared/ipc'
import { mainFetch } from './netFetch'

export interface RemoteSkillFileEntry {
  size: number
  sha256: string
  url?: string
}

export interface RemoteSkillsManifest {
  version: string
  baseUrl?: string
  files: Record<string, RemoteSkillFileEntry>
}

export type SkillSyncState = SkillSyncStateInfo

interface SkillSyncConfig {
  manifestUrl?: string
  enabled?: boolean
}

function sha256Buffer(buf: Buffer): string {
  return createHash('sha256').update(buf).digest('hex')
}

function sha256File(filePath: string): string {
  return sha256Buffer(readFileSync(filePath))
}

/** 防止清单里的越界路径（.. / 绝对路径 / 盘符）逃逸出目标目录 */
export function resolveSafeRelativePath(rootDir: string, relPath: string): string {
  if (!relPath || typeof relPath !== 'string') {
    throw new Error(`非法相对路径: ${String(relPath)}`)
  }
  const normalized = relPath.replace(/\\/g, '/')
  if (normalized.startsWith('/') || /^[a-zA-Z]:/.test(normalized)) {
    throw new Error(`禁止绝对路径: ${relPath}`)
  }
  const parts = normalized.split('/')
  if (parts.some((p) => !p || p === '.' || p === '..')) {
    throw new Error(`禁止越界路径: ${relPath}`)
  }
  const absRoot = resolve(rootDir)
  const absTarget = resolve(absRoot, normalized)
  const relBack = absTarget.slice(absRoot.length)
  if (!absTarget.startsWith(absRoot) || (relBack && !relBack.startsWith('\\') && !relBack.startsWith('/'))) {
    throw new Error(`路径越出根目录: ${relPath}`)
  }
  return absTarget
}

function matchesLocalFile(filePath: string, expected: RemoteSkillFileEntry): boolean {
  if (!existsSync(filePath)) return false
  try {
    const st = statSync(filePath)
    if (!st.isFile()) return false
    if (typeof expected.size === 'number' && expected.size >= 0 && st.size !== expected.size) {
      return false
    }
    return sha256File(filePath).toLowerCase() === expected.sha256.toLowerCase()
  } catch {
    return false
  }
}

function resolveFileDownloadUrl(manifestUrl: string, manifest: RemoteSkillsManifest, relPath: string, entry: RemoteSkillFileEntry): string {
  if (entry.url && /^https?:\/\//i.test(entry.url)) return entry.url
  const base = manifest.baseUrl
    ? manifest.baseUrl.endsWith('/')
      ? manifest.baseUrl
      : `${manifest.baseUrl}/`
    : manifestUrl.slice(0, manifestUrl.lastIndexOf('/') + 1)
  return new URL(relPath.replace(/\\/g, '/'), base).toString()
}

export class SkillSyncService {
  private readonly configPath: string
  private readonly statePath: string
  private state: SkillSyncState = {
    status: 'idle',
    updatedFiles: [],
    updatedSkills: [],
    skippedFiles: 0
  }
  private running = false

  constructor(
    private readonly options: {
      bundledSkillsRoot: string
      overlaySkillsRoot: string
      userDataDir: string
      manifestUrl?: string
      timeoutMs?: number
    }
  ) {
    this.configPath = join(options.userDataDir, 'skills-sync.json')
    this.statePath = join(options.userDataDir, 'skills-sync-state.json')
    this.loadPersistedState()
  }

  private loadPersistedState(): void {
    try {
      if (existsSync(this.statePath)) {
        const parsed = JSON.parse(readFileSync(this.statePath, 'utf8')) as Partial<SkillSyncState>
        this.state = {
          status: parsed.status ?? 'idle',
          manifestUrl: parsed.manifestUrl,
          version: parsed.version,
          lastCheckedAt: parsed.lastCheckedAt,
          updatedFiles: Array.isArray(parsed.updatedFiles) ? parsed.updatedFiles : [],
          updatedSkills: Array.isArray(parsed.updatedSkills) ? parsed.updatedSkills : [],
          skippedFiles: typeof parsed.skippedFiles === 'number' ? parsed.skippedFiles : 0,
          error: parsed.error
        }
      }
    } catch {
      // ignore corrupted state file
    }
  }

  private persistState(): void {
    try {
      mkdirSync(dirname(this.statePath), { recursive: true })
      writeFileSync(this.statePath, JSON.stringify(this.state, null, 2), 'utf8')
    } catch {
      // ignore persistence failure
    }
  }

  private resolveManifestUrl(): string | null {
    if (this.options.manifestUrl?.trim()) return this.options.manifestUrl.trim()
    const envUrl = process.env.DESIGN_AGENT_SKILLS_SYNC_URL?.trim()
    if (envUrl) return envUrl
    try {
      if (existsSync(this.configPath)) {
        const cfg = JSON.parse(readFileSync(this.configPath, 'utf8')) as SkillSyncConfig
        if (cfg.enabled === false) return null
        if (cfg.manifestUrl?.trim()) return cfg.manifestUrl.trim()
      }
    } catch {
      // ignore malformed config
    }
    return null
  }

  getState(): SkillSyncState {
    return { ...this.state }
  }

  /** 启动后延迟后台静默同步，不阻塞主窗口启动 */
  scheduleBackgroundSync(delayMs = 3000): void {
    const timer = setTimeout(() => {
      void this.syncNow().catch((err) => {
        console.warn('[skill-sync] background sync error:', err instanceof Error ? err.message : String(err))
      })
    }, delayMs)
    if (typeof timer.unref === 'function') timer.unref()
  }

  async syncNow(overrideManifestUrl?: string): Promise<SkillSyncState> {
    if (this.running) return this.getState()
    const manifestUrl = overrideManifestUrl?.trim() || this.resolveManifestUrl()
    if (!manifestUrl) {
      this.state = {
        ...this.state,
        status: 'disabled',
        error: undefined
      }
      return this.getState()
    }

    this.running = true
    const timeoutMs = this.options.timeoutMs ?? 15000
    const stagingDir = join(this.options.overlaySkillsRoot, '.staging', String(Date.now()))
    this.state = {
      ...this.state,
      status: 'syncing',
      manifestUrl,
      error: undefined
    }

    try {
      const manifestRes = await mainFetch(manifestUrl, {
        signal: AbortSignal.timeout(timeoutMs),
        headers: { Accept: 'application/json' }
      })
      if (!manifestRes.ok) {
        throw new Error(`拉取技能清单失败: HTTP ${manifestRes.status}`)
      }
      const manifest = (await manifestRes.json()) as RemoteSkillsManifest
      if (!manifest || typeof manifest !== 'object' || !manifest.files || typeof manifest.files !== 'object') {
        throw new Error('技能清单格式不合法：缺少 files 字段')
      }

      const entries = Object.entries(manifest.files)
      const toDownload: Array<{ relPath: string; entry: RemoteSkillFileEntry; destPath: string }> = []
      let skippedFiles = 0

      for (const [relPath, entry] of entries) {
        if (!entry || typeof entry.sha256 !== 'string' || !entry.sha256.trim()) {
          throw new Error(`清单条目缺少 sha256: ${relPath}`)
        }
        const overlayDest = resolveSafeRelativePath(this.options.overlaySkillsRoot, relPath)
        const bundledBase = resolveSafeRelativePath(this.options.bundledSkillsRoot, relPath)

        // 先比对 overlay，再比对随包基线；任一命中即无需下载
        if (matchesLocalFile(overlayDest, entry)) {
          skippedFiles++
          continue
        }
        if (!existsSync(overlayDest) && matchesLocalFile(bundledBase, entry)) {
          skippedFiles++
          continue
        }
        toDownload.push({ relPath, entry, destPath: overlayDest })
      }

      const updatedFiles: string[] = []
      const updatedSkillSet = new Set<string>()

      if (toDownload.length > 0) {
        mkdirSync(stagingDir, { recursive: true })
        const stagedMoves: Array<{ stagedPath: string; destPath: string; relPath: string }> = []

        for (const item of toDownload) {
          const fileUrl = resolveFileDownloadUrl(manifestUrl, manifest, item.relPath, item.entry)
          const res = await mainFetch(fileUrl, { signal: AbortSignal.timeout(timeoutMs) })
          if (!res.ok) {
            throw new Error(`下载技能文件失败 (${item.relPath}): HTTP ${res.status}`)
          }
          const buf = Buffer.from(await res.arrayBuffer())
          if (typeof item.entry.size === 'number' && item.entry.size >= 0 && buf.length !== item.entry.size) {
            throw new Error(`文件大小不匹配 (${item.relPath}): 期望 ${item.entry.size}，实际 ${buf.length}`)
          }
          const actualHash = sha256Buffer(buf)
          if (actualHash.toLowerCase() !== item.entry.sha256.toLowerCase()) {
            throw new Error(`文件校验失败 (${item.relPath}): sha256 不匹配`)
          }
          const stagedPath = resolveSafeRelativePath(stagingDir, item.relPath)
          mkdirSync(dirname(stagedPath), { recursive: true })
          writeFileSync(stagedPath, buf)
          stagedMoves.push({ stagedPath, destPath: item.destPath, relPath: item.relPath })
        }

        // 全部文件校验通过后再原子落盘到 overlay 目录；
        // 任一文件替换失败时回滚已替换的文件（旧版先改名为 .bak，成功后清理）
        const applied: Array<{ destPath: string; backupPath: string | null }> = []
        try {
          for (const mv of stagedMoves) {
            mkdirSync(dirname(mv.destPath), { recursive: true })
            let backupPath: string | null = null
            if (existsSync(mv.destPath)) {
              backupPath = `${mv.destPath}.bak-${Date.now()}`
              renameSync(mv.destPath, backupPath)
            }
            try {
              renameSync(mv.stagedPath, mv.destPath)
            } catch (err) {
              if (backupPath && existsSync(backupPath)) {
                try {
                  renameSync(backupPath, mv.destPath)
                } catch {
                  // 恢复失败时保留 .bak，人工可恢复
                }
              }
              throw err
            }
            applied.push({ destPath: mv.destPath, backupPath })
            updatedFiles.push(mv.relPath)
            const topDir = mv.relPath.replace(/\\/g, '/').split('/')[0]
            if (topDir) updatedSkillSet.add(topDir)
          }
          for (const a of applied) {
            if (a.backupPath) {
              try {
                rmSync(a.backupPath, { force: true })
              } catch {
                // 备份清理失败不影响本次更新
              }
            }
          }
        } catch (err) {
          for (const a of applied) {
            try {
              if (a.backupPath && existsSync(a.backupPath)) {
                rmSync(a.destPath, { force: true })
                renameSync(a.backupPath, a.destPath)
              } else {
                rmSync(a.destPath, { force: true })
              }
            } catch {
              // 回滚失败时 .bak 仍在，便于人工恢复
            }
          }
          updatedFiles.length = 0
          updatedSkillSet.clear()
          throw err
        }
      }

      this.state = {
        status: updatedFiles.length > 0 ? 'updated' : 'up-to-date',
        manifestUrl,
        version: manifest.version,
        lastCheckedAt: new Date().toISOString(),
        updatedFiles,
        updatedSkills: Array.from(updatedSkillSet).sort(),
        skippedFiles
      }
      this.persistState()
      if (updatedFiles.length > 0) {
        console.log(
          `[skill-sync] 热更新完成 (${manifest.version || 'latest'}): 更新 ${updatedFiles.length} 个文件 [${this.state.updatedSkills.join(', ')}]`
        )
      }
      return this.getState()
    } catch (err) {
      this.state = {
        ...this.state,
        status: 'error',
        manifestUrl,
        lastCheckedAt: new Date().toISOString(),
        error: err instanceof Error ? err.message : String(err)
      }
      this.persistState()
      return this.getState()
    } finally {
      this.running = false
      try {
        if (existsSync(stagingDir)) rmSync(stagingDir, { recursive: true, force: true })
      } catch {
        // ignore cleanup error
      }
    }
  }
}
