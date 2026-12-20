import { readFileSync } from 'node:fs'
import { execFile } from 'node:child_process'
import { buildChildEnv, redactSecrets } from '@shared/childEnv'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

/** PPTX 复用预览解析器：按页汇总文本元素与备注，图表/SmartArt 仍不在解析范围 */
export async function extractPptx(pptxPath: string): Promise<string> {
  const { parsePptxDeck } = await import('@shared/pptParser')
  const deck = await parsePptxDeck(readFileSync(pptxPath), false)
  const pages: string[] = []
  for (const slide of deck.slides) {
    const lines: string[] = []
    for (const el of slide.elements) {
      const text = el.text?.trim()
      if (text) lines.push(text)
    }
    if (slide.noteText?.trim()) lines.push(`备注：${slide.noteText.trim()}`)
    if (lines.length > 0) pages.push(`第 ${slide.index} 页\n${lines.join('\n')}`)
  }
  return pages.join('\n\n')
}

/** 旧版 .xls（BIFF）用随包 Python 的 xlrd 抽取；ExcelJS 只支持 .xlsx */
export async function extractXls(
  xlsPath: string,
  pythonExe: string,
  signal?: AbortSignal
): Promise<string> {
  const pyCode = `
import sys
for _s in (sys.stdout, sys.stderr):
    try:
        _s.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass
import xlrd
book = xlrd.open_workbook(sys.argv[1], on_demand=True)
out = []
for sh in book.sheets():
    out.append("## " + sh.name)
    for r in range(sh.nrows):
        vals = []
        for c in range(sh.ncols):
            v = sh.cell_value(r, c)
            if isinstance(v, float) and v == int(v):
                v = int(v)
            s = str(v).strip()
            if s:
                vals.append(s)
        if vals:
            out.append("\\t".join(vals))
print("\\n".join(out))
`
  const { stdout } = await execFileAsync(pythonExe, ['-c', pyCode, xlsPath], {
    timeout: 60000,
    encoding: 'utf8',
    windowsHide: true,
    maxBuffer: 32 * 1024 * 1024,
    env: buildChildEnv(process.env, {
      PYTHONUTF8: '1',
      PYTHONIOENCODING: 'utf-8'
    }),
    signal
  })
  return stdout
}

/** 旧版二进制 .doc 没有可离线解析的库：明确告诉用户转存，而不是静默跳过 */
export function unsupportedDocError(): Error {
  return new Error('旧版 .doc 无法离线解析，请在 Word/WPS 中另存为 .docx 后重试')
}
