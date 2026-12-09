import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { searchRegulationChunks } from '../src/runtime/tools/regulationTool'

/** 运行时语料缓存：同一目录重复查询复用解析结果，文件变化后重新加载 */

const dirs: string[] = []
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

const makeDir = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'reg-cache-'))
  dirs.push(d)
  return d
}

const clause = (id: string, text: string) => ({
  cite: `GB50000-2025-${id}`,
  standardName: '测试规范',
  standardNo: 'GB50000-2025',
  clauseId: id,
  text,
  validityStatus: '现行',
  isMandatory: true
})

const writeBook = (dir: string, clauses: Array<Record<string, unknown>>): void => {
  writeFileSync(join(dir, 'book.json'), JSON.stringify({ citations: clauses }))
}

describe('searchRegulationChunks 语料缓存', () => {
  it('重复查询同一目录复用缓存，结果一致', async () => {
    const dir = makeDir()
    writeBook(dir, [clause('3.9.3', '无障碍厕所应留出直径不小于1.50m的轮椅回转空间。')])
    const first = await searchRegulationChunks({ folder: dir, pythonExe: '', query: '轮椅回转' })
    const second = await searchRegulationChunks({ folder: dir, pythonExe: '', query: '轮椅回转' })
    expect(first.chunks.map((c) => c.cite)).toEqual(['GB50000-2025-3.9.3'])
    expect(second.chunks.map((c) => c.cite)).toEqual(first.chunks.map((c) => c.cite))
  })

  it('语料文件变化后缓存失效，能检索到新增条文', async () => {
    const dir = makeDir()
    writeBook(dir, [clause('3.9.3', '无障碍厕所应留出轮椅回转空间。')])
    await searchRegulationChunks({ folder: dir, pythonExe: '', query: '轮椅回转' })
    writeBook(dir, [
      clause('3.9.3', '无障碍厕所应留出轮椅回转空间。'),
      clause('6.1.2', '屋面防水等级不应低于一级，并应做蓄水试验。')
    ])
    const after = await searchRegulationChunks({ folder: dir, pythonExe: '', query: '屋面防水 蓄水试验' })
    expect(after.chunks[0]?.cite).toBe('GB50000-2025-6.1.2')
  })

  it('切换目录不会串用上一个目录的缓存', async () => {
    const a = makeDir()
    const b = makeDir()
    writeBook(a, [clause('1.1.1', '甲目录：防火分区面积不应大于2500㎡。')])
    writeBook(b, [clause('2.2.2', '乙目录：疏散楼梯净宽不应小于1.10m。')])
    const fromA = await searchRegulationChunks({ folder: a, pythonExe: '', query: '疏散楼梯' })
    const fromB = await searchRegulationChunks({ folder: b, pythonExe: '', query: '疏散楼梯' })
    expect(fromA.chunks).toHaveLength(0)
    expect(fromB.chunks[0]?.cite).toBe('GB50000-2025-2.2.2')
  })
})
