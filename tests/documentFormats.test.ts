import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

// .xls 抽取走随包 Python（xlrd）；测试用假 execFile 返回表头与一行数据
vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>()
  const { promisify } = await import('node:util')
  const xlsText = '## Sheet1\nA\tB\n这是一行足够长的测试数据用于文档索引\n'
  const execFile = Object.assign(
    (
      _file: string,
      _args: readonly string[],
      _options: unknown,
      callback: (err: Error | null, stdout?: string, stderr?: string) => void
    ) => callback(null, xlsText, ''),
    { [promisify.custom]: async () => ({ stdout: xlsText, stderr: '' }) }
  )
  return { ...actual, execFile }
})

import { buildIndex } from '../src/runtime/tools/documentTool'

describe('documentTool 格式支持（pptx / xls / doc）', () => {
  const dirs: string[] = []

  const setup = (): string => {
    const dir = mkdtempSync(join(tmpdir(), 'doc-formats-'))
    dirs.push(dir)
    return dir
  }

  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
  })

  it('pptx 复用预览解析器抽出每页文本与备注', async () => {
    const dir = setup()
    copyFileSync(join(process.cwd(), 'scripts', 'fixtures', 'ppt', 'sample.pptx'), join(dir, 'sample.pptx'))
    const index = await buildIndex(dir, 'python', undefined, true)
    const entry = Object.entries(index.files).find(([file]) => file.endsWith('sample.pptx'))?.[1]
    expect(entry).toBeTruthy()
    const text = (entry?.chunks ?? []).map((chunk) => chunk.text).join('\n')
    expect(text).toContain('第 1 页')
    // 设置页清单读的是侧车摘要，不是几十 MB 的全量索引
    const metaPath = join(dir, '.design-agent-doc-index.meta.json')
    expect(existsSync(metaPath)).toBe(true)
    const meta = JSON.parse(readFileSync(metaPath, 'utf8')) as {
      files: Record<string, { chunks: number }>
    }
    expect(Object.keys(meta.files).some((file) => file.endsWith('sample.pptx'))).toBe(true)
  })

  it('xls 通过随包 Python 的 xlrd 抽取', async () => {
    const dir = setup()
    writeFileSync(join(dir, 'legacy.xls'), 'fake-biff')
    const index = await buildIndex(dir, 'python', undefined, true)
    const entry = Object.entries(index.files).find(([file]) => file.endsWith('legacy.xls'))?.[1]
    expect(entry?.error).toBeUndefined()
    expect((entry?.chunks ?? []).map((chunk) => chunk.text).join('\n')).toContain('A')
  })

  it('旧版 .doc 给出明确转存提示，而不是静默跳过', async () => {
    const dir = setup()
    writeFileSync(join(dir, 'legacy.doc'), 'fake-doc')
    const index = await buildIndex(dir, 'python', undefined, true)
    const entry = Object.entries(index.files).find(([file]) => file.endsWith('legacy.doc'))?.[1]
    expect(entry?.error).toContain('另存为 .docx')
  })
})
