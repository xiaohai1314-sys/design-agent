import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import JSZip from 'jszip'

/**
 * reg-indexer 的 .docx 支持：段落按文本、表格按「表头：值」展开。
 * 需要已构建的 reg-indexer.exe；CI 未拉运行资源时跳过（发布 CI 会构建原生组件）。
 */
const exe = [
  join(process.cwd(), 'resources', 'runtime', 'reg-indexer.exe'),
  join(process.cwd(), 'tools', 'RegIndexerCs', 'publish', 'reg-indexer.exe')
].find((p) => existsSync(p))

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'

const buildDocx = async (): Promise<Buffer> => {
  const zip = new JSZip()
  zip.file(
    '[Content_Types].xml',
    `<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/></Types>`
  )
  zip.file(
    '_rels/.rels',
    `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"/>`
  )
  zip.file(
    'word/document.xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="${W}"><w:body>
<w:p><w:r><w:t>4.1.2 新建住宅建筑的层高和室内净高应符合下列规定：</w:t></w:r></w:p>
<w:p><w:r><w:t>1 层高不应低于3.00m；</w:t></w:r></w:p>
<w:tbl>
<w:tr><w:tc><w:p><w:r><w:t>房间</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>净高</w:t></w:r></w:p></w:tc></w:tr>
<w:tr><w:tc><w:p><w:r><w:t>卧室</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>2.60m</w:t></w:r></w:p></w:tc></w:tr>
<w:tr><w:tc><w:p><w:r><w:t>厨房</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>2.20m</w:t></w:r></w:p></w:tc></w:tr>
</w:tbl>
<w:p><w:r><w:t>4.1.4 厨房的使用面积不应小于3.5m²。</w:t></w:r></w:p>
</w:body></w:document>`
  )
  return zip.generateAsync({ type: 'nodebuffer' })
}

describe.skipIf(!exe)('reg-indexer 索引 .docx', () => {
  const dirs: string[] = []
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
  })

  it('段落与表格都进索引，表格按「表头：值」可检索', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'reg-docx-'))
    dirs.push(dir)
    writeFileSync(join(dir, '住宅项目规范.docx'), await buildDocx())
    const db = join(dir, 'reg.db')

    const indexed = spawnSync(exe!, ['index', '--folder', dir, '--db', db], { encoding: 'utf8' })
    expect(indexed.status, indexed.stderr).toBe(0)

    const queried = spawnSync(exe!, ['query', '--db', db, '--q', '净高'], { encoding: 'utf8' })
    expect(queried.status, queried.stderr).toBe(0)
    const out = JSON.parse(queried.stdout) as {
      totalHits: number
      chunks: Array<{ text: string; clauseId: string; isMandatory: boolean }>
    }
    expect(out.totalHits).toBeGreaterThan(0)
    const hit = out.chunks[0]
    expect(hit.text).toContain('房间：卧室；净高：2.60m')
    expect(hit.text).toContain('房间：厨房；净高：2.20m')
    expect(hit.clauseId).toBe('4.1.2')
    expect(hit.isMandatory).toBe(true)
  })
})
