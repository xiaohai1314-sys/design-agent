import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { clearStorageEntry, getStorageSummary } from '../src/main/storageService'

describe('storageService', () => {
  let root: string

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'storage-service-'))
  })

  afterEach(() => {
    rmSync(root, { recursive: true, force: true })
  })

  it('扫描白名单目录并汇总占用', async () => {
    mkdirSync(join(root, 'thumb-cache'), { recursive: true })
    writeFileSync(join(root, 'thumb-cache', 'a.png'), Buffer.alloc(1024))
    writeFileSync(join(root, 'thumb-cache', 'b.png'), Buffer.alloc(2048))
    mkdirSync(join(root, 'cache', 'cad'), { recursive: true })
    writeFileSync(join(root, 'cache', 'cad', 'x.bin'), Buffer.alloc(512))
    mkdirSync(join(root, 'workspaces'), { recursive: true })
    writeFileSync(join(root, 'workspaces', 'task.json'), '{}')

    const summary = await getStorageSummary(root)
    expect(summary.userDataDir).toBe(root)
    expect(summary.entries.length).toBeGreaterThan(5)
    const thumb = summary.entries.find((e) => e.id === 'thumb-cache')!
    expect(thumb.exists).toBe(true)
    expect(thumb.clearable).toBe(true)
    expect(thumb.sizeBytes).toBe(3072)
    expect(thumb.fileCount).toBe(2)
    const cad = summary.entries.find((e) => e.id === 'cache-cad')!
    expect(cad.sizeBytes).toBe(512)
    const workspaces = summary.entries.find((e) => e.id === 'workspaces')!
    expect(workspaces.clearable).toBe(false)
    expect(workspaces.sizeBytes).toBe(2)
    expect(summary.totalBytes).toBeGreaterThanOrEqual(3072 + 512 + 2)
  })

  it('清理缓存目录后重建空目录并返回释放字节数', async () => {
    mkdirSync(join(root, 'thumb-cache', 'nested'), { recursive: true })
    writeFileSync(join(root, 'thumb-cache', 'nested', 'a.png'), Buffer.alloc(4096))
    const res = await clearStorageEntry(root, 'thumb-cache')
    expect(res.ok).toBe(true)
    expect(res.freedBytes).toBe(4096)
    expect(existsSync(join(root, 'thumb-cache'))).toBe(true)
    const summary = await getStorageSummary(root)
    expect(summary.entries.find((e) => e.id === 'thumb-cache')!.sizeBytes).toBe(0)
  })

  it('日志目录只清理目录内文件，保留目录本身', async () => {
    mkdirSync(join(root, 'logs'), { recursive: true })
    writeFileSync(join(root, 'logs', 'main.log'), 'log')
    const res = await clearStorageEntry(root, 'logs')
    expect(res.ok).toBe(true)
    expect(existsSync(join(root, 'logs'))).toBe(true)
    expect(existsSync(join(root, 'logs', 'main.log'))).toBe(false)
  })

  it('拒绝清理数据目录与未知项', async () => {
    mkdirSync(join(root, 'workspaces'), { recursive: true })
    writeFileSync(join(root, 'workspaces', 'keep.json'), 'keep')
    const dataRes = await clearStorageEntry(root, 'workspaces')
    expect(dataRes.ok).toBe(false)
    expect(readFileSync(join(root, 'workspaces', 'keep.json'), 'utf8')).toBe('keep')
    const unknownRes = await clearStorageEntry(root, 'no-such-entry')
    expect(unknownRes.ok).toBe(false)
  })

  it('目录不存在时清理仍视为成功', async () => {
    const res = await clearStorageEntry(root, 'cache-models')
    expect(res.ok).toBe(true)
    expect(res.freedBytes).toBe(0)
  })
})
