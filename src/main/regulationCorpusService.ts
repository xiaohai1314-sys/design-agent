import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { dirname, join } from 'node:path'
import type {
  RegulationCorpusCheckResult,
  RegulationCorpusSource,
  RegulationCorpusStatus,
  RegulationCorpusUpdateResult,
  RegulationStatsResult
} from '@shared/ipc'
import { resolveSafeRelativePath } from './skillSyncService'

const execFileAsync = promisify(execFile)

const MANIFEST_MAX_BYTES = 1024 * 1024
const FILE_MAX_BYTES = 64 * 1024 * 1024
const TOTAL_MAX_BYTES = 512 * 1024 * 1024
const META_FILE = '.corpus-meta.json'
const STATE_FILE = 'regulations-corpus-state.json'
const STAGING_DIR = 'regulations-corpus-staging'

export interface RemoteCorpusFileEntry {
  size?: number
  sha256: string
  url?: string
}

export interface RemoteCorpusManifest {
  schema?: string
  corpusVersion: string
  updatedAt?: string
  notes?: string
  region?: { province?: string; scope?: string[] }
  baseUrl?: string
  /** 语料主文件的相对路径；不填时自动在清单的 .json 文件里找带 corpusVersion 的那个 */
  corpusFile?: string
  files: Record<string, RemoteCorpusFileEntry>
}

interface CorpusMeta {
  corpusVersion: string
  updatedAt?: string
  region?: { province?: string; scope?: string[] }
  installedAt: string
  files: string[]
}

interface CorpusStateFile {
  lastCheckedAt?: string
  remoteVersion?: string
  lastUpdateAt?: string
  error?: string
}

function sha256Buffer(buf: Buffer): string {
  return createHash('sha256').update(buf).digest('hex')
}

function versionParts(version: string): number[] {
  return version
    .split(/[^0-9]+/)
    .filter(Boolean)
    .map((part) => Number(part))
}

/** 按数字段比较语料版本（2026.11.30.1 > 2026.11.3.9）；解析不出数字时按字符串比较 */
export function compareCorpusVersions(a: string, b: string): number {
  const pa = versionParts(a)
  const pb = versionParts(b)
  if (pa.length === 0 || pb.length === 0) {
    return a === b ? 0 : a > b ? 1 : -1
  }
  const len = Math.max(pa.length, pb.length)
  for (let i = 0; i < len; i += 1) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0)
    if (diff !== 0) return diff > 0 ? 1 : -1
  }
  return 0
}

function assertHttpsUrl(raw: string): string {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    throw new Error('更新地址不是合法 URL')
  }
  if (url.protocol !== 'https:') throw new Error('更新地址必须是 https://')
  return url.toString()
}

function resolveFileUrl(
  manifestUrl: string,
  manifest: RemoteCorpusManifest,
  relPath: string,
  entry: RemoteCorpusFileEntry
): string {
  if (entry.url && /^https:\/\//i.test(entry.url)) return entry.url
  const base = manifest.baseUrl
    ? manifest.baseUrl.endsWith('/')
      ? manifest.baseUrl
      : `${manifest.baseUrl}/`
    : manifestUrl.slice(0, manifestUrl.lastIndexOf('/') + 1)
  return new URL(relPath.replace(/\\/g, '/'), base).toString()
}

export class RegulationCorpusService {
  private state: CorpusStateFile = {}
  private busy = false

  constructor(
    private readonly options: {
      userDataDir: string
      managedDir: string
      bundledDir: string
      /** 应用默认目录（内置资源缺失时可能是 userData/regulations） */
      defaultDir: string
      resolveFolder: () => string
      resolveManifestUrl: () => string | null
      getStats: () => RegulationStatsResult | Promise<RegulationStatsResult>
      regIndexerExe?: string
      pythonExe?: string
      timeoutMs?: number
    }
  ) {
    this.loadState()
  }

  private get statePath(): string {
    return join(this.options.userDataDir, STATE_FILE)
  }

  private loadState(): void {
    try {
      if (!existsSync(this.statePath)) return
      const parsed = JSON.parse(readFileSync(this.statePath, 'utf8')) as CorpusStateFile
      this.state = {
        lastCheckedAt: parsed.lastCheckedAt,
        remoteVersion: parsed.remoteVersion,
        lastUpdateAt: parsed.lastUpdateAt,
        error: parsed.error
      }
    } catch {
      // 状态文件损坏时忽略
    }
  }

  private persistState(): void {
    try {
      mkdirSync(dirname(this.statePath), { recursive: true })
      const tmp = `${this.statePath}.${process.pid}.tmp`
      writeFileSync(tmp, JSON.stringify(this.state, null, 2), 'utf8')
      renameSync(tmp, this.statePath)
    } catch {
      // 状态写入失败不影响主流程
    }
  }

  private readMeta(): CorpusMeta | null {
    const metaPath = join(this.options.managedDir, META_FILE)
    if (!existsSync(metaPath)) return null
    try {
      const parsed = JSON.parse(readFileSync(metaPath, 'utf8')) as CorpusMeta
      if (!parsed || typeof parsed.corpusVersion !== 'string') return null
      return {
        ...parsed,
        files: Array.isArray(parsed.files) ? parsed.files : []
      }
    } catch {
      return null
    }
  }

  private sourceOf(folder: string): RegulationCorpusSource {
    if (folder === this.options.managedDir) return 'managed'
    if (folder === this.options.bundledDir || folder === this.options.defaultDir) return 'bundled'
    return 'custom'
  }

  async getStatus(): Promise<RegulationCorpusStatus> {
    const folderPath = this.options.resolveFolder()
    const source = this.sourceOf(folderPath)
    const stats = await this.options.getStats()
    const meta = source === 'managed' ? this.readMeta() : null
    const manifestUrl = this.options.resolveManifestUrl()?.trim()
    return {
      folderPath,
      source,
      fileCount: stats.fileCount,
      chunkCount: stats.chunkCount,
      ...(meta?.corpusVersion ? { corpusVersion: meta.corpusVersion } : {}),
      ...(meta?.updatedAt ? { corpusUpdatedAt: meta.updatedAt } : {}),
      ...(meta?.region ? { region: meta.region } : {}),
      ...(stats.updatedAt ? { updatedAt: stats.updatedAt } : {}),
      ...(manifestUrl ? { manifestUrl } : {}),
      ...(this.state.lastCheckedAt ? { lastCheckedAt: this.state.lastCheckedAt } : {})
    }
  }

  private async fetchManifest(rawUrl: string): Promise<{ url: string; manifest: RemoteCorpusManifest }> {
    const url = assertHttpsUrl(rawUrl)
    const res = await fetch(url, {
      signal: AbortSignal.timeout(this.options.timeoutMs ?? 15000),
      headers: { Accept: 'application/json' }
    })
    if (!res.ok) throw new Error(`拉取语料清单失败: HTTP ${res.status}`)
    const text = await res.text()
    if (Buffer.byteLength(text, 'utf8') > MANIFEST_MAX_BYTES) {
      throw new Error('语料清单超过 1MB，已拒绝')
    }
    let manifest: RemoteCorpusManifest
    try {
      manifest = JSON.parse(text) as RemoteCorpusManifest
    } catch {
      throw new Error('语料清单不是合法 JSON')
    }
    if (!manifest || typeof manifest !== 'object') throw new Error('语料清单格式不合法')
    if (typeof manifest.corpusVersion !== 'string' || !manifest.corpusVersion.trim()) {
      throw new Error('语料清单缺少 corpusVersion')
    }
    if (!manifest.files || typeof manifest.files !== 'object' || Array.isArray(manifest.files)) {
      throw new Error('语料清单缺少 files 字段')
    }
    for (const [relPath, entry] of Object.entries(manifest.files)) {
      if (!entry || typeof entry.sha256 !== 'string' || !/^[a-f0-9]{64}$/i.test(entry.sha256)) {
        throw new Error(`清单条目缺少合法 sha256: ${relPath}`)
      }
    }
    return { url, manifest }
  }

  async check(overrideUrl?: string): Promise<RegulationCorpusCheckResult> {
    const raw = overrideUrl?.trim() || this.options.resolveManifestUrl()?.trim()
    if (!raw) {
      return { ok: false, manifestUrl: '', hasUpdate: false, error: '未配置语料更新地址' }
    }
    try {
      const { url, manifest } = await this.fetchManifest(raw)
      const localVersion = this.readMeta()?.corpusVersion
      const hasUpdate = !localVersion || compareCorpusVersions(manifest.corpusVersion, localVersion) > 0
      this.state = {
        ...this.state,
        lastCheckedAt: new Date().toISOString(),
        remoteVersion: manifest.corpusVersion,
        error: undefined
      }
      this.persistState()
      return {
        ok: true,
        manifestUrl: url,
        hasUpdate,
        remoteVersion: manifest.corpusVersion,
        ...(localVersion ? { localVersion } : {}),
        ...(manifest.notes ? { notes: manifest.notes } : {}),
        ...(manifest.updatedAt ? { remoteUpdatedAt: manifest.updatedAt } : {})
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      this.state = { ...this.state, lastCheckedAt: new Date().toISOString(), error: message }
      this.persistState()
      return { ok: false, manifestUrl: raw, hasUpdate: false, error: message }
    }
  }

  async update(overrideUrl?: string): Promise<RegulationCorpusUpdateResult> {
    if (this.busy) {
      return { ok: false, updatedFiles: 0, removedFiles: 0, error: '已有更新任务在进行中' }
    }
    const raw = overrideUrl?.trim() || this.options.resolveManifestUrl()?.trim()
    if (!raw) {
      return { ok: false, updatedFiles: 0, removedFiles: 0, error: '未配置语料更新地址' }
    }
    this.busy = true
    const stagingDir = join(this.options.userDataDir, STAGING_DIR)
    try {
      const { url, manifest } = await this.fetchManifest(raw)
      const entries = Object.entries(manifest.files)
      if (entries.length === 0) throw new Error('语料清单没有文件')

      rmSync(stagingDir, { recursive: true, force: true })
      mkdirSync(stagingDir, { recursive: true })

      let totalBytes = 0
      for (const [relPath, entry] of entries) {
        const dest = resolveSafeRelativePath(stagingDir, relPath)
        const fileUrl = resolveFileUrl(url, manifest, relPath, entry)
        const res = await fetch(fileUrl, { signal: AbortSignal.timeout(this.options.timeoutMs ?? 60000) })
        if (!res.ok) throw new Error(`下载语料失败 (${relPath}): HTTP ${res.status}`)
        const buf = Buffer.from(await res.arrayBuffer())
        if (buf.length > FILE_MAX_BYTES) {
          throw new Error(`语料文件过大 (${relPath}): ${buf.length} 字节`)
        }
        totalBytes += buf.length
        if (totalBytes > TOTAL_MAX_BYTES) throw new Error('语料总量超过上限，已中止')
        if (typeof entry.size === 'number' && entry.size >= 0 && buf.length !== entry.size) {
          throw new Error(`文件大小不匹配 (${relPath}): 期望 ${entry.size}，实际 ${buf.length}`)
        }
        if (sha256Buffer(buf).toLowerCase() !== entry.sha256.toLowerCase()) {
          throw new Error(`文件校验失败 (${relPath}): sha256 不匹配`)
        }
        mkdirSync(dirname(dest), { recursive: true })
        // 临时文件 + rename 原子替换：写盘中断不留半截语料文件
        const tmpDest = `${dest}.${process.pid}.tmp`
        writeFileSync(tmpDest, buf)
        renameSync(tmpDest, dest)
      }

      const newFiles = entries.map(([relPath]) => relPath.replace(/\\/g, '/'))
      this.assertCorpusVersion(stagingDir, manifest, newFiles)

      // 全部文件校验通过后才动托管目录；先落新文件，再删旧文件
      mkdirSync(this.options.managedDir, { recursive: true })
      const previous = this.readMeta()
      for (const relPath of newFiles) {
        const src = resolveSafeRelativePath(stagingDir, relPath)
        const dest = resolveSafeRelativePath(this.options.managedDir, relPath)
        mkdirSync(dirname(dest), { recursive: true })
        rmSync(dest, { force: true })
        renameSync(src, dest)
      }

      let removedFiles = 0
      const keep = new Set(newFiles)
      for (const oldRel of previous?.files ?? []) {
        const normalized = oldRel.replace(/\\/g, '/')
        if (keep.has(normalized)) continue
        try {
          rmSync(resolveSafeRelativePath(this.options.managedDir, normalized), { force: true })
          removedFiles += 1
        } catch {
          // 旧文件删除失败不影响新语料
        }
      }

      const meta: CorpusMeta = {
        corpusVersion: manifest.corpusVersion,
        installedAt: new Date().toISOString(),
        files: newFiles,
        ...(manifest.updatedAt ? { updatedAt: manifest.updatedAt } : {}),
        ...(manifest.region ? { region: manifest.region } : {})
      }
      const metaPath = join(this.options.managedDir, META_FILE)
      const metaTmp = `${metaPath}.${process.pid}.tmp`
      writeFileSync(metaTmp, JSON.stringify(meta, null, 2), 'utf8')
      renameSync(metaTmp, metaPath)

      await this.reindex()

      this.state = {
        ...this.state,
        lastCheckedAt: new Date().toISOString(),
        remoteVersion: manifest.corpusVersion,
        lastUpdateAt: meta.installedAt,
        error: undefined
      }
      this.persistState()
      return {
        ok: true,
        version: manifest.corpusVersion,
        updatedFiles: newFiles.length,
        removedFiles
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      this.state = { ...this.state, error: message }
      this.persistState()
      return { ok: false, updatedFiles: 0, removedFiles: 0, error: message }
    } finally {
      this.busy = false
      try {
        rmSync(stagingDir, { recursive: true, force: true })
      } catch {
        // 清理失败不影响结果
      }
    }
  }

  /** 校验语料主文件的 corpusVersion 与清单一致，防止清单和内容错配 */
  private assertCorpusVersion(root: string, manifest: RemoteCorpusManifest, rels: string[]): void {
    const candidates = manifest.corpusFile
      ? [manifest.corpusFile]
      : rels.filter((rel) => rel.toLowerCase().endsWith('.json'))
    for (const rel of candidates) {
      let parsed: { corpusVersion?: string; schema?: string }
      try {
        parsed = JSON.parse(readFileSync(resolveSafeRelativePath(root, rel), 'utf8')) as {
          corpusVersion?: string
          schema?: string
        }
      } catch {
        continue
      }
      if (!parsed?.corpusVersion && !String(parsed?.schema ?? '').startsWith('design-agent/regulations')) {
        continue
      }
      if (parsed.corpusVersion && parsed.corpusVersion !== manifest.corpusVersion) {
        throw new Error(`语料版本不一致：清单 ${manifest.corpusVersion}，文件 ${parsed.corpusVersion}`)
      }
      return
    }
  }

  /** 更新后立即重建索引；失败不阻断，下次检索会由 reg-indexer 自动补建 */
  private async reindex(): Promise<void> {
    const exe = this.options.regIndexerExe
    if (!exe || !existsSync(exe)) return
    const dbPath = join(this.options.managedDir, '.design-agent-reg-index.db')
    const args = ['index', '--folder', this.options.managedDir, '--db', dbPath]
    if (this.options.pythonExe) args.push('--python', this.options.pythonExe)
    try {
      await execFileAsync(exe, args, {
        timeout: 180000,
        encoding: 'utf8',
        windowsHide: true,
        maxBuffer: 16 * 1024 * 1024
      })
    } catch (err) {
      console.warn(
        '[regulations-corpus] 重建索引失败（下次检索会自动重建）:',
        err instanceof Error ? err.message : String(err)
      )
    }
  }
}
