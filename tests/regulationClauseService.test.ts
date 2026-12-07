import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { RegulationClauseService } from '../src/main/regulationClauseService'

let sandbox = ''

beforeAll(() => {
  sandbox = mkdtempSync(join(tmpdir(), 'reg-clause-test-'))
  writeFileSync(
    join(sandbox, '规范库.json'),
    JSON.stringify({
      schema: 'design-agent/regulations@1',
      citations: [
        { cite: 'GB50096-2011-5.8.6', standardNo: 'GB 50096-2011', standardName: '住宅设计规范', clauseId: '5.8.6', text: '六', validityStatus: '现行' },
        { cite: 'GB50096-2011-5.8.7', standardNo: 'GB 50096-2011', standardName: '住宅设计规范', clauseId: '5.8.7', text: '七', validityStatus: '现行', isMandatory: true },
        { cite: 'GB50096-2011-5.8.8', standardNo: 'GB 50096-2011', standardName: '住宅设计规范', clauseId: '5.8.8', text: '八', validityStatus: '现行' },
        { cite: 'GB50096-2011-5.8.10', standardNo: 'GB 50096-2011', standardName: '住宅设计规范', clauseId: '5.8.10', text: '十', validityStatus: '现行' }
      ]
    }),
    'utf8'
  )
})

afterAll(() => {
  rmSync(sandbox, { recursive: true, force: true })
})

describe('RegulationClauseService', () => {
  it('按 cite 定位当前条文，并返回同标准前后条文', async () => {
    const svc = new RegulationClauseService(() => sandbox)
    const ctx = await svc.context('GB 50096-2011 第5.8.7条')
    expect(ctx.ok).toBe(true)
    expect(ctx.current?.clauseId).toBe('5.8.7')
    expect(ctx.current?.isMandatory).toBe(true)
    expect(ctx.before.map((c) => c.clauseId)).toEqual(['5.8.6'])
    expect(ctx.after.map((c) => c.clauseId)).toEqual(['5.8.8', '5.8.10'])
  })

  it('未知 cite 返回明确的未命中', async () => {
    const svc = new RegulationClauseService(() => sandbox)
    const miss = await svc.context('GB50096-2011-9.9.9')
    expect(miss.ok).toBe(false)
    expect(miss.error).toBeTruthy()
  })
})
