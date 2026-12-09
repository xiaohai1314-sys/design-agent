import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { embedMock } = vi.hoisted(() => ({ embedMock: vi.fn() }))
vi.mock('../src/main/textEmbedCompute', () => ({ textEmbedMany: embedMock }))

import { buildRegSemanticIndex, regSemanticPaths } from '../src/main/regSemanticIndex'
import {
  loadRegSemanticIndex,
  readRegSemanticStatus,
  searchRegSemantic
} from '../src/runtime/tools/regSemanticStore'

/**
 * 语义侧车直接从整理语料包（JSON citations）构建，不再经索引器 SQLite 导出。
 * 夹具与旧 SQLite 夹具同内容：无障碍 3.1.2（第 12 页、强条）与楼梯 5.2.1。
 */
function corpusJson(clause312Text: string): string {
  return JSON.stringify({
    schema: 'design-agent/regulations@1',
    citations: [
      {
        cite: 'GB 50763-2012 3.1.2',
        standardNo: 'GB 50763-2012',
        standardName: '无障碍设计规范',
        clauseId: '3.1.2',
        pageNo: 12,
        text: clause312Text,
        validityStatus: '现行',
        isMandatory: true
      },
      {
        cite: 'GB 50763-2012 5.2.1',
        standardNo: 'GB 50763-2012',
        standardName: '无障碍设计规范',
        clauseId: '5.2.1',
        pageNo: 20,
        text: '住宅楼梯踏步宽度不应小于0.26m。',
        validityStatus: '现行',
        isMandatory: false
      }
    ]
  })
}

describe('regSemanticIndex（语义侧车构建）', () => {
  let root = ''
  let folder = ''

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'reg-sem-'))
    folder = join(root, 'regs')
    mkdirSync(folder, { recursive: true })
    writeFileSync(
      join(folder, 'GB50763-2012.json'),
      corpusJson('无障碍卫生间应设置轮椅回转空间，回转直径不应小于1.50m。'),
      'utf8'
    )
    embedMock.mockReset()
    // 嵌入文本含标准名/编号前缀，判别词用条文正文独有词，避免前缀撞车
    embedMock.mockImplementation(async (_dir: string, texts: string[]) =>
      texts.map((text) => {
        const vec = new Float32Array(512)
        if (text.includes('轮椅回转')) vec[0] = 1
        else if (text.includes('设置扶手')) vec[1] = 1
        else vec[2] = 1
        return vec
      })
    )
  })

  afterEach(() => {
    rmSync(root, { recursive: true, force: true })
  })

  it('语料条文 → 嵌入 → 写侧车，并按向量检索', async () => {
    const res = await buildRegSemanticIndex({
      userData: root,
      folder,
      modelDir: 'unused'
    })
    expect(res).toMatchObject({ ok: true, count: 2, embedded: 2, reused: 0 })

    const paths = regSemanticPaths(root, folder)
    expect(statSync(paths.vectorsPath).size).toBe(2 * 512 * 4)
    expect(readRegSemanticStatus(paths.dir).count).toBe(2)

    const loaded = loadRegSemanticIndex(paths.dir)!
    const clause = loaded.manifest.entries.find((entry) => entry.clauseId === '3.1.2')!
    expect(clause).toMatchObject({
      standardName: '无障碍设计规范',
      standardNo: 'GB 50763-2012',
      validityStatus: '现行',
      isMandatory: true,
      pageNo: 12
    })

    const query = new Float32Array(512)
    query[0] = 1
    const hits = searchRegSemantic(paths.dir, query, 5)
    expect(hits[0].entry.clauseId).toBe('3.1.2')
    expect(hits[0].score).toBeCloseTo(1, 5)
  })

  it('增量更新：只重新嵌入正文变化的条文', async () => {
    const first = await buildRegSemanticIndex({ userData: root, folder, modelDir: 'unused' })
    expect(first.ok).toBe(true)

    writeFileSync(
      join(folder, 'GB50763-2012.json'),
      corpusJson('住宅楼梯踏步宽度不应小于0.26m，且应设置扶手。'),
      'utf8'
    )
    const second = await buildRegSemanticIndex({ userData: root, folder, modelDir: 'unused' })
    expect(second).toMatchObject({ ok: true, count: 2, embedded: 1, reused: 1 })
    expect(embedMock).toHaveBeenLastCalledWith('unused', ['住宅楼梯踏步宽度不应小于0.26m，且应设置扶手。'])

    const query = new Float32Array(512)
    query[1] = 1
    const hits = searchRegSemantic(regSemanticPaths(root, folder).dir, query, 5)
    expect(hits[0].entry.clauseId).toBe('3.1.2')
  })

  it('语料为空时给出可定位的错误', async () => {
    rmSync(join(folder, 'GB50763-2012.json'))
    const res = await buildRegSemanticIndex({ userData: root, folder, modelDir: 'unused' })
    expect(res.ok).toBe(false)
    expect(res.error).toContain('没有可嵌入')
  })
})
