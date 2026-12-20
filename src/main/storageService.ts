import type { Dirent } from 'node:fs'
import { lstat, mkdir, readdir, rm, stat } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve } from 'node:path'
import type {
  StorageClearResult,
  StorageEntryInfo,
  StorageEntryKind,
  StorageSummary
} from '@shared/ipc'

/**
 * 存储 / 缓存管理（体验第三批）：扫描 userData 下各缓存与数据目录占用，
 * 并只对白名单内可重建的缓存/日志提供一键清理（数据目录只展示、不可清）。
 */

interface StorageEntryDef {
  id: string
  label: string
  description: string
  /** 相对 userData 的目录 */
  relPath: string
  kind: StorageEntryKind
  clearable: boolean
  /** 清理后是否重建空目录（服务仍按原路径写入） */
  recreate?: boolean
  /** 只清理目录内文件，保留目录本身（如日志目录） */
  filesOnly?: boolean
}

export const STORAGE_ENTRY_DEFS: StorageEntryDef[] = [
  {
    id: 'thumb-cache',
    label: '缩略图缓存',
    description: '资料库与预览缩略图，清理后按需自动重新生成。',
    relPath: 'thumb-cache',
    kind: 'cache',
    clearable: true,
    recreate: true
  },
  {
    id: 'cache-cad',
    label: 'CAD 预览缓存',
    description: 'DWG / DXF 图框与图层预览缓存，清理后打开图纸时自动重建。',
    relPath: 'cache/cad',
    kind: 'cache',
    clearable: true,
    recreate: true
  },
  {
    id: 'cache-models',
    label: '三维模型预览缓存',
    description: 'SKP / 3DM / GLB 等模型预览转换缓存，清理后按需自动重建。',
    relPath: 'cache/models',
    kind: 'cache',
    clearable: true,
    recreate: true
  },
  {
    id: 'ppt-undo',
    label: 'PPT 编辑撤销快照',
    description: 'PPT 工作台编辑前的临时快照，清理后旧撤销记录不可用。',
    relPath: 'ppt-undo',
    kind: 'cache',
    clearable: true,
    recreate: true
  },
  {
    id: 'reg-semantic',
    label: '规范语义索引',
    description: '规范库语义检索索引，清理后需在设置「规范库」中重建。',
    relPath: 'reg-semantic',
    kind: 'cache',
    clearable: true,
    recreate: true
  },
  {
    id: 'logs',
    label: '运行日志',
    description: '应用运行日志（排障用），清理不影响任何项目数据。',
    relPath: 'logs',
    kind: 'logs',
    clearable: true,
    recreate: true,
    filesOnly: true
  },
  {
    id: 'canvas',
    label: '画布与全局资产',
    description: '全局画布数据与画布资产；清理会丢失未备份的画布，不提供一键清理。',
    relPath: 'canvas',
    kind: 'data',
    clearable: false
  },
  {
    id: 'workspaces',
    label: '会话与任务数据',
    description: '任务记录、对话 transcript 与终态快照；清理会丢失对话历史，不提供一键清理。',
    relPath: 'workspaces',
    kind: 'data',
    clearable: false
  },
  {
    id: 'models',
    label: '本地模型（CLIP / 向量）',
    description: '灵感图库与规范检索用的本地模型文件，删除后需重新下载，不提供一键清理。',
    relPath: 'models',
    kind: 'data',
    clearable: false
  },
  {
    id: 'inspiration',
    label: '灵感图库素材与索引',
    description: '灵感图库目录与索引数据，清理会丢失本地图库，不提供一键清理。',
    relPath: 'inspiration',
    kind: 'data',
    clearable: false
  },
  {
    id: 'documents',
    label: '默认文档目录',
    description: '上传与生成到默认文档目录的资料，不提供一键清理。',
    relPath: 'documents',
    kind: 'data',
    clearable: false
  },
  {
    id: 'regulations',
    label: '规范库副本',
    description: '本地规范库文件副本，不提供一键清理。',
    relPath: 'regulations',
    kind: 'data',
    clearable: false
  }
]

function isStrictSubpath(root: string, target: string): boolean {
  const rel = relative(root, target)
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel)
}

async function measureDir(root: string): Promise<{ exists: boolean; bytes: number; files: number }> {
  let rootStat: Awaited<ReturnType<typeof stat>>
  try {
    rootStat = await stat(root)
  } catch {
    return { exists: false, bytes: 0, files: 0 }
  }
  if (!rootStat.isDirectory()) {
    return { exists: true, bytes: rootStat.size, files: 1 }
  }
  let bytes = 0
  let files = 0
  const stack = [root]
  while (stack.length > 0) {
    const dir = stack.pop()!
    let entries: Dirent[]
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      const full = join(dir, entry.name)
      if (entry.isSymbolicLink()) continue
      if (entry.isDirectory()) {
        stack.push(full)
        continue
      }
      try {
        const st = await lstat(full)
        if (st.isFile()) {
          bytes += st.size
          files += 1
        }
      } catch {
        // 文件在扫描过程中被删除：忽略
      }
    }
  }
  return { exists: true, bytes, files }
}

export async function getStorageSummary(userDataDir: string): Promise<StorageSummary> {
  const root = resolve(userDataDir)
  const entries: StorageEntryInfo[] = []
  for (const def of STORAGE_ENTRY_DEFS) {
    const target = resolve(root, def.relPath)
    if (!isStrictSubpath(root, target)) continue
    const measured = await measureDir(target)
    entries.push({
      id: def.id,
      label: def.label,
      description: def.description,
      path: target,
      kind: def.kind,
      sizeBytes: measured.bytes,
      fileCount: measured.files,
      exists: measured.exists,
      clearable: def.clearable
    })
  }
  return {
    userDataDir: root,
    entries,
    totalBytes: entries.reduce((sum, e) => sum + e.sizeBytes, 0),
    scannedAt: Date.now()
  }
}

export async function clearStorageEntry(
  userDataDir: string,
  id: string
): Promise<StorageClearResult> {
  const def = STORAGE_ENTRY_DEFS.find((d) => d.id === id)
  if (!def) return { ok: false, id, error: '未知的存储项' }
  if (!def.clearable) return { ok: false, id, error: '该项为数据目录，不支持一键清理' }
  const root = resolve(userDataDir)
  const target = resolve(root, def.relPath)
  if (!isStrictSubpath(root, target)) return { ok: false, id, error: '拒绝清理越界目录' }

  const before = await measureDir(target)
  let error: string | undefined
  if (def.filesOnly) {
    try {
      const entries = await readdir(target, { withFileTypes: true })
      for (const entry of entries) {
        try {
          await rm(join(target, entry.name), { recursive: true, force: true })
        } catch (err) {
          error = err instanceof Error ? err.message : String(err)
        }
      }
    } catch {
      // 目录不存在时无需清理
    }
  } else {
    try {
      await rm(target, { recursive: true, force: true })
    } catch (err) {
      error = err instanceof Error ? err.message : String(err)
    }
  }
  if (def.recreate) {
    try {
      await mkdir(target, { recursive: true })
    } catch {
      // 重建空目录失败不影响已释放的空间，服务下次写入时会再建
    }
  }
  const after = await measureDir(target)
  const freedBytes = Math.max(0, before.bytes - after.bytes)
  return {
    ok: !error,
    id,
    freedBytes,
    ...(error ? { error } : {})
  }
}
