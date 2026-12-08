import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { copyFileSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { PptOperation } from '@shared/protocol'
import { PptEditService } from '../src/main/pptEditService'

const FIXTURE = join(process.cwd(), 'scripts', 'fixtures', 'ppt', 'sample.pptx')

let sandbox = ''
let deckPath = ''
let draftsDir = ''

const BG_GREEN: PptOperation[] = [{ op: 'set_background', slideId: 'slide-1', colorHex: '00FF00' }]

beforeAll(() => {
  sandbox = mkdtempSync(join(tmpdir(), 'ppt-undo-test-'))
  deckPath = join(sandbox, 'sample.pptx')
  draftsDir = join(sandbox, 'drafts')
  copyFileSync(FIXTURE, deckPath)
})

afterAll(() => {
  rmSync(sandbox, { recursive: true, force: true })
})

function resetDeck(): Buffer {
  copyFileSync(FIXTURE, deckPath)
  rmSync(draftsDir, { recursive: true, force: true })
  return readFileSync(deckPath)
}

describe('PptEditService', () => {
  it('内存栈撤销把文件还原到编辑前', async () => {
    const original = resetDeck()
    const svc = new PptEditService(draftsDir)

    const apply = await svc.apply(deckPath, BG_GREEN)
    expect(apply.ok).toBe(true)
    expect(apply.canUndo).toBe(true)
    expect(readFileSync(deckPath).equals(original)).toBe(false)

    const undo = await svc.undo(deckPath)
    expect(undo.ok).toBe(true)
    expect(readFileSync(deckPath).equals(original)).toBe(true)
  })

  it('撤销后可重做，重做后再撤销回到原样', async () => {
    const original = resetDeck()
    const svc = new PptEditService(draftsDir)
    const apply = await svc.apply(deckPath, BG_GREEN)
    expect(apply.canRedo).toBe(false)
    const edited = readFileSync(deckPath)

    const undo = await svc.undo(deckPath)
    expect(undo.ok).toBe(true)
    expect(undo.canRedo).toBe(true)
    expect(readFileSync(deckPath).equals(original)).toBe(true)

    const redo = await svc.redo(deckPath)
    expect(redo.ok).toBe(true)
    expect(readFileSync(deckPath).equals(edited)).toBe(true)

    const undo2 = await svc.undo(deckPath)
    expect(undo2.ok).toBe(true)
    expect(readFileSync(deckPath).equals(original)).toBe(true)
  })

  it('新编辑清空重做栈', async () => {
    resetDeck()
    const svc = new PptEditService(draftsDir)
    await svc.apply(deckPath, BG_GREEN)
    await svc.undo(deckPath)
    const next = await svc.apply(deckPath, [
      { op: 'set_background', slideId: 'slide-1', colorHex: '0000FF' }
    ])
    expect(next.ok).toBe(true)
    expect(next.canRedo).toBe(false)
    expect((await svc.redo(deckPath)).ok).toBe(false)
  })

  it('重启后内存栈为空，从磁盘快照恢复', async () => {
    const original = resetDeck()
    const first = new PptEditService(draftsDir)
    await first.apply(deckPath, BG_GREEN)

    const restarted = new PptEditService(draftsDir)
    const undo = await restarted.undo(deckPath)
    expect(undo.ok).toBe(true)
    expect(readFileSync(deckPath).equals(original)).toBe(true)
  })

  it('内存栈撤销到底后不再回跳磁盘里的较新版本', async () => {
    const original = resetDeck()
    const svc = new PptEditService(draftsDir)
    await svc.apply(deckPath, BG_GREEN)

    expect((await svc.undo(deckPath)).ok).toBe(true)
    const second = await svc.undo(deckPath)
    expect(second.ok).toBe(false)
    expect(readFileSync(deckPath).equals(original)).toBe(true)
  })

  it('写回失败时回滚内存栈，文件保持原样', async () => {
    const original = resetDeck()
    const svc = new PptEditService(draftsDir)

    const failed = await svc.apply(deckPath, [
      { op: 'insert_image', slideId: 'slide-1', dataUrl: 'data:image/png;base64,@@@' }
    ])
    expect(failed.ok).toBe(false)
    expect(failed.canUndo).toBe(false)
    expect(readFileSync(deckPath).equals(original)).toBe(true)
  })

  it('磁盘快照按文件保留最近 10 份', async () => {
    resetDeck()
    const capDir = join(sandbox, 'drafts-cap')
    rmSync(capDir, { recursive: true, force: true })
    const svc = new PptEditService(capDir)
    for (let i = 0; i < 12; i++) {
      await svc.apply(deckPath, [
        { op: 'set_background', slideId: 'slide-1', colorHex: i % 2 === 0 ? 'FF0000' : '00FF00' }
      ])
    }
    expect(readdirSync(capDir).filter((f) => f.endsWith('.pptx'))).toHaveLength(10)
  })

  it('operationId 幂等：同 id 同内容重放返回缓存结果，文件只被应用一次', async () => {
    const original = resetDeck()
    const svc = new PptEditService(draftsDir)

    const first = await svc.apply(deckPath, BG_GREEN, { operationId: 'op-1' })
    expect(first.ok).toBe(true)
    expect(first.revision).toBe(1)
    const afterFirst = readFileSync(deckPath)

    // 重放：同 operationId 同内容 → 返回缓存结果，文件不再变化
    const replay = await svc.apply(deckPath, BG_GREEN, { operationId: 'op-1' })
    expect(replay.ok).toBe(true)
    expect(replay.revision).toBe(1)
    expect(readFileSync(deckPath).equals(afterFirst)).toBe(true)

    // 同 id 不同内容 → out_of_scope 拒绝
    const conflict = await svc.apply(deckPath, [{ op: 'set_background', slideId: 'slide-1', colorHex: '0000FF' }], {
      operationId: 'op-1'
    })
    expect(conflict.ok).toBe(false)
    expect(conflict.error).toContain('out_of_scope')
    expect(readFileSync(deckPath).equals(afterFirst)).toBe(true)
    void original
  })

  it('expectedRevision 乐观锁：基于旧修订号的编辑被拒绝（stale），同步最新 revision 后可重试', async () => {
    resetDeck()
    const svc = new PptEditService(draftsDir)

    const first = await svc.apply(deckPath, BG_GREEN, { operationId: 'r-1' })
    expect(first.revision).toBe(1)

    // 模拟另一处编辑已把 revision 推进到 2
    const second = await svc.apply(deckPath, [{ op: 'set_background', slideId: 'slide-1', colorHex: 'FF0000' }], {
      operationId: 'r-2'
    })
    expect(second.revision).toBe(2)

    // 携带旧 revision 提交 → stale 拒绝，并返回当前 revision
    const stale = await svc.apply(deckPath, [{ op: 'set_background', slideId: 'slide-1', colorHex: '0000FF' }], {
      operationId: 'r-3',
      expectedRevision: 1
    })
    expect(stale.ok).toBe(false)
    expect(stale.error).toContain('stale')
    expect(stale.revision).toBe(2)

    // 携带当前 revision 提交 → 成功，revision 推进到 3
    const fresh = await svc.apply(deckPath, [{ op: 'set_background', slideId: 'slide-1', colorHex: '0000FF' }], {
      operationId: 'r-4',
      expectedRevision: 2
    })
    expect(fresh.ok).toBe(true)
    expect(fresh.revision).toBe(3)
  })

  it('undo 也推进 revision，乐观锁能感知撤销', async () => {
    resetDeck()
    const svc = new PptEditService(draftsDir)
    const applied = await svc.apply(deckPath, BG_GREEN, { operationId: 'u-1' })
    expect(applied.revision).toBe(1)

    const undone = await svc.undo(deckPath)
    expect(undone.ok).toBe(true)
    expect(undone.revision).toBe(2)

    const stale = await svc.apply(deckPath, BG_GREEN, { operationId: 'u-2', expectedRevision: 1 })
    expect(stale.ok).toBe(false)
    expect(stale.error).toContain('stale')
  })

  it('大小写路径：apply 不改变磁盘文件名大小写，normKey 只做内存表 key', async () => {
    resetDeck()
    // 原文件 sample.pptx；用大写写法路径访问（NTFS 指向同一文件），apply 后
    // 文件名必须仍保持 sample.pptx 的原始大小写，不能被改写成全小写
    const upperPath = join(sandbox, 'SAMPLE.pptx')
    copyFileSync(FIXTURE, upperPath)
    const svc = new PptEditService(draftsDir)

    const res = await svc.apply(upperPath, BG_GREEN, { operationId: 'case-1' })
    expect(res.ok).toBe(true)

    const names = readdirSync(sandbox).filter((f) => f.endsWith('.pptx'))
    expect(names).toContain('SAMPLE.pptx')
    // 全小写路径看到的仍是同一个文件（NTFS 大小写不敏感），撤销栈共享一份
    const replay = await svc.apply(upperPath.toLowerCase(), BG_GREEN, {
      operationId: 'case-1',
      expectedRevision: res.revision
    })
    expect(replay.ok).toBe(true)
    expect(replay.revision).toBe(1) // 幂等重放返回缓存 revision

    // undo 用原大小写路径写回也不改名
    const undone = await svc.undo(upperPath)
    expect(undone.ok).toBe(true)
    expect(readdirSync(sandbox).filter((f) => f.endsWith('.pptx'))).toContain('SAMPLE.pptx')
    rmSync(upperPath, { force: true })
  })
})
