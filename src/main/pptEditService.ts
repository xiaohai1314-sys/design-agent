import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { PptOperation } from '@shared/protocol'
import { applyPptOperationsToFile } from './pptPatcher'

const MAX_UNDO = 30
const MAX_DRAFTS = 10

export interface PptEditResult {
  ok: boolean
  appliedCount: number
  canUndo: boolean
  error?: string
}

export interface PptUndoResult {
  ok: boolean
  canUndo: boolean
  error?: string
}

/**
 * PPT 手动编辑：写回 + 撤销栈 + 磁盘快照。
 *
 * 编辑直接写回原文件（没有未保存状态）；每次编辑前把旧版本压栈，同时落一份
 * 快照到用户数据目录，重启后撤销栈为空时仍能恢复最近一版。
 */
export class PptEditService {
  private readonly undoStacks = new Map<string, Buffer[]>()
  /** 内存栈已撤销到底的文件：本次会话不再回退磁盘快照，避免跳回较新的版本 */
  private readonly exhausted = new Set<string>()

  constructor(private readonly draftsDir: string) {}

  async apply(pptPath: string, operations: PptOperation[]): Promise<PptEditResult> {
    if (!existsSync(pptPath)) {
      return { ok: false, appliedCount: 0, canUndo: false, error: `PPT 文件不存在：${pptPath}` }
    }
    let before: Buffer
    try {
      before = readFileSync(pptPath)
    } catch (err) {
      return {
        ok: false,
        appliedCount: 0,
        canUndo: false,
        error: err instanceof Error ? err.message : String(err)
      }
    }

    const stack = this.undoStacks.get(pptPath) ?? []
    stack.push(before)
    while (stack.length > MAX_UNDO) stack.shift()
    this.undoStacks.set(pptPath, stack)
    this.exhausted.delete(pptPath)
    this.persistDraft(pptPath, before)

    const result = await applyPptOperationsToFile(pptPath, operations)
    if (!result.ok) {
      stack.pop()
      return { ...result, canUndo: stack.length > 0 }
    }
    return { ...result, canUndo: stack.length > 0 }
  }

  undo(pptPath: string): PptUndoResult {
    const stack = this.undoStacks.get(pptPath) ?? []
    if (stack.length > 0) {
      const previous = stack.pop()!
      try {
        writeFileSync(pptPath, previous)
        if (stack.length === 0) this.exhausted.add(pptPath)
        return { ok: true, canUndo: stack.length > 0 }
      } catch (err) {
        stack.push(previous)
        return {
          ok: false,
          canUndo: stack.length > 0,
          error: err instanceof Error ? err.message : String(err)
        }
      }
    }
    // 内存栈为空：只有本次会话从未撤销过（例如重启后）才用磁盘快照兜底
    if (this.exhausted.has(pptPath)) {
      return { ok: false, canUndo: false, error: '没有可撤销的版本' }
    }
    const draft = this.popLatestDraft(pptPath)
    if (!draft) {
      this.exhausted.add(pptPath)
      return { ok: false, canUndo: false, error: '没有可撤销的版本' }
    }
    try {
      writeFileSync(pptPath, draft)
      return { ok: true, canUndo: false }
    } catch (err) {
      return {
        ok: false,
        canUndo: false,
        error: err instanceof Error ? err.message : String(err)
      }
    }
  }

  private draftKey(pptPath: string): string {
    return createHash('sha1').update(pptPath.toLowerCase()).digest('hex').slice(0, 16)
  }

  private persistDraft(pptPath: string, buf: Buffer): void {
    try {
      mkdirSync(this.draftsDir, { recursive: true })
      const key = this.draftKey(pptPath)
      const name = `${key}-${Date.now()}.pptx`
      writeFileSync(join(this.draftsDir, name), buf)
      const all = readdirSync(this.draftsDir)
        .filter((f) => f.startsWith(`${key}-`) && f.endsWith('.pptx'))
        .sort()
      for (const old of all.slice(0, Math.max(0, all.length - MAX_DRAFTS))) {
        rmSync(join(this.draftsDir, old), { force: true })
      }
    } catch {
      // 快照失败不影响本次编辑
    }
  }

  private popLatestDraft(pptPath: string): Buffer | undefined {
    try {
      const key = this.draftKey(pptPath)
      const files = readdirSync(this.draftsDir)
        .filter((f) => f.startsWith(`${key}-`) && f.endsWith('.pptx'))
        .sort()
      const latest = files[files.length - 1]
      if (!latest) return undefined
      const buf = readFileSync(join(this.draftsDir, latest))
      rmSync(join(this.draftsDir, latest), { force: true })
      return buf
    } catch {
      return undefined
    }
  }
}
