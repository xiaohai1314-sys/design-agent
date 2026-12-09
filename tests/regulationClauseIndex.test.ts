import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

const { execFileMock, responder } = vi.hoisted(() => ({
  execFileMock: vi.fn(),
  responder: { current: (): { stdout: string; stderr: string } => ({ stdout: '', stderr: '' }) }
}))
vi.mock('node:child_process', async () => {
  const { promisify } = await import('node:util')
  const fn = execFileMock as unknown as Record<symbol, unknown> & typeof execFileMock
  fn[promisify.custom] = async () => responder.current()
  return { execFile: fn }
})

import { RegulationClauseService } from '../src/main/regulationClauseService'

describe('RegulationClauseService 索引语料回退', () => {
  const dirs: string[] = []

  const setup = (): { folder: string; exe: string } => {
    const folder = mkdtempSync(join(tmpdir(), 'reg-clause-'))
    dirs.push(folder)
    // 只有索引库、没有 JSON 语料：走 reg-indexer neighbors
    writeFileSync(join(folder, '.design-agent-reg-index.db'), '')
    const exe = join(folder, 'reg-indexer.exe')
    writeFileSync(exe, '')
    return { folder, exe }
  }

  afterEach(() => {
    execFileMock.mockReset()
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
  })

  it('JSON 未命中时查 SQLite，返回前后条文', async () => {
    const { folder, exe } = setup()
    responder.current = () => ({
      stdout: JSON.stringify({
        found: true,
        cite: 'GB50763-2012-3.9.3',
        standardNo: 'GB50763-2012',
        standardName: '无障碍设计规范',
        chunks: [
          { cite: 'GB50763-2012-3.9.2', standardName: '无障碍设计规范', standardNo: 'GB50763-2012', clauseId: '3.9.2', pageNo: 2, text: '前一条', validityStatus: '现行', isMandatory: false },
          { cite: 'GB50763-2012-3.9.3', standardName: '无障碍设计规范', standardNo: 'GB50763-2012', clauseId: '3.9.3', pageNo: 2, text: '当前条文', validityStatus: '现行', isMandatory: true },
          { cite: 'GB50763-2012-3.9.4', standardName: '无障碍设计规范', standardNo: 'GB50763-2012', clauseId: '3.9.4', pageNo: 3, text: '后一条', validityStatus: '现行', isMandatory: false }
        ]
      }),
      stderr: ''
    })
    const svc = new RegulationClauseService(() => folder, { exePath: exe })
    const res = await svc.context('GB50763-2012-3.9.3')
    expect(res.ok).toBe(true)
    expect(res.current?.text).toBe('当前条文')
    expect(res.before.map((c) => c.cite)).toEqual(['GB50763-2012-3.9.2'])
    expect(res.after.map((c) => c.cite)).toEqual(['GB50763-2012-3.9.4'])
  })

  it('索引未命中时保留原来的未找到错误', async () => {
    const { folder, exe } = setup()
    responder.current = () => ({ stdout: JSON.stringify({ found: false, chunks: [] }), stderr: '' })
    const svc = new RegulationClauseService(() => folder, { exePath: exe })
    const res = await svc.context('不存在-1.1.1')
    expect(res.ok).toBe(false)
    expect(res.error).toBeTruthy()
  })
})
