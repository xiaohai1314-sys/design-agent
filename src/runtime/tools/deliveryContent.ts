import { closeSync, openSync, readSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { extname } from 'node:path'
import JSZip from 'jszip'

/** 成品基础可读性检查。专业内容、图像审查和模型验收由各自流程负责。 */
export async function deliveryContentError(path: string, size: number): Promise<string | undefined> {
  if (!size) return '空文件（0 字节），请先重新生成'
  const ext = extname(path).toLowerCase()
  if (ext === '.xlsx' || ext === '.pptx' || ext === '.docx') {
    const parts = {
      '.xlsx': ['xl/workbook.xml', /^xl\/worksheets\/sheet\d+\.xml$/],
      '.pptx': ['ppt/presentation.xml', /^ppt\/slides\/slide\d+\.xml$/],
      '.docx': ['word/document.xml', /^word\/document\.xml$/]
    } as const
    const [main, content] = parts[ext]
    try {
      const zip = await JSZip.loadAsync(await readFile(path), { checkCRC32: true })
      const first = zip.file(content)[0]
      if (!zip.file('[Content_Types].xml') || !zip.file(main) || !first ||
          !(await first.async('string')).trim()) return '缺少有效的 Office 正文、工作表或幻灯片'
    } catch {
      return 'Office 文件损坏或无法读取，请重新导出'
    }
  } else if (ext === '.html' || ext === '.htm') {
    const html = (await readFile(path, 'utf8')).replace(/<!--[\s\S]*?-->/g, '')
    const body = (html.match(/<body\b[^>]*>([\s\S]*?)(?:<\/body>|$)/i)?.[1] ?? html)
      .replace(/<(head|style)\b[^>]*>[\s\S]*?<\/\1>/gi, '').replace(/<!doctype[^>]*>|<\/?html[^>]*>/gi, '')
    if (!body.trim()) return '网页正文为空，请重新生成'
  } else if (ext === '.mp4') {
    // 按顶层 box 跳过大块媒体数据，避免整段视频读入内存。
    const fd = openSync(path, 'r')
    try {
      const types = new Set<string>()
      const header = Buffer.alloc(16)
      let offset = 0
      while (offset + 8 <= size) {
        const n = readSync(fd, header, 0, 16, offset)
        if (n < 8) break
        const length = header.readUInt32BE()
        const width = length === 1 ? 16 : 8
        if (n < width) break
        const bytes = length === 1 ? Number(header.readBigUInt64BE(8)) : length || size - offset
        if (bytes < width || bytes > size - offset) break
        if (bytes > width) types.add(header.toString('ascii', 4, 8))
        offset += bytes
      }
      if (offset !== size || !types.has('moov') || !types.has('mdat')) return 'MP4 文件不完整或缺少媒体数据'
    } finally {
      closeSync(fd)
    }
  }
}
