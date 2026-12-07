import React, { useEffect, useMemo, useRef, useState } from 'react'
import * as pdfjsLib from 'pdfjs-dist'
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import ExcelJS from 'exceljs'
import mammoth from 'mammoth'
import JSZip from 'jszip'
import { LoaderCircle, ZoomIn, ZoomOut } from 'lucide-react'
import clsx from 'clsx'

/** URL 属性白名单校验：实体编码（如 java&#x09;script:）解码后属性值可能含控制字符，
 * 不能只 trim/startsWith——先剥掉全部空白与控制字符再比对协议 */
function isSafeUrlAttr(raw: string): boolean {
  const compact = raw.replace(/[\s\u0000- ]+/g, '').toLowerCase()
  if (compact === '' || compact.startsWith('#')) return true // 相对路径 / 锚点
  if (compact.startsWith('http:') || compact.startsWith('https:') || compact.startsWith('mailto:'))
    return true
  if (/^data:image\/(png|jpeg|jpg|gif|webp);base64,/.test(compact)) return true
  // 无协议前缀（冒号不出现在首个 / 前）视为相对路径
  const colon = compact.indexOf(':')
  if (colon < 0) return true
  const slash = compact.indexOf('/')
  return slash >= 0 && slash < colon
}

/** S4：Word 转出的 HTML 在插入页面前去掉脚本、事件属性和危险链接（mammoth 不保证输出安全） */
function sanitizeHtml(html: string): string {
  // 先剥掉控制字符（\t/\n/\r 除外，它们不影响标签解析且可能出现在合法文本里）：
  // 控制字符可以藏在标签名/属性名里骗过下面的选择器校验（如 <scr\u0000ipt>）
  const cleaned = html.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '')
  const doc = new DOMParser().parseFromString(cleaned, 'text/html')
  doc
    .querySelectorAll(
      'script,iframe,object,embed,style,link,meta,base,form,frame,frameset,svg,template,math,noscript'
    )
    .forEach((el) => el.remove())
  doc.querySelectorAll('*').forEach((el) => {
    for (const attr of Array.from(el.attributes)) {
      const name = attr.name.toLowerCase()
      // srcdoc 可携带完整 HTML（包括 script），一律删除
      if (name === 'srcdoc') {
        el.removeAttribute(attr.name)
        continue
      }
      if (name === 'srcset') {
        // srcset 按逗号拆项，任一项不合规整属性删除
        const entries = attr.value.split(',').map((entry) => entry.trim().split(/\s+/)[0] ?? '')
        if (entries.some((entry) => !isSafeUrlAttr(entry))) el.removeAttribute(attr.name)
        continue
      }
      const isUrlAttr = ['href', 'src', 'xlink:href', 'action', 'formaction'].includes(name)
      if (name.startsWith('on') || (isUrlAttr && !isSafeUrlAttr(attr.value)))
        el.removeAttribute(attr.name)
    }
  })
  return doc.body.innerHTML
}

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl

function decodeBase64ToUint8(b64: string): Uint8Array {
  const bin = atob(b64)
  const arr = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i)
  return arr
}

function useBinaryBytes(filePath: string): {
  bytes: Uint8Array | null
  loading: boolean
  error: string | null
} {
  const [state, setState] = useState<{
    bytes: Uint8Array | null
    loading: boolean
    error: string | null
  }>({ bytes: null, loading: true, error: null })

  useEffect(() => {
    let cancelled = false
    setState({ bytes: null, loading: true, error: null })
    window.designAgent.files
      .readBytes(filePath)
      .then((res) => {
        if (cancelled) return
        if (!res.ok || !res.base64) {
          setState({ bytes: null, loading: false, error: res.error || '文件读取失败' })
        } else {
          setState({ bytes: decodeBase64ToUint8(res.base64), loading: false, error: null })
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setState({
            bytes: null,
            loading: false,
            error: err instanceof Error ? err.message : String(err)
          })
        }
      })
    return () => {
      cancelled = true
    }
  }, [filePath])

  return state
}

/* ==================== 1. PDF 面板内渲染预览 ==================== */
export const PdfPreviewPanel: React.FC<{ filePath: string }> = ({ filePath }) => {
  const { bytes, loading, error } = useBinaryBytes(filePath)
  const [numPages, setNumPages] = useState(0)
  const [scale, setScale] = useState(1.15)
  const [pdfError, setPdfError] = useState<string | null>(null)
  const containerRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    if (!bytes || !containerRef.current) return
    let cancelled = false
    const host = containerRef.current
    host.innerHTML = ''
    setPdfError(null)

    const task = pdfjsLib.getDocument({
      data: bytes.slice(),
      cMapUrl: './pdfjs/cmaps/',
      cMapPacked: true,
      standardFontDataUrl: './pdfjs/standard_fonts/'
    })
    task.promise
      .then(async (pdf) => {
        if (cancelled) return
        setNumPages(pdf.numPages)
        const maxRender = Math.min(pdf.numPages, 40)
        for (let pageNo = 1; pageNo <= maxRender; pageNo++) {
          if (cancelled) return
          const page = await pdf.getPage(pageNo)
          const viewport = page.getViewport({ scale })
          const wrap = document.createElement('div')
          wrap.className = 'mb-3 bg-surface shadow-sm rounded-lg overflow-hidden border border-line mx-auto'
          wrap.style.width = `${Math.floor(viewport.width)}px`

          const canvas = document.createElement('canvas')
          const dpr = Math.min(window.devicePixelRatio || 1, 2)
          canvas.width = Math.floor(viewport.width * dpr)
          canvas.height = Math.floor(viewport.height * dpr)
          canvas.style.width = `${Math.floor(viewport.width)}px`
          canvas.style.height = `${Math.floor(viewport.height)}px`
          const ctx = canvas.getContext('2d')!
          ctx.setTransform(dpr, 0, 0, dpr, 0, 0)

          const footer = document.createElement('div')
          footer.className = 'px-2 py-1 text-xs text-subtle-ink bg-surface-muted border-t border-line text-center'
          footer.textContent = `第 ${pageNo} / ${pdf.numPages} 页`

          wrap.appendChild(canvas)
          wrap.appendChild(footer)
          host.appendChild(wrap)

          await page.render({ canvasContext: ctx, viewport, canvas }).promise
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) setPdfError(err instanceof Error ? err.message : String(err))
      })

    return () => {
      cancelled = true
      void task.destroy()
    }
  }, [bytes, scale])

  if (loading) {
    return (
      <div className="flex-1 flex items-center justify-center gap-2 text-xs text-subtle-ink py-12">
        <LoaderCircle className="w-4 h-4 animate-spin text-brand" />
        <span>正在加载 PDF 文档…</span>
      </div>
    )
  }

  if (error || pdfError) {
    return <div className="p-6 text-xs text-rose-600 text-center">{error || pdfError}</div>
  }

  return (
    <div className="flex-1 min-h-0 flex flex-col gap-2">
      <div className="flex items-center justify-between px-3 py-1.5 rounded-xl bg-surface-hover text-xs text-secondary-ink shrink-0">
        <span>共 {numPages} 页</span>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => setScale((s) => Math.max(0.5, Number((s - 0.15).toFixed(2))))}
            className="p-1 rounded hover:bg-line cursor-pointer"
            title="缩小"
          >
            <ZoomOut className="w-3.5 h-3.5" />
          </button>
          <span className="w-12 text-center font-mono text-xs">{Math.round(scale * 100)}%</span>
          <button
            type="button"
            onClick={() => setScale((s) => Math.min(2.5, Number((s + 0.15).toFixed(2))))}
            className="p-1 rounded hover:bg-line cursor-pointer"
            title="放大"
          >
            <ZoomIn className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      <div
        ref={containerRef}
        className="flex-1 min-h-0 overflow-auto rounded-xl border border-line bg-line/60 p-3"
      />
    </div>
  )
}

/* ==================== 2. Excel (.xlsx / .xls) 多 Sheet 合并单元格预览 ==================== */
interface SheetCellData {
  value: string
  rowSpan?: number
  colSpan?: number
  skip: boolean
}

function colIndexToLetter(idx: number): string {
  let result = ''
  let n = idx + 1
  while (n > 0) {
    const rem = (n - 1) % 26
    result = String.fromCharCode(65 + rem) + result
    n = Math.floor((n - 1) / 26)
  }
  return result
}

function colLetterToIndex(letters: string): number {
  let n = 0
  for (const ch of letters.toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64)
  return n - 1
}

function parseCellRef(ref: string): { r: number; c: number } {
  const m = /^([A-Z]+)(\d+)$/i.exec(ref.trim())
  if (!m) return { r: 0, c: 0 }
  return { r: Number(m[2]) - 1, c: colLetterToIndex(m[1]) }
}

/** exceljs 没有 xlsx 的 cell.w（格式化文本），按 value 的类型逐种还原显示文本 */
function cellDisplayText(cell: ExcelJS.Cell): string {
  const text = cell.text
  if (text !== undefined && text !== null && String(text).trim() !== '') return String(text)
  const v = cell.value as unknown
  if (v && typeof v === 'object') {
    const obj = v as Record<string, unknown>
    if ('formula' in obj || 'sharedFormula' in obj) {
      const result = obj.result
      if (result !== undefined && result !== null) return String(result)
      return `=${String(obj.formula ?? obj.sharedFormula ?? '')}`
    }
    if ('error' in obj) return String(obj.error ?? '')
    if (Array.isArray(obj.richText)) {
      return (obj.richText as Array<{ text?: string }>).map((t) => t.text ?? '').join('')
    }
    if ('text' in obj) return String(obj.text ?? '')
    if (v instanceof Date) return v.toISOString()
  }
  return v === null || v === undefined ? '' : String(v)
}

function parseWorksheet(ws: ExcelJS.Worksheet): SheetCellData[][] {
  const merges = (ws.model?.merges ?? []) as string[]
  const skipSet = new Set<string>()
  const spanMap = new Map<string, { rowSpan: number; colSpan: number }>()

  // 与渲染边界一致：合并区展开钳制在 300×60 内，否则一个跨几千行的合并区
  // 会把 skipSet 撑爆、冻死主线程
  const maxRow = Math.min(ws.rowCount || 0, 300)
  const maxCol = Math.min(ws.columnCount || 0, 60)
  for (const ref of merges) {
    const [a, b] = ref.split(':')
    if (!a || !b) continue
    const start = parseCellRef(a)
    const end = parseCellRef(b)
    // 合并区起点越界（钳制边界之外）不渲染，避免 rowSpan 指向不存在的行
    if (start.r >= maxRow || start.c >= maxCol) continue
    const clippedEnd = {
      r: Math.min(end.r, maxRow - 1),
      c: Math.min(end.c, maxCol - 1)
    }
    spanMap.set(`${start.r},${start.c}`, {
      rowSpan: clippedEnd.r - start.r + 1,
      colSpan: clippedEnd.c - start.c + 1
    })
    for (let r = start.r; r <= clippedEnd.r; r++) {
      for (let c = start.c; c <= clippedEnd.c; c++) {
        if (r !== start.r || c !== start.c) skipSet.add(`${r},${c}`)
      }
    }
  }

  const cells: SheetCellData[][] = []
  for (let r = 0; r < maxRow; r++) {
    const row: SheetCellData[] = []
    for (let c = 0; c < maxCol; c++) {
      const key = `${r},${c}`
      if (skipSet.has(key)) {
        row.push({ value: '', skip: true })
        continue
      }
      const span = spanMap.get(key)
      row.push({
        value: cellDisplayText(ws.getRow(r + 1).getCell(c + 1)),
        rowSpan: span?.rowSpan,
        colSpan: span?.colSpan,
        skip: false
      })
    }
    cells.push(row)
  }
  return cells
}

export const SheetPreviewPanel: React.FC<{ filePath: string }> = ({ filePath }) => {
  const { bytes, loading, error } = useBinaryBytes(filePath)
  const [activeSheetIdx, setActiveSheetIdx] = useState(0)
  const [sheets, setSheets] = useState<Array<{ name: string; cells: SheetCellData[][] }>>([])
  const [parsing, setParsing] = useState(false)

  // 切换文件时重置 sheet 选择与解析状态，避免把上一个文件的 tab/错误带过来，
  // 并终止旧解析的 loading 态（cancelled 分支也要 setParsing(false)，否则卡死在加载页）
  useEffect(() => {
    setActiveSheetIdx(0)
    setSheets([])
    setParsing(false)
  }, [filePath])

  // exceljs 的 load 是异步的，改为 effect + state（旧实现用 xlsx 同步解析）
  useEffect(() => {
    if (!bytes) {
      setSheets([])
      setParsing(false)
      return
    }
    // exceljs 只支持 OOXML (.xlsx/.xlsm)：旧版二进制 .xls 是 BIFF 格式，
    // 喂给 xlsx.load 会抛出难懂的库内错误，必须提前明确告知
    if (/\.xls$/i.test(filePath)) {
      setSheets([])
      setParsing(false)
      return
    }
    let cancelled = false
    setParsing(true)
    const workbook = new ExcelJS.Workbook()
    const buffer = bytes.buffer.slice(
      bytes.byteOffset,
      bytes.byteOffset + bytes.byteLength
    ) as ArrayBuffer
    workbook.xlsx
      .load(buffer)
      .then(() => {
        if (cancelled) return
        setSheets(workbook.worksheets.map((ws) => ({ name: ws.name, cells: parseWorksheet(ws) })))
      })
      .catch(() => {
        if (!cancelled) setSheets([])
      })
      .finally(() => {
        if (!cancelled) setParsing(false)
      })
    return () => {
      cancelled = true
    }
  }, [bytes])

  if (loading || parsing) {
    return (
      <div className="flex-1 flex items-center justify-center gap-2 text-xs text-subtle-ink py-12">
        <LoaderCircle className="w-4 h-4 animate-spin text-brand" />
        <span>正在解析 Excel 表格…</span>
      </div>
    )
  }

  if (/\.xls$/i.test(filePath)) {
    return (
      <div className="flex-1 flex items-center justify-center p-6">
        <div className="text-xs text-secondary-ink text-center max-w-sm space-y-1">
          <p className="text-rose-600 font-medium">旧版 .xls（BIFF 二进制格式）暂不支持在线预览</p>
          <p className="text-subtle-ink">请先用 Excel/WPS 另存为 .xlsx 后再打开，即可完整预览多工作表。</p>
        </div>
      </div>
    )
  }

  if (error || sheets.length === 0) {
    return <div className="p-6 text-xs text-rose-600 text-center">{error || '未能解析到工作表'}</div>
  }

  const cur = sheets[Math.min(activeSheetIdx, sheets.length - 1)]
  const colCount = cur.cells[0]?.length ?? 0

  return (
    <div className="flex-1 min-h-0 flex flex-col gap-2">
      <div className="flex items-center gap-1 overflow-x-auto pb-1 shrink-0">
        {sheets.map((s, idx) => (
          <button
            key={s.name}
            type="button"
            onClick={() => setActiveSheetIdx(idx)}
            className={clsx(
              'px-2.5 py-1 rounded-lg text-xs whitespace-nowrap cursor-pointer border',
              idx === activeSheetIdx
                ? 'bg-emerald-600 text-white border-emerald-600 font-medium'
                : 'bg-surface-muted text-secondary-ink border-line hover:bg-surface-hover'
            )}
          >
            {s.name}
          </button>
        ))}
      </div>

      <div className="flex-1 min-h-0 overflow-auto rounded-xl border border-line bg-surface">
        {cur.cells.length === 0 ? (
          <div className="py-12 text-center text-xs text-subtle-ink">当前工作表为空</div>
        ) : (
          <table className="border-collapse text-xs w-max min-w-full">
            <thead className="sticky top-0 z-10 bg-surface-hover text-subtle-ink">
              <tr>
                <th className="border border-line px-2 py-1 bg-surface-hover w-9 text-center">#</th>
                {Array.from({ length: colCount }, (_, cIdx) => (
                  <th
                    key={cIdx}
                    className="border border-line px-2.5 py-1 font-mono font-medium min-w-20 text-center"
                  >
                    {colIndexToLetter(cIdx)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {cur.cells.map((row, rIdx) => (
                <tr key={rIdx} className="hover:bg-brand-soft/45">
                  <td className="border border-line px-2 py-1 bg-surface-muted text-subtle-ink font-mono text-center">
                    {rIdx + 1}
                  </td>
                  {row.map((cell, cIdx) =>
                    cell.skip ? null : (
                      <td
                        key={cIdx}
                        rowSpan={cell.rowSpan}
                        colSpan={cell.colSpan}
                        className="border border-line px-2.5 py-1.5 text-secondary-ink whitespace-pre-wrap align-top"
                      >
                        {cell.value}
                      </td>
                    )
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  )
}

/* ==================== 3. Word (.docx) 富文本预览 ==================== */
export const DocxPreviewPanel: React.FC<{ filePath: string }> = ({ filePath }) => {
  const { bytes, loading, error } = useBinaryBytes(filePath)
  const [html, setHtml] = useState<string>('')
  const [parseError, setParseError] = useState<string | null>(null)

  // 切换文件时清掉上一个文件的解析结果与错误态
  useEffect(() => {
    setHtml('')
    setParseError(null)
  }, [filePath])

  useEffect(() => {
    if (!bytes) return
    let cancelled = false
    const copy = bytes.slice()
    mammoth
      .convertToHtml({ arrayBuffer: copy.buffer })
      .then((res) => {
        if (!cancelled) setHtml(sanitizeHtml(res.value))
      })
      .catch((err: unknown) => {
        if (!cancelled) setParseError(err instanceof Error ? err.message : String(err))
      })
    return () => {
      cancelled = true
    }
  }, [bytes])

  if (loading) {
    return (
      <div className="flex-1 flex items-center justify-center gap-2 text-xs text-subtle-ink py-12">
        <LoaderCircle className="w-4 h-4 animate-spin text-brand" />
        <span>正在解析 Word 文档…</span>
      </div>
    )
  }

  if (error || parseError) {
    return <div className="p-6 text-xs text-rose-600 text-center">{error || parseError}</div>
  }

  return (
    <div className="flex-1 min-h-0 overflow-auto rounded-xl border border-line bg-surface p-5">
      <div
        className="design-agent-markdown"
        // mammoth 已转换出安全 HTML 段落与表格
        dangerouslySetInnerHTML={{ __html: html }}
      />
    </div>
  )
}

/* ==================== 4. PPTX (.pptx) 幻灯片逐页图文预览 ==================== */
interface ParsedSlide {
  index: number
  texts: string[]
  images: string[]
}

export const PptxPreviewPanel: React.FC<{ filePath: string }> = ({ filePath }) => {
  const { bytes, loading, error } = useBinaryBytes(filePath)
  const [slides, setSlides] = useState<ParsedSlide[]>([])
  const [parseError, setParseError] = useState<string | null>(null)

  useEffect(() => {
    if (!bytes) return
    let cancelled = false

    const parseSlides = async (): Promise<void> => {
      const zip = await JSZip.loadAsync(bytes)
      const slideEntries = Object.keys(zip.files)
        .filter((name) => /^ppt\/slides\/slide\d+\.xml$/i.test(name))
        .sort((a, b) => {
          const na = parseInt(/slide(\d+)\.xml/i.exec(a)?.[1] ?? '0', 10)
          const nb = parseInt(/slide(\d+)\.xml/i.exec(b)?.[1] ?? '0', 10)
          return na - nb
        })

      const parser = new DOMParser()
      const out: ParsedSlide[] = []

      for (const slideName of slideEntries) {
        const idx = parseInt(/slide(\d+)\.xml/i.exec(slideName)?.[1] ?? '0', 10)
        const xmlText = await zip.file(slideName)!.async('string')
        const doc = parser.parseFromString(xmlText, 'application/xml')

        // 按段落 <a:p> 提取文本
        const pNodes = Array.from(doc.getElementsByTagNameNS('*', 'p'))
        const texts: string[] = []
        for (const p of pNodes) {
          const tNodes = Array.from(p.getElementsByTagNameNS('*', 't'))
          const line = tNodes.map((t) => t.textContent ?? '').join('').trim()
          if (line) texts.push(line)
        }

        // 查找当前页引用的图片资源
        const images: string[] = []
        const relPath = `ppt/slides/_rels/slide${idx}.xml.rels`
        const relFile = zip.file(relPath)
        if (relFile) {
          const relXml = await relFile.async('string')
          const relDoc = parser.parseFromString(relXml, 'application/xml')
          const rels = Array.from(relDoc.getElementsByTagName('Relationship'))
          for (const rel of rels) {
            const typeAttr = rel.getAttribute('Type') ?? ''
            const target = rel.getAttribute('Target') ?? ''
            if (typeAttr.endsWith('/image') && target) {
              const norm = target.replace(/^(\.\.\/)+/, 'ppt/').replace(/^\/+/, '')
              const mediaFile = zip.file(norm)
              if (mediaFile) {
                const b64 = await mediaFile.async('base64')
                const ext = norm.split('.').pop()?.toLowerCase() ?? 'png'
                const mime = ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg' : `image/${ext}`
                images.push(`data:${mime};base64,${b64}`)
              }
            }
          }
        }

        out.push({ index: idx, texts, images })
      }

      if (!cancelled) setSlides(out)
    }

    parseSlides().catch((err: unknown) => {
      if (!cancelled) setParseError(err instanceof Error ? err.message : String(err))
    })

    return () => {
      cancelled = true
    }
  }, [bytes])

  if (loading) {
    return (
      <div className="flex-1 flex items-center justify-center gap-2 text-xs text-subtle-ink py-12">
        <LoaderCircle className="w-4 h-4 animate-spin text-brand" />
        <span>正在解析 PPTX 幻灯片…</span>
      </div>
    )
  }

  if (error || parseError) {
    return <div className="p-6 text-xs text-rose-600 text-center">{error || parseError}</div>
  }

  return (
    <div className="flex-1 min-h-0 overflow-auto rounded-xl border border-line bg-surface-hover p-3 space-y-3">
      {slides.length === 0 ? (
        <div className="py-12 text-center text-xs text-subtle-ink">未解析到幻灯片内容</div>
      ) : (
        slides.map((sl) => (
          <div
            key={sl.index}
            className="rounded-xl bg-surface border border-line shadow-xs overflow-hidden"
          >
            <div className="px-3.5 py-2 bg-surface-muted border-b border-line flex items-center justify-between text-xs text-subtle-ink">
              <span className="font-semibold text-secondary-ink">第 {sl.index} 页</span>
              <span>{sl.texts.length} 段文字 · {sl.images.length} 张配图</span>
            </div>
            <div className="p-4 space-y-3">
              {sl.texts.length > 0 && (
                <div className="space-y-1.5">
                  {sl.texts.map((line, i) => (
                    <div
                      key={i}
                      className={clsx(
                        i === 0
                          ? 'text-sm font-semibold text-ink'
                          : 'text-xs text-secondary-ink leading-relaxed'
                      )}
                    >
                      {line}
                    </div>
                  ))}
                </div>
              )}
              {sl.images.length > 0 && (
                <div className="grid grid-cols-2 gap-2 pt-1">
                  {sl.images.slice(0, 4).map((src, i) => (
                    <img
                      key={i}
                      src={src}
                      alt={`slide-${sl.index}-img-${i}`}
                      className="rounded-lg border border-line object-cover max-h-40 w-full"
                    />
                  ))}
                </div>
              )}
            </div>
          </div>
        ))
      )}
    </div>
  )
}
