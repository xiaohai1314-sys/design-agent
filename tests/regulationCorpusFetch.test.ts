import { describe, expect, it as test, vi, afterEach } from 'vitest'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, existsSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readLimitedBuffer, assertSafeResultUrl } from '../src/runtime/tools/resultDownloadGuard'
import { RegulationCorpusService } from '../src/main/regulationCorpusService'

// renameSync 包装：failOnBackupRename 为 N 时，第 N 次「备份 rename」（src 含 .bak-）抛错，
// 用于模拟第 2 个文件在备份 rename 时被锁死的失败场景
const fsHook = vi.hoisted(() => ({ failOnBackupRename: -1 }))
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>()
  return {
    ...actual,
    renameSync: (src: string, dest: string) => {
      // 备份 rename 是 renameSync(旧文件, xxx.bak-uuid)，目标是 .bak 路径
      if (fsHook.failOnBackupRename > 0 && dest.includes('.bak-')) {
        fsHook.failOnBackupRename -= 1
        if (fsHook.failOnBackupRename === 0) throw new Error('模拟备份 rename 失败（文件被锁）')
      }
      return actual.renameSync(src, dest)
    }
  }
})

function limitedRes(chunks: Uint8Array[], headers: Record<string, string> = {}): Response {
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const c of chunks) controller.enqueue(c)
      controller.close()
    }
  })
  return new Response(stream, { headers })
}

describe('readLimitedBuffer 流式限量读取', () => {
  test('正常读取合并全部 chunk', async () => {
    const buf = await readLimitedBuffer(limitedRes([new Uint8Array([1, 2]), new Uint8Array([3])]), 100)
    expect(buf).toEqual(Buffer.from([1, 2, 3]))
  })

  test('超限立即抛错（不等流读完）', async () => {
    await expect(
      readLimitedBuffer(limitedRes([new Uint8Array(50), new Uint8Array(60)]), 64)
    ).rejects.toThrow(/超过大小上限/)
  })

  test('content-length 已声明超限直接拒绝', async () => {
    await expect(
      readLimitedBuffer(limitedRes([new Uint8Array([1])], { 'content-length': '999' }), 64)
    ).rejects.toThrow(/声明/)
  })

  test('没有 body 时退化为 arrayBuffer', async () => {
    await expect(readLimitedBuffer(new Response('hi'), 64)).resolves.toEqual(Buffer.from('hi'))
  })
})

describe('语料拉取 SSRF（受控重定向）', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  function makeService(timeoutMs = 15000): RegulationCorpusService {
    return new RegulationCorpusService({
      userDataDir: 'X:/unused',
      managedDir: 'X:/managed',
      bundledDir: 'X:/bundled',
      defaultDir: 'X:/default',
      resolveFolder: () => 'X:/managed',
      resolveManifestUrl: () => null,
      getStats: async () => ({ folderPath: '', fileCount: 0, chunkCount: 0, sampleFiles: [] }),
      timeoutMs
    })
  }

  const manifestBody = JSON.stringify({
    corpusVersion: '2026.1.1',
    files: { 'a.md': { sha256: '0'.repeat(64) } }
  })

  test('https → http 内网重定向被拒绝', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(null, { status: 302, headers: { location: 'http://169.254.169.254/latest/meta-data' } }))
    )
    await expect(makeService().check('https://cdn.example.com/manifest.json')).resolves.toMatchObject({
      ok: false,
      error: expect.stringMatching(/内网|https/)
    })
    // 只请求了一次原始地址，内网跳转在本地校验就拦下，不会再 fetch
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  test('https → https 公网重定向正常跟随', async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (String(url).startsWith('https://cdn.example.com/')) {
        return new Response(null, { status: 302, headers: { location: 'https://mirror.example.com/manifest.json' } })
      }
      return new Response(manifestBody, { status: 200, headers: { 'content-type': 'application/json' } })
    })
    vi.stubGlobal('fetch', fetchMock)
    const r = await makeService().check('https://cdn.example.com/manifest.json')
    expect(r.ok).toBe(true)
    expect(r.remoteVersion).toBe('2026.1.1')
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  test('重定向次数超过 3 次被拒绝', async () => {
    const fetchMock = vi.fn(async () =>
      new Response(null, { status: 302, headers: { location: 'https://cdn.example.com/next' } })
    )
    vi.stubGlobal('fetch', fetchMock)
    const r = await makeService().check('https://cdn.example.com/manifest.json')
    expect(r.ok).toBe(false)
    expect(r.error).toMatch(/重定向/)
  })

  test('初始清单地址不允许内网 https（assertHttpsUrl 收紧）', () => {
    expect(() => assertSafeResultUrl('https://127.0.0.1/manifest.json')).toThrow()
    expect(() => assertSafeResultUrl('https://169.254.169.254/manifest.json')).toThrow()
  })

  test('清单超过 1MB 被流式限量拒绝', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('x'.repeat(2 * 1024 * 1024), { status: 200 }))
    )
    const r = await makeService().check('https://cdn.example.com/manifest.json')
    expect(r.ok).toBe(false)
    expect(r.error).toMatch(/上限/)
  })
})

describe('语料目录替换事务性回滚', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    fsHook.failOnBackupRename = -1
  })

  function sha(buf: Buffer | string): string {
    return createHash('sha256').update(buf).digest('hex')
  }

  function makeService(managedDir: string, userDataDir: string): RegulationCorpusService {
    return new RegulationCorpusService({
      userDataDir,
      managedDir,
      bundledDir: 'X:/bundled',
      defaultDir: 'X:/default',
      resolveFolder: () => managedDir,
      resolveManifestUrl: () => null,
      getStats: async () => ({ folderPath: '', fileCount: 0, chunkCount: 0, sampleFiles: [] })
    })
  }

  test('备份 rename 失败时同样整体回滚，旧文件不被破坏', async () => {
    const root = mkdtempSync(join(tmpdir(), 'corpus-rollback-'))
    const managed = join(root, 'managed')
    const userData = join(root, 'user')
    mkdirSync(managed, { recursive: true })
    mkdirSync(userData, { recursive: true })
    try {
      // 旧语料两个文件
      writeFileSync(join(managed, 'a.md'), '旧a')
      writeFileSync(join(managed, 'b.md'), '旧b')

      const newA = '新a内容'
      const newB = '新b内容'
      const manifestBody = JSON.stringify({
        corpusVersion: '2027.1.1',
        files: {
          'a.md': { sha256: sha(newA) },
          'b.md': { sha256: sha(newB) }
        }
      })
      vi.stubGlobal(
        'fetch',
        vi.fn(async (url: string) => {
          if (String(url).endsWith('manifest.json')) {
            return new Response(manifestBody, { status: 200 })
          }
          return new Response(String(url).endsWith('a.md') ? newA : newB, { status: 200 })
        })
      )

      // 第 2 次「备份 rename」失败（a.md 备份成功后，b.md 备份时被锁）
      fsHook.failOnBackupRename = 2

      const r = await makeService(managed, userData).update('https://cdn.example.com/manifest.json')
      expect(r.ok).toBe(false)

      // 回滚完整：两个旧文件还原（内容不变），没有留下 .bak 残留，没有落位新文件
      expect(readFileSync(join(managed, 'a.md'), 'utf8')).toBe('旧a')
      expect(readFileSync(join(managed, 'b.md'), 'utf8')).toBe('旧b')
      const leftovers = readdirSync(managed).filter((n) => n.includes('.bak-') || n.endsWith('.md.tmp'))
      expect(leftovers).toEqual([])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  test('成功路径清理备份、写入托管 meta', async () => {
    const root = mkdtempSync(join(tmpdir(), 'corpus-ok-'))
    const managed = join(root, 'managed')
    const userData = join(root, 'user')
    mkdirSync(managed, { recursive: true })
    mkdirSync(userData, { recursive: true })
    try {
      writeFileSync(join(managed, 'a.md'), '旧a')
      const newA = '全新内容，足够区分新旧'
      const manifestBody = JSON.stringify({
        corpusVersion: '2027.2.2',
        files: { 'a.md': { sha256: sha(newA) } }
      })
      vi.stubGlobal(
        'fetch',
        vi.fn(async (url: string) => {
          if (String(url).endsWith('manifest.json')) {
            return new Response(manifestBody, { status: 200 })
          }
          return new Response(newA, { status: 200 })
        })
      )
      const r = await makeService(managed, userData).update('https://cdn.example.com/manifest.json')
      expect(r.ok).toBe(true)
      expect(readFileSync(join(managed, 'a.md'), 'utf8')).toBe(newA)
      expect(existsSync(join(managed, '.corpus-meta.json'))).toBe(true)
      expect(readdirSync(managed).filter((n) => n.includes('.bak-'))).toEqual([])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
