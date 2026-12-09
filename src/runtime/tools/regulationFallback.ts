import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { extname, join } from 'node:path'
import type { RegulationChunk } from '@shared/protocol'
import { inferClauseMandatory } from '@shared/regulationMandatory'
import { extractDocx } from './documentTool'
import { htmlToPlainText } from '@shared/htmlText'

const execFileAsync = promisify(execFile)

/** 本地规范库支持的文件类型（索引器已支持 pdf/md/txt/json/docx/html） */
export function collectRegulationFiles(root: string, acc: string[] = []): string[] {
  if (!root || !existsSync(root)) return acc
  try {
    for (const entry of readdirSync(root, { withFileTypes: true })) {
      if (entry.name.startsWith('.')) continue
      const full = join(root, entry.name)
      if (entry.isDirectory()) {
        collectRegulationFiles(full, acc)
      } else if (entry.isFile()) {
        const ext = extname(entry.name).toLowerCase()
        if (['.json', '.md', '.txt', '.pdf', '.docx', '.html', '.htm'].includes(ext)) acc.push(full)
      }
    }
  } catch {
    // ignore
  }
  return acc
}

async function tryExtractPdfText(
  pdfPath: string,
  pythonExe: string,
  signal?: AbortSignal
): Promise<string | null> {
  const pyCode = `
import sys
p = sys.argv[1]
txt = ""
try:
    import fitz
    doc = fitz.open(p)
    txt = "\\n".join(page.get_text() for page in doc[:120])
except Exception:
    try:
        from pypdf import PdfReader
        r = PdfReader(p)
        txt = "\\n".join((pg.extract_text() or "") for pg in r.pages[:120])
    except Exception:
        txt = ""
print(txt)
`
  try {
    const { stdout: out } = await execFileAsync(pythonExe, ['-c', pyCode, pdfPath], {
      timeout: 15000,
      encoding: 'utf8',
      windowsHide: true,
      maxBuffer: 8 * 1024 * 1024,
      signal
    })
    return out.trim() || null
  } catch {
    return null
  }
}

/** 读单个语料文件（json/md/txt/html/docx/pdf）并切分成检索段落 */
export async function loadChunksFromFile(
  filePath: string,
  pythonExe: string,
  signal?: AbortSignal
): Promise<RegulationChunk[]> {
  const ext = extname(filePath).toLowerCase()
  const baseName = filePath.split(/[\\/]/).pop() ?? '规范文档'

  if (ext === '.json') {
    try {
      const parsed = JSON.parse(readFileSync(filePath, 'utf8')) as {
        citations?: Array<Record<string, unknown>>
        chunks?: Array<Record<string, unknown>>
      }
      const list = Array.isArray(parsed)
        ? (parsed as Array<Record<string, unknown>>)
        : parsed.citations ?? parsed.chunks ?? []
      return list
        .filter((item) => item && typeof item.text === 'string')
        .map((item) => ({
          cite: String(item.cite ?? `${baseName}#${item.clauseId ?? ''}`),
          standardName: String(item.standardName ?? item.guifanName ?? baseName),
          standardNo: String(item.standardNo ?? ''),
          clauseId: String(item.clauseId ?? ''),
          text: String(item.text ?? ''),
          explanation: typeof item.explanation === 'string' ? item.explanation : undefined,
          validityStatus: String(item.validityStatus ?? '现行'),
          isMandatory: Boolean(item.isMandatory),
          sourceFile: filePath
        }))
    } catch {
      return []
    }
  }

  let rawText = ''
  if (ext === '.md' || ext === '.txt') {
    try {
      rawText = readFileSync(filePath, 'utf8')
    } catch {
      return []
    }
  } else if (ext === '.html' || ext === '.htm') {
    try {
      rawText = htmlToPlainText(readFileSync(filePath, 'utf8'))
    } catch {
      return []
    }
  } else if (ext === '.docx') {
    try {
      rawText = await extractDocx(filePath)
    } catch {
      return []
    }
  } else if (ext === '.pdf') {
    rawText = (await tryExtractPdfText(filePath, pythonExe, signal)) ?? ''
  }

  if (!rawText) return []

  // 按空行或条文号切分成 300~800 字检索段落
  const paragraphs = rawText
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter((p) => p.length > 20)

  const stdMatch = /([A-Z]{1,4}\s*\/?[A-Z]?\s*\d{4,6}(?:[-—]\d{4})?)/.exec(baseName)
  const standardNo = stdMatch ? stdMatch[1] : baseName.replace(/\.[^.]+$/, '')

  return paragraphs.map((p, idx) => {
    const clauseMatch = /^第?\s*(\d+\.\d+(?:\.\d+)?)\s*[条款]?/.exec(p)
    const clauseId = clauseMatch ? clauseMatch[1] : `P${idx + 1}`
    return {
      cite: `${standardNo}-${clauseId}`,
      standardName: baseName.replace(/\.[^.]+$/, ''),
      standardNo,
      clauseId,
      text: p.slice(0, 1500),
      validityStatus: '本地规范库',
      isMandatory: inferClauseMandatory(p),
      sourceFile: filePath
    }
  })
}
