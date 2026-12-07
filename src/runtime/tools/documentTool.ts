import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { randomUUID } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { extname, join, relative, sep } from 'node:path'
import { DynamicStructuredTool } from '../modelAdapter'
import { z } from 'zod'
import { scoreText, tokenizeQuery } from './textSearch'
import { TOOL_NAMES } from './toolNames'

const execFileAsync = promisify(execFile)

const TEXT_EXT = new Set(['.md', '.txt', '.csv', '.json', '.html', '.htm'])
const SUPPORTED_EXT = new Set([...TEXT_EXT, '.pdf', '.docx', '.xlsx'])

const INDEX_FILE = '.design-agent-doc-index.json'
const INDEX_VERSION = 1
const MAX_FILES = 2000
const MAX_CHUNKS_PER_FILE = 400
const MAX_TOTAL_CHUNKS = 40000
const MIN_CHUNK = 20
const TARGET_CHUNK = 800
const MAX_CHUNK = 1500
const DEFAULT_LIMIT = 6

interface DocChunk {
  i: number
  text: string
  page?: number
}

interface DocFileEntry {
  mtimeMs: number
  size: number
  chunks: DocChunk[]
  /** 抽取失败原因；有值时 chunks 为空，避免每次查询都重试同一个坏文件 */
  error?: string
}

interface DocIndex {
  version: number
  builtAt: string
  files: Record<string, DocFileEntry>
  /** 超出容量上限被截断时写明原因，检索结果里要如实告诉用户 */
  truncated?: string
}

export interface DocumentHit {
  file: string
  path: string
  chunkIndex: number
  page?: number
  score: number
  text: string
}

function stripHtml(raw: string): string {
  return raw
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
}

function chunkText(raw: string): string[] {
  const blocks = raw
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]+/g, ' ')
    .split(/\n{2,}/)
    .map((b) => b.trim())
    .filter(Boolean)

  const chunks: string[] = []
  let buf = ''
  for (const block of blocks) {
    if (block.length > MAX_CHUNK) {
      if (buf) {
        chunks.push(buf)
        buf = ''
      }
      for (let i = 0; i < block.length; i += MAX_CHUNK) chunks.push(block.slice(i, i + MAX_CHUNK))
      continue
    }
    if (buf && buf.length + block.length + 1 > TARGET_CHUNK) {
      chunks.push(buf)
      buf = block
    } else {
      buf = buf ? `${buf}\n${block}` : block
    }
  }
  if (buf) chunks.push(buf)
  return chunks.filter((c) => c.trim().length >= MIN_CHUNK)
}

async function extractPdf(pdfPath: string, pythonExe: string, signal?: AbortSignal): Promise<string[]> {
  // 逐页抽取并按 \f 分页，好让命中结果能标出页码
  const pyCode = `
import sys
for _s in (sys.stdout, sys.stderr):
    try:
        _s.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass
p = sys.argv[1]
pages = []
try:
    import fitz
    doc = fitz.open(p)
    for page in doc[:300]:
        pages.append(page.get_text())
except Exception:
    try:
        from pypdf import PdfReader
        r = PdfReader(p)
        for pg in r.pages[:300]:
            pages.append(pg.extract_text() or "")
    except Exception:
        pages = []
print("\\f".join(pages))
`
  const { stdout } = await execFileAsync(pythonExe, ['-c', pyCode, pdfPath], {
    timeout: 60000,
    encoding: 'utf8',
    windowsHide: true,
    maxBuffer: 32 * 1024 * 1024,
    env: {
      ...process.env,
      PYTHONUTF8: '1',
      PYTHONIOENCODING: 'utf-8'
    },
    signal
  })
  return stdout.split('\f')
}

async function extractDocx(docxPath: string): Promise<string> {
  // mammoth 无自带类型（package.json 无 types 字段），这里手动声明用到的唯一方法
  const mammoth = (await import('mammoth')) as { extractRawText: (opts: { path: string }) => Promise<{ value: string }> }
  const res = await mammoth.extractRawText({ path: docxPath })
  return res.value ?? ''
}

/** ExcelJS 单元格取值：公式/富文本/超链接是对象，String() 会变成 [object Object] */
export function excelCellText(v: unknown): string {
  if (v == null) return ''
  if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') return String(v)
  if (typeof v === 'object') {
    const o = v as Record<string, unknown>
    const richText = (text: unknown): string | null => {
      if (typeof text === 'string') return text
      if (Array.isArray((text as { richText?: unknown })?.richText)) {
        return ((text as { richText: Array<{ text?: string }> }).richText)
          .map((r) => r?.text ?? '')
          .join('')
      }
      return null
    }
    const direct = richText(o)
    if (direct !== null) return direct
    // 公式单元格优先取缓存计算结果 result（字符串/数字/布尔）；没算过时回显公式
    if (
      typeof o.result === 'string' ||
      typeof o.result === 'number' ||
      typeof o.result === 'boolean'
    ) {
      return String(o.result)
    }
    if (o.formula) return `=${String(o.formula)}`
    if (o.sharedFormula) return `=${String(o.sharedFormula)}`
    // 超链接单元格：text 可能是字符串或富文本对象，先于一般 text 判断
    if (typeof o.hyperlink === 'string') {
      const label = richText(o.text) ?? ''
      return label ? `${label} (${o.hyperlink})` : String(o.hyperlink)
    }
    if (o.error) return `#ERR(${String(o.error)})`
    if (typeof o.text === 'string') return o.text
    // 未知对象兜底：JSON 化后仍可读，绝不能把 [object Object] 写进索引
    try {
      const json = JSON.stringify(o)
      if (json && json !== '{}') return json
    } catch {
      // fallthrough
    }
    return ''
  }
  return String(v)
}

async function extractXlsx(xlsxPath: string): Promise<string> {
  const ExcelJS = (await import('exceljs')).default
  const wb = new ExcelJS.Workbook()
  await wb.xlsx.readFile(xlsxPath)
  const lines: string[] = []
  wb.eachSheet((sheet) => {
    lines.push(`## ${sheet.name}`)
    sheet.eachRow((row) => {
      const cells = (row.values as unknown[])
        .slice(1)
        .map((v) => excelCellText(v))
        .join('\t')
        .trim()
      if (cells) lines.push(cells)
    })
  })
  return lines.join('\n')
}

interface DocSection {
  text: string
  page?: number
}

async function extractFile(filePath: string, pythonExe: string, signal?: AbortSignal): Promise<DocSection[]> {
  const ext = extname(filePath).toLowerCase()
  if (TEXT_EXT.has(ext)) {
    const raw = readFileSync(filePath, 'utf8')
    return [{ text: ext === '.html' || ext === '.htm' ? stripHtml(raw) : raw }]
  }
  if (ext === '.pdf') {
    // 逐页抽，页码才有意义
    const pages = await extractPdf(filePath, pythonExe, signal)
    return pages.map((text, i) => ({ text, page: i + 1 }))
  }
  if (ext === '.docx') return [{ text: await extractDocx(filePath) }]
  if (ext === '.xlsx') return [{ text: await extractXlsx(filePath) }]
  throw new Error(`不支持的文档类型：${ext}`)
}

function collectDocuments(root: string, acc: string[] = []): string[] {
  if (!root || !existsSync(root)) return acc
  let entries
  try {
    entries = readdirSync(root, { withFileTypes: true })
  } catch {
    return acc
  }
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue
    if (acc.length >= MAX_FILES) break
    const full = join(root, entry.name)
    if (entry.isDirectory()) {
      collectDocuments(full, acc)
    } else if (entry.isFile() && SUPPORTED_EXT.has(extname(entry.name).toLowerCase())) {
      acc.push(full)
    }
  }
  return acc
}

function indexPath(folder: string): string {
  return join(folder, INDEX_FILE)
}

function readIndex(folder: string): DocIndex {
  try {
    const parsed = JSON.parse(readFileSync(indexPath(folder), 'utf8')) as DocIndex
    if (parsed && parsed.version === INDEX_VERSION && parsed.files && typeof parsed.files === 'object') {
      return parsed
    }
  } catch {
    // 索引缺失或损坏时重建
  }
  return { version: INDEX_VERSION, builtAt: '', files: {} }
}

const building = new Map<string, Promise<DocIndex>>()

/**
 * 按归一化目录路径串行化索引构建（Windows 大小写不敏感）：
 * rebuild 与 incremental 也要排队，避免对同一索引文件并发写。
 */
const folderQueues = new Map<string, Promise<unknown>>()

function queueKey(folder: string): string {
  const norm = folder.replace(/\\/g, '/').replace(/\/+$/, '')
  return process.platform === 'win32' ? norm.toLowerCase() : norm
}

function enqueueByFolder<T>(folder: string, task: () => Promise<T>): Promise<T> {
  const key = queueKey(folder)
  const prev = folderQueues.get(key) ?? Promise.resolve()
  const next = prev.catch(() => undefined).then(task)
  folderQueues.set(
    key,
    next.catch(() => undefined)
  )
  return next
}

/** 单测导出：索引构建核心（dirty 跳写 / 目录级串行化 / 独立临时文件名） */
export async function buildIndex(
  folder: string,
  pythonExe: string,
  signal?: AbortSignal,
  force = false
): Promise<DocIndex> {
  // rebuild=true 与常规增量是两条任务：不能让 rebuild 复用一次增量 Promise 后静默丢参数
  const cacheKey = `${queueKey(folder)}\u0000${force ? 'rebuild' : 'incremental'}`
  const running = building.get(cacheKey)
  if (running) {
    // 排队等待共享构建的调用者：等共享 Promise 落定后再检查自己的 signal——
    // 等待期间被取消只让本次调用抛 AbortError，不影响共享构建本身
    try {
      await running
    } catch {
      // 共享构建失败时同样抛 AbortError（若已取消）或原错误
    }
    signal?.throwIfAborted()
    return running
  }

  // 同目录同模式并发去重 + 目录级串行化。
  // 关键：共享的构建 Promise 绝不引用任何单个调用者的 signal——
  // A 取消时只让 A 自己抛 AbortError，等待同一个 Promise 的 B 不受影响；
  // 共享构建流程自身不随某个调用者中途取消（写盘 / 缓存也不受单个调用者 signal 影响）
  const task = enqueueByFolder(folder, async (): Promise<DocIndex> => {
    const previous = force ? { version: INDEX_VERSION, builtAt: '', files: {} } : readIndex(folder)
    const files = collectDocuments(folder)
    const next: DocIndex = { version: INDEX_VERSION, builtAt: new Date().toISOString(), files: {} }
    let totalChunks = 0
    let skippedFiles = 0

    for (const filePath of files) {
      // 不引用任何调用者的 signal：共享构建属于所有等待者，单个调用者取消不影响它
      if (totalChunks >= MAX_TOTAL_CHUNKS) {
        skippedFiles += 1
        continue
      }
      let stat
      try {
        stat = statSync(filePath)
      } catch {
        continue
      }
      const prev = previous.files[filePath]
      if (prev && prev.mtimeMs === stat.mtimeMs && prev.size === stat.size) {
        next.files[filePath] = prev
        totalChunks += prev.chunks.length
        continue
      }
      try {
        // 共享构建不引用任何调用者的 signal：单个调用者取消不应中断对其他等待者仍有效的构建
        const sections = await extractFile(filePath, pythonExe)
        const chunks: DocChunk[] = []
        for (const section of sections) {
          for (const text of chunkText(section.text)) {
            if (chunks.length >= MAX_CHUNKS_PER_FILE) break
            chunks.push({ i: chunks.length, text, ...(section.page ? { page: section.page } : {}) })
          }
        }
        totalChunks += chunks.length
        next.files[filePath] = {
          mtimeMs: stat.mtimeMs,
          size: stat.size,
          chunks,
          ...(chunks.length === 0 ? { error: '抽取不到正文（可能是扫描件或加密文档）' } : {})
        }
      } catch (err) {
        // 抽取被中途 abort（AbortError）：错误只属于当前调用者，绝不能写进索引缓存
        // （否则该文件条目被 AbortError 文本永久污染，后续查询永远拿不到正文），直接向上抛
        if (err instanceof Error && err.name === 'AbortError') throw err
        next.files[filePath] = {
          mtimeMs: stat.mtimeMs,
          size: stat.size,
          chunks: [],
          error: err instanceof Error ? err.message : String(err)
        }
      }
    }

    if (skippedFiles > 0) {
      next.truncated = `索引已达上限（${MAX_TOTAL_CHUNKS} 段），还有 ${skippedFiles} 个文件未收录`
    }

    // dirty 跟踪：缓存命中的文件保持原对象引用；只有真有变更（或强制重建）才重写几十 MB 索引
    let dirty = force
    if (!dirty) {
      const prevKeys = Object.keys(previous.files)
      const nextKeys = Object.keys(next.files)
      if (prevKeys.length !== nextKeys.length || previous.truncated !== next.truncated) {
        dirty = true
      } else {
        for (const [key, entry] of Object.entries(next.files)) {
          if (previous.files[key] !== entry) {
            dirty = true
            break
          }
        }
      }
    }

    if (!dirty) return { ...next, builtAt: previous.builtAt }

    try {
      // 原子写盘：写临时文件后 rename 替换，避免查询中途读到大 JSON 的半截内容。
      // 临时文件名加 randomUUID：即使并发绕过队列（跨进程），也不会互相覆盖同一个 tmp
      const tmpPath = `${indexPath(folder)}.${randomUUID()}.tmp`
      try {
        writeFileSync(tmpPath, `${JSON.stringify(next)}\n`, 'utf8')
        renameSync(tmpPath, indexPath(folder))
      } catch (writeErr) {
        // 写盘 / rename 失败：清掉孤儿 tmp，不留垃圾文件
        try {
          rmSync(tmpPath, { force: true })
        } catch {
          // ignore
        }
        throw writeErr
      }
    } catch {
      // 索引写不进去（只读目录）时不影响本次检索
    }
    return next
  })

  building.set(cacheKey, task)
  try {
    const result = await task
    // 排队 / 共享构建期间调用者自身被取消：只让本次调用抛 AbortError，
    // 共享构建结果对未取消的其他等待者依然有效
    signal?.throwIfAborted()
    return result
  } finally {
    building.delete(cacheKey)
  }
}

function fileLabel(folder: string, filePath: string): string {
  return relative(folder, filePath).split(sep).join('/')
}

export function createDocumentTools(params: {
  documentFolder?: string
  pythonExe: string
}): DynamicStructuredTool[] {
  const tool = new DynamicStructuredTool({
    name: TOOL_NAMES.SEARCH_DOCUMENTS,
    description:
      '本地文档知识库检索：检索用户放在「文档知识库目录」里的 PDF / Word / Excel / Markdown / TXT 全文，返回命中的原文片段、所在文件与相关度。' +
      '用户问「我之前那份资料里怎么写的」「这几百页 PDF 里有没有提到 X」，或需要引用用户自有文档而不是公开规范时用它。' +
      '检索是关键词（中文按 2/3-gram 切分）匹配，不是语义匹配——换个说法可能查不到，要换关键词再试。',
    schema: z.object({
      query: z.string().describe('检索词或问句；用文档里可能出现的原词，比整句提问更容易命中'),
      action: z
        .enum(['search', 'list'])
        .optional()
        .describe('search = 检索正文（默认）；list = 只列出库里的文件清单'),
      limit: z.number().int().min(1).max(20).optional().describe('返回条数，默认 6'),
      path_filter: z.string().optional().describe('只看路径包含这个片段的文件（如“结构”“2024”），可缩小范围'),
      rebuild: z.boolean().optional().describe('强制重新抽取全部文件（文档更新后仍查不到时用）')
    }),
    func: async ({ query, action, limit, path_filter, rebuild }, _runManager, config) => {
      const signal = (config as { signal?: AbortSignal } | undefined)?.signal
      const folder = params.documentFolder?.trim()
      if (!folder || !existsSync(folder)) {
        return '文档知识库目录尚未配置或为空。可在「设置 → 本地规范与文档库 → 文档知识库目录」指定存放 PDF / Word / Excel / Markdown 的文件夹。'
      }

      const index = await buildIndex(folder, params.pythonExe, signal, Boolean(rebuild))
      const entries = Object.entries(index.files)
      const indexedChunks = entries.reduce((sum, [, e]) => sum + e.chunks.length, 0)

      if (action === 'list') {
        const rows = entries
          .filter(([p]) => !path_filter || fileLabel(folder, p).toLowerCase().includes(path_filter.toLowerCase()))
          .map(([p, e]) => ({
            file: fileLabel(folder, p),
            chunks: e.chunks.length,
            ...(e.error ? { error: e.error } : {})
          }))
          .sort((a, b) => a.file.localeCompare(b.file))
        return JSON.stringify(
          {
            folder,
            indexedFiles: entries.filter(([, e]) => e.chunks.length > 0).length,
            failedFiles: entries.filter(([, e]) => e.error).length,
            ...(index.truncated ? { truncated: index.truncated } : {}),
            files: rows
          },
          null,
          2
        )
      }

      if (indexedChunks === 0) {
        return `文档知识库目录（${folder}）里没有可检索的正文：${
          entries.length === 0 ? '目录中未找到 .pdf / .docx / .xlsx / .md / .txt 文件。' : `找到 ${entries.length} 个文件但都抽取不出文字（可能是扫描件、加密文档或纯图片 PDF）。`
        }`
      }

      const tokens = tokenizeQuery(query)
      const filterLower = path_filter?.toLowerCase()
      const scored: DocumentHit[] = []
      for (const [filePath, entry] of entries) {
        if (entry.chunks.length === 0) continue
        const label = fileLabel(folder, filePath)
        if (filterLower && !label.toLowerCase().includes(filterLower)) continue
        // 文件名命中也算分，便于「找那份叫 XX 的报告」——但只叠加到首个 chunk，
        // 否则文件名分会把该文件的所有 chunk 都顶到前排，无关目录/封面霸榜
        const nameScore = scoreText(label, tokens, query)
        entry.chunks.forEach((chunk, idx) => {
          const s = scoreText(chunk.text, tokens, query) + (idx === 0 ? nameScore : 0)
          if (s > 0) {
            scored.push({
              file: label,
              path: filePath,
              chunkIndex: chunk.i,
              ...(chunk.page ? { page: chunk.page } : {}),
              score: s,
              text: chunk.text
            })
          }
        })
      }
      scored.sort((a, b) => b.score - a.score)
      const hits = scored.slice(0, limit ?? DEFAULT_LIMIT)

      return JSON.stringify(
        {
          folder,
          indexedFiles: entries.filter(([, e]) => e.chunks.length > 0).length,
          indexedChunks,
          vectorUsed: false,
          vectorNote: '关键词检索（中文按 2/3-gram 切分）；没有文本向量模型，换说法可能召回不到',
          ...(index.truncated ? { truncated: index.truncated } : {}),
          total: hits.length,
          hits
        },
        null,
        2
      )
    }
  })
  return [tool]
}
