import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { RegulationClauseService } from '../src/main/regulationClauseService'

/**
 * 条文上下文只走整理语料包（JSON / HTML corpus-data）：
 * 命中返回同标准前后条文；空库 / 未命中返回未找到错误，不再有索引器回退。
 */
describe('RegulationClauseService 语料包上下文', () => {
  const dirs: string[] = []

  const setup = (): string => {
    const folder = mkdtempSync(join(tmpdir(), 'reg-clause-'))
    dirs.push(folder)
    return folder
  }

  const writeJsonCorpus = (folder: string): void => {
    writeFileSync(
      join(folder, 'GB50763-2012.json'),
      JSON.stringify({
        schema: 'design-agent/regulations@1',
        citations: [
          { cite: 'GB50763-2012-3.9.2', standardNo: 'GB50763-2012', standardName: '无障碍设计规范', clauseId: '3.9.2', pageNo: 2, text: '前一条', validityStatus: '现行', isMandatory: false },
          { cite: 'GB50763-2012-3.9.3', standardNo: 'GB50763-2012', standardName: '无障碍设计规范', clauseId: '3.9.3', pageNo: 2, text: '当前条文', validityStatus: '现行', isMandatory: true },
          { cite: 'GB50763-2012-3.9.4', standardNo: 'GB50763-2012', standardName: '无障碍设计规范', clauseId: '3.9.4', pageNo: 3, text: '后一条', validityStatus: '现行', isMandatory: false }
        ]
      }),
      'utf8'
    )
  }

  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
  })

  it('JSON 语料命中返回前后条文', async () => {
    const folder = setup()
    writeJsonCorpus(folder)
    const svc = new RegulationClauseService(() => folder)
    const res = await svc.context('GB50763-2012-3.9.3')
    expect(res.ok).toBe(true)
    expect(res.current?.text).toBe('当前条文')
    expect(res.before.map((c) => c.cite)).toEqual(['GB50763-2012-3.9.2'])
    expect(res.after.map((c) => c.cite)).toEqual(['GB50763-2012-3.9.4'])
  })

  it('HTML 语料包（corpus-data）同样可读条文上下文', async () => {
    const folder = setup()
    writeFileSync(
      join(folder, 'GB55038-2025.html'),
      '<html><body><script type="application/json" id="corpus-data">' +
        JSON.stringify({
          schema: 'design-agent/regulations@1',
          citations: [
            { cite: 'GB55038-2025-4.1.1', standardNo: 'GB55038-2025', standardName: '住宅项目规范', clauseId: '4.1.1', text: '卧室使用面积', validityStatus: '现行', isMandatory: true },
            { cite: 'GB55038-2025-4.1.2', standardNo: 'GB55038-2025', standardName: '住宅项目规范', clauseId: '4.1.2', text: '层高要求', validityStatus: '现行', isMandatory: true }
          ]
        }) +
        '</script></body></html>',
      'utf8'
    )
    const svc = new RegulationClauseService(() => folder)
    const res = await svc.context('GB55038-2025-4.1.1')
    expect(res.ok).toBe(true)
    expect(res.current?.text).toBe('卧室使用面积')
    expect(res.after.map((c) => c.cite)).toEqual(['GB55038-2025-4.1.2'])
  })

  it('未命中时保留未找到错误', async () => {
    const folder = setup()
    writeJsonCorpus(folder)
    const svc = new RegulationClauseService(() => folder)
    const res = await svc.context('不存在-1.1.1')
    expect(res.ok).toBe(false)
    expect(res.error).toBeTruthy()
  })

  it('空语料目录返回未找到错误（不抛异常）', async () => {
    const folder = setup()
    const svc = new RegulationClauseService(() => folder)
    const res = await svc.context('GB50763-2012-3.9.3')
    expect(res.ok).toBe(false)
    expect(res.error).toBeTruthy()
  })
})
