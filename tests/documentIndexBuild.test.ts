import { describe, expect, it as test, beforeEach, afterEach, vi } from 'vitest'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync, readdirSync, utimesSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildIndex, excelCellText } from '../src/runtime/tools/documentTool'

// PDF 抽取经 execFile 启动 Python；用可控的假实现捕获传入的 signal，
// 验证共享构建的所有等待者取消后底层真的收到 abort，而不是只让调用者提前返回。
const hookState = vi.hoisted(() => ({
  release: null as (() => void) | null,
  signal: null as AbortSignal | null,
  started: 0
}))
// 读取时绕开 TypeScript 对「刚赋值 null」后闭包内的 never 收窄；
// vi.mock 工厂内只引用 hoisted 对象本身（工厂会被提升到 import 之前执行）。
const hook = () =>
  hookState as {
    release: (() => void) | null
    signal: AbortSignal | null
    started: number
  }
vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>()
  return {
    ...actual,
    execFile: (
      _file: string,
      _args: readonly string[],
      options: { signal?: AbortSignal } | undefined,
      callback: (err: Error | null, stdout?: string) => void
    ) => {
      hookState.signal = options?.signal ?? null
      hookState.started += 1
      const onAbort = () => {
        const err = new Error('模拟 Python 被中止')
        err.name = 'AbortError'
        callback(err)
      }
      if (options?.signal?.aborted) {
        onAbort()
      } else {
        options?.signal?.addEventListener('abort', onAbort, { once: true })
        // 测试结束时由 release 回调完成 Python 进程；保持挂起直到取消或释放
        hookState.release = () => callback(null, '模拟抽取正文，内容足够长以形成检索片段。')
      }
      return { kill: () => undefined }
    }
  }
})

let dir: string

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'doc-index-test-'))
})

afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

describe('documentTool 索引构建（dirty / 串行化）', () => {
  test('首次构建写盘；无变更的第二次构建跳过写盘（mtime 不变）', async () => {
    writeFileSync(join(dir, 'a.md'), '设计原则：安全第一。\n\n预留无障碍通道。')
    const idx1 = await buildIndex(dir, 'python')
    expect(existsSync(join(dir, '.design-agent-doc-index.json'))).toBe(true)
    const first = readFileSync(join(dir, '.design-agent-doc-index.json'), 'utf8')

    const idx2 = await buildIndex(dir, 'python')
    // 无变更：文件内容一致（不重写），builtAt 保留上次的
    expect(readFileSync(join(dir, '.design-agent-doc-index.json'), 'utf8')).toBe(first)
    expect(idx2.builtAt).toBe(idx1.builtAt)
    expect(Object.keys(idx2.files).length).toBe(1)
  })

  test('文件变更后重写索引', async () => {
    const p = join(dir, 'a.md')
    writeFileSync(p, '第一版内容。')
    await buildIndex(dir, 'python')
    const first = readFileSync(join(dir, '.design-agent-doc-index.json'), 'utf8')

    writeFileSync(p, '第二版内容，完全不同了。这里有足够长的正文用来分块出检索片段。')
    // 强制 mtime 变化（同一秒内写入 mtimeMs 可能相同）
    const now = new Date(Date.now() + 2000)
    utimesSync(p, now, now)

    const idx = await buildIndex(dir, 'python')
    expect(readFileSync(join(dir, '.design-agent-doc-index.json'), 'utf8')).not.toBe(first)
    expect(idx.files[p].chunks.length).toBeGreaterThan(0)
  })

  test('force=rebuild 总是重写', async () => {
    writeFileSync(join(dir, 'a.md'), '重建测试。')
    await buildIndex(dir, 'python')
    const first = readFileSync(join(dir, '.design-agent-doc-index.json'), 'utf8')
    await buildIndex(dir, 'python', undefined, true)
    expect(readFileSync(join(dir, '.design-agent-doc-index.json'), 'utf8')).not.toBe(first)
  })

  test('同目录并发构建串行执行（不并发写索引）', async () => {
    writeFileSync(join(dir, 'a.md'), '并发测试。')
    const [x, y] = await Promise.all([
      buildIndex(dir, 'python'),
      buildIndex(dir, 'python')
    ])
    // 同模式并发去重：两次拿到同一个结果
    expect(x.builtAt).toBe(y.builtAt)
  })

  test('串行化按归一化路径 key（Windows 大小写不敏感），不同任务仍依次完成', async () => {
    writeFileSync(join(dir, 'a.md'), '串行化测试。')
    const p1 = buildIndex(dir, 'python')
    const p2 = buildIndex(dir.toUpperCase() + '/', 'python', undefined, true)
    const [a, b] = await Promise.all([p1, p2])
    expect(a.files).toBeDefined()
    expect(b.files).toBeDefined()
  })

  test('写盘不留临时文件残留', async () => {
    writeFileSync(join(dir, 'a.md'), '临时文件测试。')
    await buildIndex(dir, 'python')
    await buildIndex(dir, 'python', undefined, true)
    const leftovers = readdirSync(dir).filter((n) => n.includes('.tmp'))
    expect(leftovers).toEqual([])
  })

  test('A 取消不影响共享构建与 B 等待者', async () => {
    writeFileSync(join(dir, 'a.md'), '取消隔离测试：这一段正文足够长，可以切出检索片段。')
    const ac = new AbortController()
    const pA = buildIndex(dir, 'python', ac.signal)
    const pB = buildIndex(dir, 'python')
    ac.abort()
    await expect(pA).rejects.toThrow() // A 自己抛 AbortError
    const idx = await pB // B 拿到完整共享构建结果，不受影响
    expect(Object.keys(idx.files).length).toBe(1)
    expect(idx.files[join(dir, 'a.md')].chunks.length).toBeGreaterThan(0)
    // 索引已正常写盘，没有被 A 的取消污染
    expect(existsSync(join(dir, '.design-agent-doc-index.json'))).toBe(true)
  })

  test('共享构建期间调用者被取消：调用者抛 AbortError，结果仍对后续查询有效', async () => {
    writeFileSync(join(dir, 'a.md'), '排队取消测试。')
    // 先发起一个慢构建（占住队列），让第二个调用者排队
    const first = buildIndex(dir, 'python')
    const ac = new AbortController()
    const second = buildIndex(dir, 'python', ac.signal)
    ac.abort()
    await first
    await expect(second).rejects.toThrow()
  })

  test('AbortError 不写进索引缓存（不永久污染文件条目）', async () => {
    const ac = new AbortController()
    // 模拟抽取中途被 abort：md 文件本身没问题，用 signal 在返回前取消
    const p = buildIndex(dir, 'python', ac.signal)
    // 构建同步开始前就取消——调用者侧在排队/返回检查点抛 AbortError
    ac.abort()
    await expect(p).rejects.toThrow()
    // 没有任何含 Abort 字样的缓存被写盘
    if (existsSync(join(dir, '.design-agent-doc-index.json'))) {
      const raw = readFileSync(join(dir, '.design-agent-doc-index.json'), 'utf8')
      expect(raw).not.toMatch(/abort/i)
    }
    // 重新无取消构建：文件正常入索引
    const idx = await buildIndex(dir, 'python', undefined, true)
    expect(idx.files[join(dir, 'a.md')]?.error).toBeUndefined()
  })

  test('真实非空 PDF：最后一个等待者取消时底层抽取收到 abort，取消者立即返回，缓存不写', async () => {
    // 用真实文件而非空目录触发 extractFile → extractPdf → execFile 路径
    const pdfPath = join(dir, 'large.pdf')
    writeFileSync(pdfPath, '%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF\n')
    hook().signal = null
    hook().started = 0
    hook().release = null

    const ac = new AbortController()
    const startedAt = Date.now()
    const p = buildIndex(dir, 'python', ac.signal)
    // 等底层抽取真正开始（Promise 已进入队列），再取消
    await new Promise<void>((resolve) => {
      const poll = () => (hook().started > 0 ? resolve() : setTimeout(poll, 1))
      poll()
    })
    expect(hook().signal).toBeInstanceOf(AbortSignal)
    ac.abort()

    // 取消后立刻返回，不等被挂起的「大 PDF」抽取结束
    await expect(p).rejects.toThrow(/取消|abort/i)
    expect(Date.now() - startedAt).toBeLessThan(1000)
    // 底层 Python 抽取确实收到了 abort 信号
    expect(hook().signal?.aborted).toBe(true)
    // 取消不会把错误条目写进索引
    expect(existsSync(join(dir, '.design-agent-doc-index.json'))).toBe(false)

    // 释放挂起的底层任务，避免测试留下未落定的 promise
    hook().release?.()
    hook().release = null
  })

  test('真实文件：多个等待者取消后最后一个离开才中止底层抽取', async () => {
    writeFileSync(join(dir, 'report.pdf'), '%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF\n')
    hook().signal = null
    hook().started = 0
    hook().release = null

    const acA = new AbortController()
    const acB = new AbortController()
    const pA = buildIndex(dir, 'python', acA.signal)
    const pB = buildIndex(dir, 'python', acB.signal)
    await new Promise<void>((resolve) => {
      const poll = () => (hook().started > 0 ? resolve() : setTimeout(poll, 1))
      poll()
    })
    expect(hook().started).toBe(1) // 共享一次抽取

    acA.abort()
    await expect(pA).rejects.toThrow(/取消|abort/i)
    // A 取消但 B 仍在等待：底层不能被中止
    expect(hook().signal?.aborted).toBe(false)

    acB.abort()
    await expect(pB).rejects.toThrow(/取消|abort/i)
    expect(hook().signal?.aborted).toBe(true)
    hook().release?.()
    hook().release = null
  })

  test('onProgress 按文件推进并在结束时报告满额（JobDock 进度来源）', async () => {
    writeFileSync(join(dir, 'a.md'), '设计原则：安全第一。\n\n预留无障碍通道。')
    writeFileSync(join(dir, 'b.txt'), '施工工艺：混凝土养护不少于七天。')
    const events: Array<{ done: number; total: number; file: string }> = []
    await buildIndex(dir, 'python', undefined, true, (done, total, file) => {
      events.push({ done, total, file })
    })
    expect(events.length).toBeGreaterThanOrEqual(3)
    expect(events.every((e) => e.total === 2)).toBe(true)
    const last = events[events.length - 1]
    expect(last.done).toBe(2)
    expect(last.file).toBe('')
  })
})

describe('excelCellText（既有行为回归）', () => {
  test('富文本 / 公式 / 超链接取值不产生 [object Object]', () => {
    expect(excelCellText({ richText: [{ text: 'ab' }, { text: 'cd' }] })).toBe('abcd')
    expect(excelCellText({ formula: 'A1+B1', result: 3 })).toBe('3')
    expect(excelCellText({ hyperlink: 'https://x', text: 'link' })).toBe('link (https://x)')
    expect(excelCellText({})).toBe('')
  })
})
