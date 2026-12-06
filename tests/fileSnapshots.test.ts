import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  capturePreEditSnapshot,
  listFileSnapshots,
  recordImageLineageSnapshot,
  restoreFileSnapshot
} from '../src/shared/fileSnapshots'

describe('fileSnapshots', () => {
  let root: string
  let target: string

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'file-snap-'))
    target = join(root, 'design.md')
    writeFileSync(target, '原始内容')
  })

  afterEach(() => {
    rmSync(root, { recursive: true, force: true })
  })

  it('修改前拍快照，可列出并回滚', () => {
    const entry = capturePreEditSnapshot({ targetPath: target, rootDir: root, sourceTool: 'test' })
    expect(entry).not.toBeNull()
    expect(entry!.size).toBe(Buffer.byteLength('原始内容'))
    expect(entry!.kind).toBe('text')

    writeFileSync(target, '改后内容')
    const listed = listFileSnapshots({ filePath: target, rootDir: root })
    expect(listed.some((e) => e.id === entry!.id)).toBe(true)

    const res = restoreFileSnapshot({ filePath: target, rootDir: root, snapshotId: entry!.id })
    expect(res.ok).toBe(true)
    expect(res.restoredFrom?.id).toBe(entry!.id)
  })

  it('重复内容不重复落盘', () => {
    const first = capturePreEditSnapshot({ targetPath: target, rootDir: root, sourceTool: 'test' })
    const second = capturePreEditSnapshot({ targetPath: target, rootDir: root, sourceTool: 'test' })
    expect(second?.id).toBe(first?.id)
  })

  it('不存在的目标返回 null / 空列表', () => {
    const missing = join(root, 'missing.md')
    expect(capturePreEditSnapshot({ targetPath: missing, rootDir: root, sourceTool: 'test' })).toBeNull()
    expect(listFileSnapshots({ filePath: missing, rootDir: root })).toEqual([])
    expect(restoreFileSnapshot({ filePath: missing, rootDir: root, snapshotId: 'x' }).ok).toBe(false)
  })

  it('图片溯源快照记录 beforeRefPath 且判定为 image', () => {
    const before = join(root, 'ref.png')
    writeFileSync(before, Buffer.from([0x89, 0x50, 0x4e, 0x47]))
    const entry = recordImageLineageSnapshot({
      afterPath: target,
      beforeRefPath: before,
      rootDir: root,
      sourceTool: 'test'
    })
    expect(entry?.kind).toBe('image')
    expect(entry?.beforeRefPath).toBe(before.replace(/\\/g, '/'))
  })

  it('回滚未知 id 给出明确错误', () => {
    const res = restoreFileSnapshot({ filePath: target, rootDir: root, snapshotId: 'does-not-exist' })
    expect(res.ok).toBe(false)
    expect(res.error).toContain('未找到')
  })
})
