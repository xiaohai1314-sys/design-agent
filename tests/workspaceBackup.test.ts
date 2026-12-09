import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import JSZip from 'jszip'
import {
  WORKSPACE_BACKUP_SCHEMA,
  defaultBackupFileName,
  exportWorkspaceBackup,
  restoreWorkspaceBackup
} from '../src/main/workspaceBackup'

const dirs: string[] = []
const tmp = (prefix: string): string => {
  const d = mkdtempSync(join(tmpdir(), prefix))
  dirs.push(d)
  return d
}
const write = (path: string, content: string): void => {
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(path, content, 'utf8')
}

afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

describe('exportWorkspaceBackup', () => {
  it('打包会话数据、工作区 .design-agent 与 DESIGN-AGENT.md', async () => {
    const userData = tmp('backup-user-')
    const root = tmp('backup-root-')
    write(join(userData, 'workspaces', 'p1', 'conversations', 't1', 'transcript.json'), '[]')
    write(join(userData, 'canvas', 'global.json'), '{"nodes":[]}')
    write(join(root, '.design-agent', 'plans', 'plan.json'), '{}')
    write(join(root, '.design-agent', 'renders', 'r.png'), 'png')
    write(join(root, '.design-agent', 'memory.md'), '# memory')
    write(join(root, 'DESIGN-AGENT.md'), '# charter')

    const zipPath = join(tmp('backup-out-'), 'b.zip')
    const res = await exportWorkspaceBackup({ zipPath, userData, rootDirs: [root], appVersion: '1.0.2' })
    expect(res.ok).toBe(true)
    expect(res.files).toBe(6)

    const zip = await JSZip.loadAsync(readFileSync(zipPath))
    const names = Object.keys(zip.files)
    expect(names).toContain('app/workspaces/p1/conversations/t1/transcript.json')
    expect(names).toContain('app/canvas/global.json')
    expect(names).toContain('workspaces/w1/.design-agent/plans/plan.json')
    expect(names).toContain('workspaces/w1/.design-agent/renders/r.png')
    expect(names).toContain('workspaces/w1/DESIGN-AGENT.md')
    const manifest = JSON.parse(await zip.file('manifest.json')!.async('string'))
    expect(manifest.schema).toBe(WORKSPACE_BACKUP_SCHEMA)
    expect(manifest.workspaces).toEqual([{ key: 'w1', rootDir: root }])
  })

  it('跳过不存在的工作区根目录', async () => {
    const userData = tmp('backup-user-')
    const zipPath = join(tmp('backup-out-'), 'b.zip')
    const res = await exportWorkspaceBackup({
      zipPath,
      userData,
      rootDirs: [join(userData, 'missing')]
    })
    expect(res.ok).toBe(true)
    const zip = await JSZip.loadAsync(readFileSync(zipPath))
    const manifest = JSON.parse(await zip.file('manifest.json')!.async('string'))
    expect(manifest.workspaces).toEqual([])
  })
})

describe('restoreWorkspaceBackup', () => {
  it('写回已知工作区并把旧数据改名为 pre-restore', async () => {
    const userData = tmp('backup-user-')
    const root = tmp('backup-root-')
    write(join(userData, 'workspaces', 'p1', 'transcript.json'), 'new')
    write(join(root, '.design-agent', 'plans', 'plan.json'), '{"v":2}')
    write(join(root, '.design-agent', 'memory.md'), '# new memory')
    write(join(root, 'DESIGN-AGENT.md'), '# new charter')
    const zipPath = join(tmp('backup-out-'), 'b.zip')
    expect((await exportWorkspaceBackup({ zipPath, userData, rootDirs: [root] })).ok).toBe(true)

    write(join(root, '.design-agent', 'plans', 'plan.json'), '{"v":3}')
    write(join(root, '.design-agent', 'memory.md'), '# local edit')
    const res = await restoreWorkspaceBackup({ zipPath, userData, allowedRoots: [root] })
    expect(res.ok).toBe(true)
    expect(res.workspaces).toBe(1)
    expect(readFileSync(join(root, '.design-agent', 'plans', 'plan.json'), 'utf8')).toBe('{"v":2}')
    expect(readFileSync(join(root, '.design-agent', 'memory.md'), 'utf8')).toBe('# new memory')
    const entries = readdirSync(root) as string[]
    expect(entries.some((name) => name.startsWith('.design-agent.pre-restore-'))).toBe(true)
  })

  it('根目录不在允许列表时恢复到 restored-workspaces', async () => {
    const userData = tmp('backup-user-')
    const root = tmp('backup-root-')
    write(join(root, '.design-agent', 'plans', 'plan.json'), '{}')
    const zipPath = join(tmp('backup-out-'), 'b.zip')
    await exportWorkspaceBackup({ zipPath, userData, rootDirs: [root] })

    const userData2 = tmp('backup-user2-')
    const res = await restoreWorkspaceBackup({ zipPath, userData: userData2, allowedRoots: [] })
    expect(res.ok).toBe(true)
    expect(res.warnings.length).toBe(1)
    expect(
      existsSync(join(userData2, 'restored-workspaces', 'w1', '.design-agent', 'plans', 'plan.json'))
    ).toBe(true)
  })

  it('拒绝包含非法路径的备份', async () => {
    const zip = new JSZip()
    zip.file(
      'manifest.json',
      JSON.stringify({ schema: WORKSPACE_BACKUP_SCHEMA, createdAt: 1, workspaces: [], skippedFiles: 0 })
    )
    zip.file('../evil.txt', 'x')
    const zipPath = join(tmp('backup-evil-'), 'evil.zip')
    writeFileSync(zipPath, await zip.generateAsync({ type: 'nodebuffer' }))

    const res = await restoreWorkspaceBackup({
      zipPath,
      userData: tmp('backup-user-'),
      allowedRoots: []
    })
    expect(res.ok).toBe(false)
    expect(res.error).toContain('非法路径')
  })
})

describe('defaultBackupFileName', () => {
  it('按本地时间生成带时间戳的 zip 名', () => {
    const name = defaultBackupFileName(new Date(2026, 11, 9, 8, 5))
    expect(name).toBe('design-agent-backup-20261209-0805.zip')
  })
})
