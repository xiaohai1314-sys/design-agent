import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import JSZip from 'jszip'

export const WORKSPACE_BACKUP_SCHEMA = 'design-agent/workspace-backup@1'

/** 单文件与整包上限：避免一次备份把内存打满 */
const MAX_FILE_BYTES = 64 * 1024 * 1024
const MAX_TOTAL_BYTES = 512 * 1024 * 1024
const SKIP_DIRS = new Set(['node_modules', '.git', '__pycache__'])

export interface WorkspaceBackupManifest {
  schema: string
  createdAt: number
  appVersion?: string
  workspaces: Array<{ key: string; rootDir: string }>
  skippedFiles: number
}

export interface BackupExportResult {
  ok: boolean
  files: number
  bytes: number
  skipped: number
  error?: string
}

export interface BackupImportResult {
  ok: boolean
  workspaces: number
  appData: boolean
  warnings: string[]
  error?: string
}

interface WalkEntry {
  absPath: string
  relPath: string
  size: number
}

function walkFiles(dir: string, base = dir, out: WalkEntry[] = []): WalkEntry[] {
  let entries
  try {
    entries = readdirSync(dir, { withFileTypes: true })
  } catch {
    return out
  }
  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue
    const abs = join(dir, entry.name)
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue
      walkFiles(abs, base, out)
    } else if (entry.isFile()) {
      try {
        out.push({ absPath: abs, relPath: relative(base, abs).replace(/\\/g, '/'), size: statSync(abs).size })
      } catch {
        // 读取失败的文件跳过
      }
    }
  }
  return out
}

/** 把文件加入 zip；超过单文件上限时跳过并计数 */
function addFile(zip: JSZip, name: string, entry: WalkEntry, counter: { bytes: number; skipped: number }): boolean {
  if (entry.size > MAX_FILE_BYTES || counter.bytes + entry.size > MAX_TOTAL_BYTES) {
    counter.skipped++
    return false
  }
  zip.file(name, readFileSync(entry.absPath))
  counter.bytes += entry.size
  return true
}

/** 导出：userData 下的 workspaces / canvas + 各工作区 .design-agent 与 DESIGN-AGENT.md */
export async function exportWorkspaceBackup(opts: {
  zipPath: string
  userData: string
  rootDirs: string[]
  appVersion?: string
}): Promise<BackupExportResult> {
  try {
    const zip = new JSZip()
    const counter = { bytes: 0, skipped: 0 }
    let files = 0

    for (const sub of ['workspaces', 'canvas']) {
      const base = join(opts.userData, sub)
      for (const entry of walkFiles(base)) {
        if (addFile(zip, `app/${sub}/${entry.relPath}`, entry, counter)) files++
      }
    }

    const manifest: WorkspaceBackupManifest = {
      schema: WORKSPACE_BACKUP_SCHEMA,
      createdAt: Date.now(),
      ...(opts.appVersion ? { appVersion: opts.appVersion } : {}),
      workspaces: [],
      skippedFiles: 0
    }
    const seen = new Set<string>()
    let index = 0
    for (const rawRoot of opts.rootDirs) {
      const root = rawRoot?.trim()
      if (!root || seen.has(root) || !existsSync(root)) continue
      seen.add(root)
      index++
      const key = `w${index}`
      manifest.workspaces.push({ key, rootDir: root })
      for (const entry of walkFiles(join(root, '.design-agent'))) {
        if (addFile(zip, `workspaces/${key}/.design-agent/${entry.relPath}`, entry, counter)) files++
      }
      const charter = join(root, 'DESIGN-AGENT.md')
      if (existsSync(charter)) {
        const st = statSync(charter)
        if (addFile(zip, `workspaces/${key}/DESIGN-AGENT.md`, { absPath: charter, relPath: 'DESIGN-AGENT.md', size: st.size }, counter)) files++
      }
    }
    manifest.skippedFiles = counter.skipped
    zip.file('manifest.json', JSON.stringify(manifest, null, 2))

    const buf = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' })
    mkdirSync(dirname(opts.zipPath), { recursive: true })
    writeFileSync(opts.zipPath, buf)
    return { ok: true, files, bytes: counter.bytes, skipped: counter.skipped }
  } catch (err) {
    return { ok: false, files: 0, bytes: 0, skipped: 0, error: err instanceof Error ? err.message : String(err) }
  }
}

function safeTarget(base: string, rel: string): string {
  const target = resolve(base, rel)
  const check = relative(base, target)
  if (check.startsWith('..') || isAbsolute(check)) throw new Error('备份包含非法路径')
  return target
}

function moveAside(target: string, stamp: number): void {
  if (!existsSync(target)) return
  renameSync(target, `${target}.pre-restore-${stamp}`)
}

/** 恢复：工作区只写回已知根目录；根目录不存在时落到 userData/restored-workspaces/<key> */
export async function restoreWorkspaceBackup(opts: {
  zipPath: string
  userData: string
  allowedRoots: string[]
}): Promise<BackupImportResult> {
  const warnings: string[] = []
  try {
    const zip = await JSZip.loadAsync(readFileSync(opts.zipPath))
    const manifestFile = zip.file('manifest.json')
    if (!manifestFile) return { ok: false, workspaces: 0, appData: false, warnings, error: '备份缺少 manifest.json' }
    const manifest = JSON.parse(await manifestFile.async('string')) as WorkspaceBackupManifest
    if (manifest.schema !== WORKSPACE_BACKUP_SCHEMA) {
      return { ok: false, workspaces: 0, appData: false, warnings, error: `不支持的备份格式：${manifest.schema}` }
    }

    const names = Object.keys(zip.files)
    for (const name of names) {
      if (name.includes('..') || name.startsWith('/') || /^[a-zA-Z]:/.test(name)) {
        return { ok: false, workspaces: 0, appData: false, warnings, error: `备份包含非法路径：${name}` }
      }
    }

    const stamp = Date.now()
    const allowed = new Set(opts.allowedRoots.map((r) => resolve(r)))
    const keyToRoot = new Map<string, string>()
    for (const ws of manifest.workspaces) {
      const root = resolve(ws.rootDir)
      keyToRoot.set(ws.key, allowed.has(root) ? root : join(opts.userData, 'restored-workspaces', ws.key))
      if (!allowed.has(root)) warnings.push(`${ws.rootDir} 不在当前工作区列表，已恢复到 restored-workspaces/${ws.key}`)
    }

    const restored = new Set<string>()
    let appData = false
    const touched = new Set<string>()
    for (const name of names) {
      const file = zip.files[name]
      if (file.dir) continue
      if (name === 'manifest.json') continue

      if (name.startsWith('app/')) {
        const rel = name.slice('app/'.length)
        if (!/^(workspaces|canvas)\//.test(rel)) continue
        const target = safeTarget(opts.userData, rel)
        const topDir = join(opts.userData, rel.split('/')[0])
        if (!touched.has(topDir)) {
          touched.add(topDir)
          moveAside(topDir, stamp)
        }
        mkdirSync(join(target, '..'), { recursive: true })
        writeFileSync(target, await file.async('nodebuffer'))
        appData = true
        continue
      }

      if (name.startsWith('workspaces/')) {
        const rest = name.slice('workspaces/'.length)
        const slash = rest.indexOf('/')
        if (slash < 0) continue
        const key = rest.slice(0, slash)
        const inner = rest.slice(slash + 1)
        const root = keyToRoot.get(key)
        if (!root) continue
        if (inner === 'DESIGN-AGENT.md') {
          const target = join(root, 'DESIGN-AGENT.md')
          if (!touched.has(target)) {
            touched.add(target)
            moveAside(target, stamp)
          }
          mkdirSync(root, { recursive: true })
          writeFileSync(target, await file.async('nodebuffer'))
          restored.add(key)
          continue
        }
        if (!inner.startsWith('.design-agent/')) continue
        const rel = inner.slice('.design-agent/'.length)
        const target = safeTarget(join(root, '.design-agent'), rel)
        if (!touched.has(root)) {
          touched.add(root)
          moveAside(join(root, '.design-agent'), stamp)
        }
        mkdirSync(join(target, '..'), { recursive: true })
        writeFileSync(target, await file.async('nodebuffer'))
        restored.add(key)
      }
    }
    for (const ws of manifest.workspaces) {
      if (!restored.has(ws.key)) warnings.push(`${ws.rootDir} 没有可恢复的工作区元数据`)
    }
    return { ok: true, workspaces: restored.size, appData, warnings }
  } catch (err) {
    return {
      ok: false,
      workspaces: 0,
      appData: false,
      warnings,
      error: err instanceof Error ? err.message : String(err)
    }
  }
}

/** 备份文件名：design-agent-backup-YYYYMMDD-HHmm.zip */
export function defaultBackupFileName(now = new Date()): string {
  const p = (n: number): string => String(n).padStart(2, '0')
  return `design-agent-backup-${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}-${p(now.getHours())}${p(now.getMinutes())}.zip`
}
