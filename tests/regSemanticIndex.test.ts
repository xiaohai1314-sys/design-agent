import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync } from 'node:fs'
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

const python = join(process.cwd(), 'resources', 'runtime', 'python', 'python.exe')

const CREATE_DB = `
import sqlite3, sys
con = sqlite3.connect(sys.argv[1])
con.executescript("""
CREATE TABLE reg_documents (
  id INTEGER PRIMARY KEY AUTOINCREMENT, file_path TEXT NOT NULL UNIQUE,
  doc_title TEXT NOT NULL, standard_code TEXT NOT NULL, status TEXT NOT NULL,
  status_label TEXT NOT NULL, is_full_text_mandatory INTEGER NOT NULL DEFAULT 0,
  superseded_by TEXT, warning_text TEXT, file_size INTEGER NOT NULL DEFAULT 0,
  file_mtime INTEGER NOT NULL DEFAULT 0, file_hash TEXT NOT NULL DEFAULT '',
  source_format TEXT NOT NULL DEFAULT 'pdf', page_count INTEGER NOT NULL DEFAULT 0,
  text_page_count INTEGER NOT NULL DEFAULT 0, index_status TEXT NOT NULL DEFAULT 'indexed',
  schema_version INTEGER NOT NULL DEFAULT 2, indexed_at INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE reg_pages (
  id INTEGER PRIMARY KEY AUTOINCREMENT, doc_id INTEGER NOT NULL,
  page_no INTEGER NOT NULL, clause_id TEXT NOT NULL DEFAULT '', cite TEXT NOT NULL DEFAULT '',
  row_std_name TEXT NOT NULL DEFAULT '', row_std_no TEXT NOT NULL DEFAULT '',
  row_validity TEXT NOT NULL DEFAULT '', explanation TEXT NOT NULL DEFAULT '',
  is_mandatory INTEGER NOT NULL DEFAULT 0, page_text TEXT NOT NULL
);
""")
con.execute(
  "INSERT INTO reg_documents(file_path, doc_title, standard_code, status, status_label) VALUES (?,?,?,?,?)",
  ("C:/regs/wza.pdf", "无障碍设计规范", "GB 50763-2012", "current", "现行")
)
con.execute(
  "INSERT INTO reg_pages(doc_id,page_no,clause_id,cite,page_text,is_mandatory) VALUES (1,12,'3.1.2','GB 50763-2012 3.1.2','无障碍卫生间应设置轮椅回转空间，回转直径不应小于1.50m。',1)"
)
con.execute(
  "INSERT INTO reg_pages(doc_id,page_no,clause_id,cite,page_text) VALUES (1,20,'5.2.1','GB 50763-2012 5.2.1','住宅楼梯踏步宽度不应小于0.26m。')"
)
con.commit()
`

const UPDATE_PAGE = `
import sqlite3, sys
con = sqlite3.connect(sys.argv[1])
con.execute("UPDATE reg_pages SET page_text=? WHERE clause_id='3.1.2'", (sys.argv[2],))
con.commit()
`

describe.skipIf(!existsSync(python))('regSemanticIndex（语义侧车构建）', () => {
  let root = ''
  let folder = ''

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'reg-sem-'))
    folder = join(root, 'regs')
    mkdirSync(folder, { recursive: true })
    execFileSync(python, ['-I', '-c', CREATE_DB, join(folder, '.design-agent-reg-index.db')], {
      windowsHide: true
    })
    embedMock.mockReset()
    embedMock.mockImplementation(async (_dir: string, texts: string[]) =>
      texts.map((text) => {
        const vec = new Float32Array(512)
        if (text.includes('无障碍')) vec[0] = 1
        else if (text.includes('楼梯')) vec[1] = 1
        else vec[2] = 1
        return vec
      })
    )
  })

  afterEach(() => {
    rmSync(root, { recursive: true, force: true })
  })

  it('导出 reg_pages → 嵌入 → 写侧车，并按向量检索', async () => {
    const res = await buildRegSemanticIndex({
      userData: root,
      folder,
      pythonExe: python,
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

  it('增量更新：只重新嵌入正文变化的页面', async () => {
    const first = await buildRegSemanticIndex({ userData: root, folder, pythonExe: python, modelDir: 'unused' })
    expect(first.ok).toBe(true)

    execFileSync(
      python,
      ['-I', '-c', UPDATE_PAGE, join(folder, '.design-agent-reg-index.db'), '住宅楼梯踏步宽度不应小于0.26m，且应设置扶手。'],
      { windowsHide: true }
    )
    const second = await buildRegSemanticIndex({ userData: root, folder, pythonExe: python, modelDir: 'unused' })
    expect(second).toMatchObject({ ok: true, count: 2, embedded: 1, reused: 1 })
    expect(embedMock).toHaveBeenLastCalledWith('unused', ['住宅楼梯踏步宽度不应小于0.26m，且应设置扶手。'])

    const query = new Float32Array(512)
    query[1] = 1
    const hits = searchRegSemantic(regSemanticPaths(root, folder).dir, query, 5)
    expect(hits[0].entry.clauseId).toBe('3.1.2')
  })

  it('索引库缺失时给出可定位的错误', async () => {
    rmSync(join(folder, '.design-agent-reg-index.db'))
    const res = await buildRegSemanticIndex({ userData: root, folder, pythonExe: python, modelDir: 'unused' })
    expect(res.ok).toBe(false)
    expect(res.error).toContain('索引库不存在')
  })
})
