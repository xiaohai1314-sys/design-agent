import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { promisify } from 'node:util'
import {
  REG_SEMANTIC_MANIFEST_FILE,
  REG_SEMANTIC_SNIPPET_CHARS,
  REG_SEMANTIC_VECTORS_FILE,
  REG_SEMANTIC_VERSION,
  regSemanticKey,
  semanticIndexDirName,
  type RegSemanticBuildProgress,
  type RegSemanticEntry,
  type RegSemanticManifest
} from '@shared/regSemantic'
import { TEXT_EMBED_DIM, TEXT_EMBED_MODEL_ID } from '@shared/textEmbedModel'
import { textEmbedMany } from './textEmbedCompute'
import { loadRegSemanticIndex, readRegSemanticStatus, invalidateRegSemanticCache } from '../runtime/tools/regSemanticStore'

const execFileAsync = promisify(execFile)
const EMBED_BATCH = 16
const DB_FILE = '.design-agent-reg-index.db'

export interface RegSemanticPaths {
  dir: string
  manifestPath: string
  vectorsPath: string
}

export function regSemanticPaths(userData: string, folder: string): RegSemanticPaths {
  const dir = join(userData, 'reg-semantic', semanticIndexDirName(folder))
  return {
    dir,
    manifestPath: join(dir, REG_SEMANTIC_MANIFEST_FILE),
    vectorsPath: join(dir, REG_SEMANTIC_VECTORS_FILE)
  }
}

export interface RegSemanticBuildState {
  running: boolean
  phase: RegSemanticBuildProgress['phase'] | 'idle'
  done: number
  total: number
  error?: string
}

let buildState: RegSemanticBuildState = { running: false, phase: 'idle', done: 0, total: 0 }

export function getRegSemanticBuildState(): RegSemanticBuildState {
  return { ...buildState }
}

interface ExportedPage {
  sourceFile: string
  docTitle: string
  standardCode: string
  statusLabel: string
  pageNo: number
  clauseId: string
  cite: string
  stdName: string
  stdNo: string
  validity: string
  explanation: string
  isMandatory: boolean
  text: string
}

const EXPORT_SCRIPT = `
import sqlite3, sys, json
from pathlib import Path
db, out = sys.argv[1], sys.argv[2]
con = sqlite3.connect(Path(db).as_uri() + '?mode=ro', uri=True)
rows = con.execute("""
SELECT d.file_path, d.doc_title, d.standard_code, d.status_label,
       p.page_no, p.clause_id, p.cite, p.row_std_name, p.row_std_no, p.row_validity,
       p.explanation, p.is_mandatory, p.page_text
FROM reg_pages p JOIN reg_documents d ON d.id = p.doc_id
ORDER BY d.file_path, p.page_no
""")
n = 0
with open(out, 'w', encoding='utf-8') as f:
    for r in rows:
        obj = {
            'sourceFile': r[0] or '', 'docTitle': r[1] or '', 'standardCode': r[2] or '',
            'statusLabel': r[3] or '', 'pageNo': int(r[4] or 1), 'clauseId': r[5] or '',
            'cite': r[6] or '', 'stdName': r[7] or '', 'stdNo': r[8] or '',
            'validity': r[9] or '', 'explanation': r[10] or '',
            'isMandatory': bool(r[11]), 'text': r[12] or ''
        }
        f.write(json.dumps(obj, ensure_ascii=False) + '\\n')
        n += 1
print(n)
`

async function exportPages(
  pythonExe: string,
  dbPath: string,
  outPath: string
): Promise<ExportedPage[]> {
  await execFileAsync(pythonExe, ['-I', '-c', EXPORT_SCRIPT, dbPath, outPath], {
    timeout: 180_000,
    encoding: 'utf8',
    windowsHide: true,
    maxBuffer: 2 * 1024 * 1024
  })
  const lines = readFileSync(outPath, 'utf8').split('\n')
  const pages: ExportedPage[] = []
  for (const line of lines) {
    const trimmed = line.trim()
    if (!trimmed) continue
    try {
      pages.push(JSON.parse(trimmed) as ExportedPage)
    } catch {
      // 单行损坏不阻断整批
    }
  }
  return pages
}

export interface BuildRegSemanticOptions {
  userData: string
  folder: string
  pythonExe: string
  modelDir: string
  onProgress?: (progress: RegSemanticBuildProgress) => void
}

export interface BuildRegSemanticResult {
  ok: boolean
  count: number
  embedded: number
  reused: number
  error?: string
}

/**
 * 构建/增量更新语义侧车：
 * Python 只读导出 reg_pages（不碰 C# 索引）→ 按正文哈希复用旧向量 → 只嵌入新增/变更页。
 */
export async function buildRegSemanticIndex(
  options: BuildRegSemanticOptions
): Promise<BuildRegSemanticResult> {
  if (buildState.running) return { ok: false, count: 0, embedded: 0, reused: 0, error: '语义索引正在构建中' }
  buildState = { running: true, phase: 'export', done: 0, total: 0 }
  const report = (phase: RegSemanticBuildProgress['phase'], done: number, total: number): void => {
    buildState = { running: true, phase, done, total }
    options.onProgress?.({ phase, done, total })
  }
  const paths = regSemanticPaths(options.userData, options.folder)
  try {
    const dbPath = join(options.folder, DB_FILE)
    if (!existsSync(dbPath)) {
      throw new Error('规范索引库不存在：请先在规范库页面刷新统计（会建立索引）后再建语义索引')
    }
    mkdirSync(paths.dir, { recursive: true })
    const pagesFile = join(paths.dir, 'pages.jsonl')
    report('export', 0, 0)
    const pages = await exportPages(options.pythonExe, dbPath, pagesFile)
    rmSync(pagesFile, { force: true })
    const unique = new Map<string, ExportedPage>()
    for (const page of pages) {
      const key = regSemanticKey(page)
      if (!unique.has(key)) unique.set(key, page)
    }
    const list = [...unique.entries()].filter(([, page]) => page.text.trim().length > 0)
    if (list.length === 0) throw new Error('索引库里没有可嵌入的正文（请确认规范文档已成功解析）')

    const previous = loadRegSemanticIndex(paths.dir)
    const oldByKey = new Map(previous?.manifest.entries.map((entry) => [entry.key, entry]) ?? [])
    const vectors = new Float32Array(list.length * TEXT_EMBED_DIM)
    const entries: RegSemanticEntry[] = []
    const pending: Array<{ index: number; text: string; page: ExportedPage; key: string; hash: string }> = []
    let reused = 0

    list.forEach(([key, page], index) => {
      const hash = createHash('sha1').update(page.text).digest('hex')
      const old = oldByKey.get(key)
      if (old && old.hash === hash && previous) {
        vectors.set(previous.vectors.subarray(old.offset, old.offset + TEXT_EMBED_DIM), index * TEXT_EMBED_DIM)
        reused += 1
      } else {
        pending.push({ index, text: page.text, page, key, hash })
      }
      entries.push({
        key,
        sourceFile: page.sourceFile,
        pageNo: page.pageNo,
        clauseId: page.clauseId,
        cite: page.cite,
        standardName: page.stdName || page.docTitle,
        standardNo: page.stdNo || page.standardCode,
        validityStatus: page.validity || page.statusLabel,
        isMandatory: page.isMandatory,
        hash,
        offset: index * TEXT_EMBED_DIM,
        text: page.text.slice(0, REG_SEMANTIC_SNIPPET_CHARS)
      })
    })

    report('embed', 0, pending.length)
    for (let start = 0; start < pending.length; start += EMBED_BATCH) {
      const batch = pending.slice(start, start + EMBED_BATCH)
      const embedded = await textEmbedMany(
        options.modelDir,
        batch.map((item) => item.text)
      )
      batch.forEach((item, i) => {
        const vec = embedded[i]
        if (vec && vec.length === TEXT_EMBED_DIM) {
          vectors.set(vec, item.index * TEXT_EMBED_DIM)
        }
      })
      report('embed', Math.min(pending.length, start + batch.length), pending.length)
    }

    report('write', 0, 1)
    writeFileSync(paths.vectorsPath, Buffer.from(vectors.buffer, vectors.byteOffset, vectors.byteLength))
    const manifest: RegSemanticManifest = {
      version: REG_SEMANTIC_VERSION,
      model: TEXT_EMBED_MODEL_ID,
      dim: TEXT_EMBED_DIM,
      count: entries.length,
      builtAt: new Date().toISOString(),
      entries
    }
    const tmpManifest = `${paths.manifestPath}.tmp`
    writeFileSync(tmpManifest, JSON.stringify(manifest), 'utf8')
    renameSync(tmpManifest, paths.manifestPath)
    invalidateRegSemanticCache()
    report('write', 1, 1)
    buildState = { running: false, phase: 'idle', done: 0, total: 0 }
    return { ok: true, count: entries.length, embedded: pending.length, reused }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    buildState = { running: false, phase: 'idle', done: 0, total: 0, error: message }
    return { ok: false, count: 0, embedded: 0, reused: 0, error: message }
  }
}

export function getRegSemanticStatus(userData: string, folder: string) {
  if (!folder) return { ready: false, count: 0 }
  return readRegSemanticStatus(regSemanticPaths(userData, folder).dir)
}
