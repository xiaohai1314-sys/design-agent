import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { JobManager } from '../src/main/jobManager'

const dirs: string[] = []
function tempDir(): string {
  const d = mkdtempSync(join(tmpdir(), 'job-manager-'))
  dirs.push(d)
  return d
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 0))

describe('JobManager · 统一任务账本', () => {
  it('load 把上次退出遗留的 running 标为 interrupted 并写回磁盘', () => {
    const dir = tempDir()
    writeFileSync(
      join(dir, 'a.json'),
      JSON.stringify({
        id: 'a',
        kind: 'demo',
        title: '遗留任务',
        status: 'running',
        cancellable: true,
        createdAt: 1,
        updatedAt: 1
      }),
      'utf8'
    )
    const jm = new JobManager(dir)
    jm.load()
    const job = jm.get('a')!
    expect(job.status).toBe('interrupted')
    expect(job.cancellable).toBe(false)
    const onDisk = JSON.parse(readFileSync(join(dir, 'a.json'), 'utf8')) as { status: string }
    expect(onDisk.status).toBe('interrupted')
  })

  it('track 成功/失败落终态并持久化', async () => {
    const dir = tempDir()
    const jm = new JobManager(dir)
    const ok = await jm.track({
      kind: 'demo',
      title: '成功任务',
      execute: async ({ report }) => {
        report({ step: '第一步', progress: 50 })
        return 42
      }
    })
    expect(ok.reused).toBe(false)
    expect(ok.result).toBe(42)
    expect(ok.job.status).toBe('succeeded')
    expect(ok.job.progress).toBe(100)

    await expect(
      jm.track({
        kind: 'demo',
        title: '失败任务',
        execute: async () => {
          throw new Error('boom')
        }
      })
    ).rejects.toThrow('boom')
    const failed = jm.list().find((j) => j.title === '失败任务')!
    expect(failed.status).toBe('failed')
    expect(failed.error).toContain('boom')

    // 落盘文件可被新实例读回（模拟重启）
    const restarted = new JobManager(dir)
    restarted.load()
    expect(restarted.get(ok.job.id)?.status).toBe('succeeded')
  })

  it('幂等键：进行中复用，终态后可重新执行', async () => {
    const dir = tempDir()
    const jm = new JobManager(dir)
    let release!: () => void
    const gate = new Promise<void>((r) => {
      release = r
    })
    const first = jm.track({
      kind: 'demo',
      title: '长任务',
      idempotencyKey: 'k1',
      execute: async () => {
        await gate
        return 'done'
      }
    })
    await tick()
    const running = jm.list().find((j) => j.status === 'running')!
    const second = await jm.track({
      kind: 'demo',
      title: '长任务',
      idempotencyKey: 'k1',
      execute: async () => 'x'
    })
    expect(second.reused).toBe(true)
    expect(second.job.id).toBe(running.id)

    release()
    await first
    const third = await jm.track({
      kind: 'demo',
      title: '长任务',
      idempotencyKey: 'k1',
      execute: async () => 'again'
    })
    expect(third.reused).toBe(false)
    expect(third.result).toBe('again')
  })

  it('cancel 只对 cancellable 任务生效；取消后落 cancelled', async () => {
    const dir = tempDir()
    const jm = new JobManager(dir)
    let cancelCalled = false
    const tracked = jm.track({
      kind: 'demo',
      title: '可取消任务',
      cancellable: true,
      registerCanceller: (id) =>
        jm.registerCanceller(id, () => {
          cancelCalled = true
        }),
      execute: async ({ signal }) => {
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(resolve, 5000)
          signal.addEventListener('abort', () => {
            clearTimeout(timer)
            reject(new Error('aborted'))
          })
        })
        return 'x'
      }
    })
    await tick()
    const running = jm.list().find((j) => j.status === 'running')!
    expect(jm.cancel(running.id)).toBe(true)
    await expect(tracked).rejects.toThrow()
    expect(cancelCalled).toBe(true)
    expect(jm.get(running.id)?.status).toBe('cancelled')

    const nonCancel = await jm.track({ kind: 'demo', title: '不可取消任务', execute: async () => 1 })
    expect(jm.cancel(nonCancel.job.id)).toBe(false)
  })

  it('运行时 job-event 镜像：start 幂等、update 进度、finish 落终态', () => {
    const jm = new JobManager(tempDir())
    const base = {
      type: 'job-event' as const,
      jobId: 'document-index:/docs',
      kind: 'document-index',
      title: '重建文档索引'
    }
    jm.applyRuntimeJobEvent({ ...base, action: 'start' })
    const running = jm.list().find((j) => j.kind === 'document-index')!
    expect(running.status).toBe('running')
    expect(running.cancellable).toBe(false)

    jm.applyRuntimeJobEvent({ ...base, action: 'start' })
    expect(jm.list().filter((j) => j.kind === 'document-index')).toHaveLength(1)

    jm.applyRuntimeJobEvent({ ...base, action: 'update', step: '抽取 1/3', progress: 33 })
    expect(jm.get(running.id)?.progress).toBe(33)

    jm.applyRuntimeJobEvent({ ...base, action: 'finish', status: 'failed', error: 'boom' })
    expect(jm.get(running.id)?.status).toBe('failed')
    expect(jm.get(running.id)?.error).toContain('boom')
  })

  it('子代理事件镜像：running 创建可取消任务、tool 更新步骤、终态落定', () => {    const jm = new JobManager(tempDir())
    const cancelled: string[] = []
    const base = {
      threadId: 't1',
      parentToolCallId: 'call1',
      cancelTask: (id: string) => cancelled.push(id)
    }
    jm.applySubagentEvent({
      ...base,
      stream: { type: 'status', status: 'running', description: '研究规范更新', taskId: 'task-1' }
    })
    const job = jm.list().find((j) => j.kind === 'async-subagent')!
    expect(job.status).toBe('running')
    expect(job.cancellable).toBe(true)
    expect(job.title).toBe('研究规范更新')

    jm.applySubagentEvent({
      ...base,
      stream: { type: 'tool', name: 'web_search', message: '联网检索' }
    })
    expect(jm.get(job.id)?.step).toBe('调用 web_search')

    expect(jm.cancel(job.id)).toBe(true)
    expect(cancelled).toEqual(['task-1'])

    jm.applySubagentEvent({
      ...base,
      stream: { type: 'status', status: 'cancelled', description: '研究规范更新', taskId: 'task-1' }
    })
    expect(jm.get(job.id)?.status).toBe('cancelled')
  })

  it('input 随账本持久化；resume 只恢复 interrupted 任务', () => {
    const dir = tempDir()
    const jm = new JobManager(dir)
    const job = jm.create({ kind: 'demo', title: '可续跑', input: { folder: 'F:/docs' } })

    const restarted = new JobManager(dir)
    restarted.load()
    const loaded = restarted.get(job.id)!
    expect(loaded.status).toBe('interrupted')
    expect(loaded.input).toEqual({ folder: 'F:/docs' })

    const resumed = restarted.resume(job.id, { cancellable: true })
    expect(resumed?.status).toBe('running')
    expect(resumed?.cancellable).toBe(true)
    // 已经在 running 的任务不再二次恢复
    expect(restarted.resume(job.id)).toBeUndefined()
  })

  it('超过 64KB 的 input 落盘时被丢弃，其余字段保留', () => {
    const dir = tempDir()
    const jm = new JobManager(dir)
    const big = 'x'.repeat(70 * 1024)
    const job = jm.create({ kind: 'demo', title: '大输入', input: { big } })
    const onDisk = JSON.parse(readFileSync(join(dir, `${job.id}.json`), 'utf8')) as {
      input?: unknown
      title?: string
    }
    expect(onDisk.input).toBeUndefined()
    expect(onDisk.title).toBe('大输入')
    // 内存里仍保留（本进程内不影响执行）
    expect(jm.get(job.id)?.input).toBeDefined()
  })
})
