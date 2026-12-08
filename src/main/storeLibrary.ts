import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { basename, dirname, extname, join, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import type {
  LocalLibraryEntry,
  LocalLibrarySnapshot,
  PersistedTurnItem,
  ProjectMeta,
  ProjectSummary,
  RecentFileEntry
} from '@shared/ipc'
import type { TaskSummary } from '@shared/ipc'
import { capturePreEditSnapshot} from '@shared/fileSnapshots'
import { isPathWithinRoot } from '@shared/workspacePaths'
import {
  applyMetaToProfile,
  emptyProfile,
  loadProjectProfile,
  profileToMeta,
  saveProjectProfile as writeProjectProfile,
  type ProjectProfile
} from '../runtime/projectProfile'
import { readJsonSafe, writeJsonAtomic, assertSafeStorageId } from './storeInternals'

/**
 * 项目/资料库域（projects、project 档案、recentFiles、本地资料库扫描、宪章与项目记忆）从 LocalAppStore 拆出。
 * 只搬家不改行为：方法体与原 store.ts 逐行一致；原实例字段经 this.store 访问。
 */
export class LibraryDomain {
  constructor(private store: {
    baseDir: string
    workspacesDir: string
    defaultWorkspaceRoot: string
    settingsPath: () => string
    listTasks: () => TaskSummary[]
    transcriptPath: (threadId: string, projectId: string | null) => string
  }) {}

  projectsPath(): string {
    return join(this.store.baseDir, 'projects.json')
  }

  listProjects(): ProjectSummary[] {
    return readJsonSafe<ProjectSummary[]>(this.projectsPath(), []).sort((a, b) => b.updatedAt - a.updatedAt)
  }

  createProject(name: string, folderPath: string): ProjectSummary {
    const list = this.listProjects()
    mkdirSync(folderPath, { recursive: true })
    const now = Date.now()
    const item: ProjectSummary = {
      id: randomUUID(),
      name: name.trim() || '未命名设计项目',
      folderPath,
      createdAt: now,
      updatedAt: now
    }
    list.unshift(item)
    writeJsonAtomic(this.projectsPath(), list)
    return item
  }

  deleteProject(projectId: string): void {
    const list = this.listProjects().filter((p) => p.id !== projectId)
    writeJsonAtomic(this.projectsPath(), list)
  }

  renameProject(projectId: string, name: string): ProjectSummary[] {
    const list = this.listProjects()
    const target = list.find((p) => p.id === projectId)
    if (target && name.trim()) {
      target.name = name.trim()
      target.updatedAt = Date.now()
      writeJsonAtomic(this.projectsPath(), list)
    }
    return this.listProjects()
  }

  /**
   * 项目基本档案读写统一落在 project.json 上（与运行时 project_profile 工具同一份文件）。
   * 旧版 project-meta.json 仅在首次迁移时读入并改名为 .migrated，避免后续清空字段后又被旧文件复活。
   */
  retireLegacyProjectMeta(legacyPath: string): void {
    try {
      if (existsSync(legacyPath)) {
        renameSync(legacyPath, `${legacyPath}.migrated`)
      }
    } catch {
      // 无法重命名时忽略（不阻断主流程）
    }
  }

  snapshotProfileBeforeWrite(profilePath: string, reason: string): void {
    if (!existsSync(profilePath)) return
    try {
      capturePreEditSnapshot({
        targetPath: profilePath,
        rootDir: dirname(profilePath),
        sourceTool: reason,
        summary: '界面编辑项目档案'
      })
    } catch {
      // 快照失败不阻断保存
    }
  }

  readProjectMeta(projectId: string): ProjectMeta {
    const id = assertSafeStorageId(projectId, '项目标识')
    const profilePath = join(this.store.workspacesDir, id, 'project.json')
    const legacyPath = join(this.store.workspacesDir, id, 'project-meta.json')
    const legacy = readJsonSafe<ProjectMeta>(legacyPath, {})
    const hasLegacy = Object.values(legacy).some((value) => typeof value === 'string' && value.trim())

    const profile = loadProjectProfile(profilePath)
    if (profile) {
      const meta = profileToMeta(profile)
      if (!hasLegacy) return meta
      // 旧档案里 project.json 还没有的字段补进来，迁移完成后立即退役旧文件，避免清空字段后复活
      const merged: ProjectMeta = { ...legacy, ...meta }
      writeProjectProfile(profilePath, applyMetaToProfile(profile, merged))
      this.retireLegacyProjectMeta(legacyPath)
      return merged
    }
    if (hasLegacy) {
      writeProjectProfile(profilePath, applyMetaToProfile(emptyProfile(), legacy))
      this.retireLegacyProjectMeta(legacyPath)
      return legacy
    }
    return {}
  }

  updateProjectMeta(projectId: string, meta: ProjectMeta): ProjectMeta {
    const id = assertSafeStorageId(projectId, '项目标识')
    const profilePath = join(this.store.workspacesDir, id, 'project.json')
    const current = loadProjectProfile(profilePath) ?? emptyProfile()
    const next = applyMetaToProfile(current, meta)
    this.snapshotProfileBeforeWrite(profilePath, 'project_meta_ui')
    writeProjectProfile(profilePath, next)
    this.retireLegacyProjectMeta(join(this.store.workspacesDir, id, 'project-meta.json'))
    return profileToMeta(next)
  }

  readProjectProfile(projectId: string): ProjectProfile {
    const id = assertSafeStorageId(projectId, '项目标识')
    const profilePath = join(this.store.workspacesDir, id, 'project.json')
    const profile = loadProjectProfile(profilePath)
    if (profile) {
      // 旧版 project-meta.json 尚未迁移时，readProjectMeta 会把它补进 project.json 并退役旧文件
      this.readProjectMeta(projectId)
      return loadProjectProfile(profilePath) ?? profile
    }
    // 还没有 project.json：用基本档案（含旧档案迁移）建一份
    const meta = this.readProjectMeta(projectId)
    return Object.keys(meta).length > 0 ? applyMetaToProfile(emptyProfile(), meta) : emptyProfile()
  }

  saveProjectProfile(projectId: string, profile: ProjectProfile): ProjectProfile {
    const id = assertSafeStorageId(projectId, '项目标识')
    const profilePath = join(this.store.workspacesDir, id, 'project.json')
    this.snapshotProfileBeforeWrite(profilePath, 'project_profile_ui')
    writeProjectProfile(profilePath, profile)
    this.retireLegacyProjectMeta(join(this.store.workspacesDir, id, 'project-meta.json'))
    return loadProjectProfile(profilePath) ?? profile
  }

  recentFilesPath(): string {
    return join(this.store.baseDir, 'recent-files.json')
  }

  listRecentFiles(): RecentFileEntry[] {
    return readJsonSafe<RecentFileEntry[]>(this.recentFilesPath(), [])
      .filter((f) => f.path && existsSync(f.path))
      .sort((a, b) => b.lastUsedAt - a.lastUsedAt)
      .slice(0, 30)
  }

  /** 项目列表页「最近交付物」：某项目下全部任务的 AI 交付成果，按时间倒序取前 N 项。 */
  projectRecentDeliverables(projectId: string, limit = 12): LocalLibraryEntry[] {
    const project = this.listProjects().find((p) => p.id === projectId)
    if (!project) return []
    const tasks = this.store.listTasks().filter((t) => t.projectId === projectId)
    const rows: LocalLibraryEntry[] = []
    const seen = new Set<string>()
    for (const task of tasks) {
      const turns = readJsonSafe<PersistedTurnItem[]>(this.store.transcriptPath(task.id, task.projectId ?? null), [])
      for (const turn of turns) {
        if (turn.role !== 'assistant' || !Array.isArray(turn.deliverables)) continue
        for (const d of turn.deliverables) {
          if (!d?.path || !existsSync(d.path)) continue
          const key = d.path.toLowerCase()
          if (seen.has(key)) continue
          seen.add(key)
          let size = d.size ?? 0
          let updatedAt = 0
          try {
            const st = statSync(d.path)
            size = st.size
            updatedAt = st.mtimeMs
          } catch {
            continue
          }
          const ext = extname(d.path).toLowerCase()
          const group: LocalLibraryEntry['group'] = ['.png', '.jpg', '.jpeg', '.webp', '.gif'].includes(ext)
            ? 'image'
            : ['.docx', '.pptx', '.xlsx', '.pdf', '.md', '.txt'].includes(ext)
              ? 'doc'
              : 'cad3d'
          rows.push({
            path: d.path,
            name: d.title || basename(d.path),
            group,
            sourceLabel: 'AI 交付成果',
            size,
            updatedAt
          })
        }
      }
    }
    return rows.sort((a, b) => b.updatedAt - a.updatedAt).slice(0, limit)
  }

  addRecentFiles(entries: Array<Omit<RecentFileEntry, 'lastUsedAt'>>): void {
    if (entries.length === 0) return
    const now = Date.now()
    const map = new Map<string, RecentFileEntry>()
    for (const cur of this.listRecentFiles()) {
      map.set(cur.path.toLowerCase(), cur)
    }
    for (const e of entries) {
      if (!e.path || !existsSync(e.path)) continue
      map.set(e.path.toLowerCase(), { ...e, lastUsedAt: now })
    }
    const sorted = [...map.values()].sort((a, b) => b.lastUsedAt - a.lastUsedAt).slice(0, 30)
    writeJsonAtomic(this.recentFilesPath(), sorted)
  }

  removeRecentFile(targetPath: string): RecentFileEntry[] {
    const next = this.listRecentFiles().filter(
      (f) => f.path.toLowerCase() !== targetPath.toLowerCase()
    )
    writeJsonAtomic(this.recentFilesPath(), next)
    return next
  }

  getLibraryFolders(): string[] {
    const cur = readJsonSafe<{ libraryFolders?: unknown }>(this.store.settingsPath(), {})
    if (!Array.isArray(cur.libraryFolders)) return []
    const seen = new Set<string>()
    const out: string[] = []
    for (const raw of cur.libraryFolders) {
      if (typeof raw !== 'string' || !raw.trim()) continue
      const resolved = resolve(raw.trim())
      const key = resolved.toLowerCase()
      if (!seen.has(key) && existsSync(resolved)) {
        seen.add(key)
        out.push(resolved)
      }
    }
    return out
  }

  addLibraryFolder(folderPath: string): LocalLibrarySnapshot {
    const cleaned = folderPath?.trim()
    if (cleaned && existsSync(cleaned)) {
      const resolved = resolve(cleaned)
      const cur = readJsonSafe<Record<string, unknown>>(this.store.settingsPath(), {})
      const existing = this.getLibraryFolders()
      if (!existing.some((d) => d.toLowerCase() === resolved.toLowerCase())) {
        writeJsonAtomic(this.store.settingsPath(), {
          ...cur,
          libraryFolders: [...existing, resolved]
        })
      }
    }
    return this.scanLocalLibrary()
  }

  removeLibraryFolder(folderPath: string): LocalLibrarySnapshot {
    const resolved = resolve(folderPath).toLowerCase()
    const cur = readJsonSafe<Record<string, unknown>>(this.store.settingsPath(), {})
    const next = this.getLibraryFolders().filter((d) => d.toLowerCase() !== resolved)
    writeJsonAtomic(this.store.settingsPath(), { ...cur, libraryFolders: next })
    return this.scanLocalLibrary()
  }

  scanLocalLibrary(): LocalLibrarySnapshot {
    const imageExts = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp', '.svg'])
    const cad3dExts = new Set(['.dwg', '.dxf', '.skp', '.3dm', '.glb', '.gltf', '.obj', '.fbx', '.stl'])
    const docExts = new Set(['.pptx', '.potx', '.pdf', '.xlsx', '.xls', '.xlsm', '.docx', '.doc', '.md'])

    const classifyExt = (filePath: string, kindHint?: string): 'image' | 'cad3d' | 'doc' | null => {
      const ext = extname(filePath).toLowerCase()
      if (imageExts.has(ext) || kindHint === 'image') return 'image'
      if (cad3dExts.has(ext)) return 'cad3d'
      if (docExts.has(ext)) return 'doc'
      return null
    }

    const byPath = new Map<string, LocalLibraryEntry>()
    const folders = this.getLibraryFolders()
    const projects = this.listProjects()
    const tasks = this.store.listTasks()
    const authorizedRoots = [
      this.store.defaultWorkspaceRoot,
      ...projects.map((project) => project.folderPath),
      ...tasks.map((task) => task.rootDir),
      ...folders
    ].filter(Boolean)
    const isAuthorizedLibraryPath = (filePath: string): boolean =>
      authorizedRoots.some((root) => isPathWithinRoot(root, filePath))
    const sourceRank: Record<LocalLibraryEntry['sourceLabel'], number> = {
      'AI 交付成果': 3,
      '近期使用文件': 2,
      '工作区成果': 1
    }

    const upsert = (
      filePath: string,
      nameHint: string | undefined,
      group: 'image' | 'cad3d' | 'doc',
      sourceLabel: LocalLibraryEntry['sourceLabel'],
      sizeHint?: number,
      mtimeHint?: number
    ): void => {
      if (!filePath || !existsSync(filePath)) return
      const resolved = resolve(filePath)
      const key = resolved.toLowerCase()
      let size = sizeHint ?? 0
      let updatedAt = mtimeHint ?? 0
      if (!size || !updatedAt) {
        try {
          const st = statSync(resolved)
          if (!st.isFile()) return
          size = st.size
          updatedAt = st.mtimeMs
        } catch {
          return
        }
      }
      const existing = byPath.get(key)
      if (!existing || sourceRank[sourceLabel] > sourceRank[existing.sourceLabel]) {
        byPath.set(key, {
          path: resolved,
          name: nameHint?.trim() || basename(resolved),
          group,
          sourceLabel,
          size,
          updatedAt: Math.max(updatedAt, existing?.updatedAt ?? 0)
        })
      }
    }

    // 1) 从已登记任务的历史会话中提取工作区内的 AI 交付成果
    for (const task of tasks) {
      const tPath = this.store.transcriptPath(task.id, task.projectId ?? null)
      const turns = readJsonSafe<PersistedTurnItem[]>(tPath, [])
      for (const turn of turns) {
        if (turn.role !== 'assistant' || !Array.isArray(turn.deliverables)) continue
        for (const d of turn.deliverables) {
          if (!d?.path || !isAuthorizedLibraryPath(d.path)) continue
          const group = classifyExt(d.path, d.kind)
          if (!group) continue
          upsert(d.path, d.title || basename(d.path), group, 'AI 交付成果', d.size)
        }
      }
    }

    // 2) 合并近期使用文件
    for (const rf of this.listRecentFiles()) {
      const group = classifyExt(rf.path, rf.kind)
      if (!group) continue
      upsert(rf.path, rf.name, group, '近期使用文件', rf.size, rf.lastUsedAt)
    }

    // 3) 仅扫描默认/已登记任务和项目工作区，以及用户明确添加的资料目录
    const scanRoots = new Map<string, string>()
    for (const r of authorizedRoots) {
      if (!r || !existsSync(r)) continue
      const resolved = resolve(r)
      scanRoots.set(resolved.toLowerCase(), resolved)
    }

    const skipDirs = new Set(['.git', 'node_modules', '.design-agent', '__pycache__', '.venv', 'dist'])
    // 每个扫描根独立预算：全局 400 时工作区成果先扫、挂载的灵感库目录会被挤成 0 条
    const MAX_FILES_PER_ROOT = 400

    const walk = (dir: string, depth: number, budget: { used: number }): void => {
      if (depth > 4 || budget.used >= MAX_FILES_PER_ROOT) return
      let entries
      try {
        entries = readdirSync(dir, { withFileTypes: true })
      } catch {
        return
      }
      for (const entry of entries) {
        if (budget.used >= MAX_FILES_PER_ROOT) break
        const full = join(dir, entry.name)
        if (entry.isDirectory()) {
          if (skipDirs.has(entry.name.toLowerCase())) continue
          walk(full, depth + 1, budget)
        } else if (entry.isFile()) {
          const group = classifyExt(full)
          if (!group) continue
          budget.used++
          upsert(full, entry.name, group, '工作区成果')
        }
      }
    }

    for (const root of scanRoots.values()) {
      walk(root, 0, { used: 0 })
    }

    const items = [...byPath.values()].sort((a, b) => b.updatedAt - a.updatedAt)
    return {
      items,
      folders,
      defaultWorkspaceRoot: this.store.defaultWorkspaceRoot
    }
  }

  readProjectMemory(projectId: string): { memory: string; decisions: string } {
    const projDir = join(this.store.workspacesDir, assertSafeStorageId(projectId, '项目标识'))
    const memPath = join(projDir, 'memory.md')
    const decPath = join(projDir, 'project_decisions.md')
    return {
      memory: existsSync(memPath) ? readFileSync(memPath, 'utf8') : '',
      decisions: existsSync(decPath) ? readFileSync(decPath, 'utf8') : ''
    }
  }

  readCharter(rootDir: string): string {
    if (!rootDir) return ''
    const file = join(rootDir, 'DESIGN-AGENT.md')
    return existsSync(file) ? readFileSync(file, 'utf8') : ''
  }

  saveCharter(rootDir: string, content: string): void {
    if (!rootDir) return
    mkdirSync(rootDir, { recursive: true })
    writeFileSync(join(rootDir, 'DESIGN-AGENT.md'), content, 'utf8')
  }
}
