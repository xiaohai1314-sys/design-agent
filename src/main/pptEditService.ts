import { createHash } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync
} from 'node:fs'
import { join, resolve } from 'node:path'
import type { PptOperation } from '@shared/protocol'
import { applyPptOperationsToFile } from './pptPatcher'

const MAX_UNDO = 30
const MAX_DRAFTS = 10

export interface PptEditResult {
  ok: boolean
  appliedCount: number
  canUndo: boolean
  /** 是否还能重做（新编辑会清空重做栈） */
  canRedo?: boolean
  /** 文件当前修订号：每次成功编辑/撤销递增；调用方下次携带 expectedRevision 做并发校验 */
  revision?: number
  error?: string
}

export interface PptUndoResult {
  ok: boolean
  canUndo: boolean
  canRedo?: boolean
  revision?: number
  error?: string
}

interface IdempotencyRecord {
  requestHash: string
  result: PptEditResult
}

const MAX_IDEMPOTENCY = 128

/**
 * PPT 手动编辑：写回 + 撤销栈 + 磁盘快照。
 *
 * 编辑直接写回原文件（没有未保存状态）；每次编辑前把旧版本压栈，同时落一份
 * 快照到用户数据目录，重启后撤销栈为空时仍能恢复最近一版。
 *
 * 借鉴知末 PPT 工作台协议的两个字段：
 * - operationId 幂等：同一操作重放（重连、双击、网络层重试）且请求哈希一致 → 返回缓存结果，
 *   不会把同一次编辑应用两遍；同 id 不同内容 → out_of_scope 拒绝。
 * - expectedRevision 乐观锁：调用方基于旧 revision 发起编辑时拒绝（stale），防止两处同时改。
 */
export class PptEditService {
  private readonly undoStacks = new Map<string, Buffer[]>()
  /** 重做栈：undo 时把被替换的当前版本压入；任何新编辑清空（经典 undo/redo 语义） */
  private readonly redoStacks = new Map<string, Buffer[]>()
  /** 内存栈已撤销到底的文件：本次会话不再回退磁盘快照，避免跳回较新的版本 */
  private readonly exhausted = new Set<string>()
  /** 文件路径 → 当前修订号 */
  private readonly revisions = new Map<string, number>()
  /** 文件路径 → (operationId → 幂等记录)，FIFO 淘汰，上限 128 */
  private readonly idempotency = new Map<string, Map<string, IdempotencyRecord>>()
  /** 文件路径 → 串行链：同一文件的 apply/undo 排队执行，避免读改写并发覆盖 */
  private readonly chains = new Map<string, Promise<unknown>>()

  constructor(private readonly draftsDir: string) {}

  /**
   * 内存表（撤销栈 / revision / 幂等表 / 快照键）统一走这里归一：
   * - 先 resolve：F:\a\d.pptx 与 F:/a/d.pptx、相对路径与绝对路径视为同一文件；
   * - Windows 文件系统不区分大小写，再 toLowerCase（F:\A.pptx 与 f:\a.pptx 同一文件）；
   *   大小写敏感 OS 上必须保留大小写，否则 Report.pptx 与 report.pptx 会错误共用状态。
   * 磁盘 IO 一律走 rawPath，避免 rename 改写文件名大小写或在敏感 OS 上找不到文件。
   */
  private normKey(pptPath: string): string {
    const abs = resolve(pptPath)
    return process.platform === 'win32' ? abs.toLowerCase() : abs
  }

  async apply(
    rawPath: string,
    operations: PptOperation[],
    options?: { operationId?: string; expectedRevision?: number }
  ): Promise<PptEditResult> {
    // key 只用于内存表（撤销栈 / 乐观锁 / 幂等表）；磁盘 IO 必须走 rawPath
    // 保留原大小写，否则 NTFS 上 rename 会把 Report.pptx 改名成 report.pptx，
    // 大小写敏感文件系统上则直接报文件不存在。
    const key = this.normKey(rawPath)
    return this.withLock(key, () => this.applyUnlocked(key, rawPath, operations, options))
  }

  private async applyUnlocked(
    key: string,
    diskPath: string,
    operations: PptOperation[],
    options?: { operationId?: string; expectedRevision?: number }
  ): Promise<PptEditResult> {
    if (!existsSync(diskPath)) {
      return { ok: false, appliedCount: 0, canUndo: false, error: `PPT 文件不存在：${diskPath}` }
    }
    let before: Buffer
    try {
      before = readFileSync(diskPath)
    } catch (err) {
      return {
        ok: false,
        appliedCount: 0,
        canUndo: false,
        error: err instanceof Error ? err.message : String(err)
      }
    }

    const requestHash = createHash('sha256')
      .update(JSON.stringify({ command: 'apply', operations }))
      .digest('hex')

    // 幂等重放：同 operationId 同内容 → 返回上次结果，不再应用
    const opId = options?.operationId
    if (opId) {
      const records = this.idempotency.get(key)
      const prior = records?.get(opId)
      if (prior) {
        if (prior.requestHash !== requestHash) {
          return {
            ok: false,
            appliedCount: 0,
            canUndo: this.canUndo(key),
            revision: this.revisionOf(key),
            error: 'out_of_scope：operationId 与此前请求相同但内容不同'
          }
        }
        return prior.result
      }
    }

    // 乐观锁：调用方声明基于哪个修订号编辑，不符即拒绝
    if (typeof options?.expectedRevision === 'number') {
      const current = this.revisionOf(key)
      if (current !== options.expectedRevision) {
        return {
          ok: false,
          appliedCount: 0,
          canUndo: this.canUndo(key),
          revision: current,
          error: `stale：文件已被其他编辑更新（期望 revision ${options.expectedRevision}，当前 ${current}），请刷新后重试`
        }
      }
    }

    const stack = this.undoStacks.get(key) ?? []
    stack.push(before)
    while (stack.length > MAX_UNDO) stack.shift()
    this.undoStacks.set(key, stack)
    this.exhausted.delete(key)
    this.persistDraft(key, before)

    const result = await applyPptOperationsToFile(diskPath, operations)
    if (!result.ok) {
      stack.pop()
      return { ...result, canUndo: stack.length > 0 }
    }
    const revision = this.bumpRevision(key)
    // 新编辑让旧的重做链失效（经典 undo/redo 语义）
    this.redoStacks.delete(key)
    const withRevision = { ...result, canUndo: stack.length > 0, canRedo: false, revision }
    if (opId) this.rememberIdempotency(key, opId, requestHash, withRevision)
    return withRevision
  }

  async undo(rawPath: string): Promise<PptUndoResult> {
    const key = this.normKey(rawPath)
    return this.withLock(key, () => this.undoUnlocked(key, rawPath))
  }

  private undoUnlocked(key: string, diskPath: string): PptUndoResult {
    const stack = this.undoStacks.get(key) ?? []
    if (stack.length > 0) {
      const previous = stack.pop()!
      const current = this.readIfExists(diskPath)
      try {
        this.writeAtomic(diskPath, previous)
        if (current) this.pushRedo(key, current)
        if (stack.length === 0) this.exhausted.add(key)
        return {
          ok: true,
          canUndo: stack.length > 0,
          canRedo: this.canRedo(key),
          revision: this.bumpRevision(key)
        }
      } catch (err) {
        stack.push(previous)
        return {
          ok: false,
          canUndo: stack.length > 0,
          canRedo: this.canRedo(key),
          error: err instanceof Error ? err.message : String(err)
        }
      }
    }
    // 内存栈为空：只有本次会话从未撤销过（例如重启后）才用磁盘快照兜底
    if (this.exhausted.has(key)) {
      return { ok: false, canUndo: false, canRedo: this.canRedo(key), error: '没有可撤销的版本' }
    }
    const draft = this.popLatestDraft(key)
    if (!draft) {
      this.exhausted.add(key)
      return { ok: false, canUndo: false, canRedo: this.canRedo(key), error: '没有可撤销的版本' }
    }
    const current = this.readIfExists(diskPath)
    try {
      this.writeAtomic(diskPath, draft)
      if (current) this.pushRedo(key, current)
      return { ok: true, canUndo: false, canRedo: this.canRedo(key), revision: this.bumpRevision(key) }
    } catch (err) {
      return {
        ok: false,
        canUndo: false,
        canRedo: this.canRedo(key),
        error: err instanceof Error ? err.message : String(err)
      }
    }
  }

  async redo(rawPath: string): Promise<PptUndoResult> {
    const key = this.normKey(rawPath)
    return this.withLock(key, () => this.redoUnlocked(key, rawPath))
  }

  private redoUnlocked(key: string, diskPath: string): PptUndoResult {
    const stack = this.redoStacks.get(key) ?? []
    const next = stack.pop()
    if (!next) {
      return { ok: false, canUndo: this.canUndo(key), canRedo: false, error: '没有可重做的版本' }
    }
    const current = this.readIfExists(diskPath)
    try {
      this.writeAtomic(diskPath, next)
      // 重做把当前版本压回撤销栈：Ctrl+Z 能再撤回去
      if (current) {
        const undo = this.undoStacks.get(key) ?? []
        undo.push(current)
        while (undo.length > MAX_UNDO) undo.shift()
        this.undoStacks.set(key, undo)
        this.exhausted.delete(key)
      }
      return {
        ok: true,
        canUndo: this.canUndo(key),
        canRedo: stack.length > 0,
        revision: this.bumpRevision(key)
      }
    } catch (err) {
      stack.push(next)
      return {
        ok: false,
        canUndo: this.canUndo(key),
        canRedo: this.canRedo(key),
        error: err instanceof Error ? err.message : String(err)
      }
    }
  }

  private readIfExists(path: string): Buffer | undefined {
    try {
      return existsSync(path) ? readFileSync(path) : undefined
    } catch {
      return undefined
    }
  }

  private pushRedo(key: string, buf: Buffer): void {
    const stack = this.redoStacks.get(key) ?? []
    stack.push(buf)
    while (stack.length > MAX_UNDO) stack.shift()
    this.redoStacks.set(key, stack)
  }

  /** 原子写盘：先写同目录临时文件再 renameSync 替换，中途失败不会把原 PPT 写坏 */
  private writeAtomic(target: string, buf: Buffer): void {
    const tmp = `${target}.tmp-undo-${process.pid}-${Date.now()}`
    try {
      writeFileSync(tmp, buf)
      renameSync(tmp, target)
    } finally {
      if (existsSync(tmp)) {
        try {
          unlinkSync(tmp)
        } catch {
          // ignore cleanup failure
        }
      }
    }
  }

  /** 同一文件的写操作串行化：后续操作挂在前一个操作之后，失败也不阻断队列 */
  private withLock<T>(key: string, fn: () => Promise<T> | T): Promise<T> {
    const prev = this.chains.get(key) ?? Promise.resolve()
    const run = prev.then(fn, fn)
    this.chains.set(
      key,
      run.then(
        () => undefined,
        () => undefined
      )
    )
    return run
  }

  private revisionOf(pptPath: string): number {
    return this.revisions.get(pptPath) ?? 0
  }

  private bumpRevision(pptPath: string): number {
    const next = this.revisionOf(pptPath) + 1
    this.revisions.set(pptPath, next)
    return next
  }

  private canUndo(pptPath: string): boolean {
    return (this.undoStacks.get(pptPath)?.length ?? 0) > 0
  }

  private canRedo(pptPath: string): boolean {
    return (this.redoStacks.get(pptPath)?.length ?? 0) > 0
  }

  private rememberIdempotency(
    pptPath: string,
    operationId: string,
    requestHash: string,
    result: PptEditResult
  ): void {
    let records = this.idempotency.get(pptPath)
    if (!records) {
      records = new Map()
      this.idempotency.set(pptPath, records)
    }
    records.set(operationId, { requestHash, result })
    while (records.size > MAX_IDEMPOTENCY) {
      const oldest = records.keys().next().value
      if (oldest === undefined) break
      records.delete(oldest)
    }
  }

  private draftKey(pptPath: string): string {
    // 调用方已传入 normKey 归一后的 key；这里封装同一口径，避免以后改动时表单化
    return createHash('sha1').update(this.normKey(pptPath)).digest('hex').slice(0, 16)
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
