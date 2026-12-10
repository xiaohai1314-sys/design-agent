import type { RegulationChunk } from './protocolRegulation'
import { inferClauseMandatory } from './regulationMandatory'

/**
 * 语料包文本解析（main 语料加载 / runtime 检索 / 库统计三侧共用）：
 * Markdown 按条文结构切分、HTML 底本提取 corpus-data 数据块，都在这里。
 *
 * Markdown 语料包解析：把整理好的 .md 规范文本按条文结构切成与 JSON 语料相同的
 * citation 记录（main 语料加载 / runtime 检索 / 库统计三侧共用同一套切分）。
 *
 * 切分原则与全库一致：以条号为界，一条一记录——条内的款、项、表格行、表注都归
 * 宿主条，绝不按字数切片；「条文说明」（分节或 <details> 块）并入对应条的
 * explanation，不另成记录。识别不出任何条文结构的文本返回 null，调用方整份
 * 跳过——不切碎硬塞。整行图片语法（表格原图）抽到 tableImages 并从正文移除，
 * 路径由加载侧解析为本机绝对路径。
 * 强条标记：前置说明声明「全文强制」的规范整本按强条标记，其余逐条按措辞推断。
 */

/**
 * 从 HTML 底本里提取 corpus-data 数据块的内容（整份语料 JSON 的字符串形态）。
 * 没有数据块的普通网页返回 null——不做正文抓取式入库。
 */
export function extractHtmlCorpusData(html: string): string | null {
  const match = /<script\b[^>]*\bid=["']corpus-data["'][^>]*>([\s\S]*?)<\/script>/i.exec(html)
  return match ? match[1] : null
}

/**
 * 同一规范多载体同目录（JSON + HTML 底本 + MD 是同一份语料的三种形态）时，
 * 按 cite 去重：保留信息最完整的那份（带页码/PDF 跳转/说明的优先），
 * 避免检索前 8 名被同一条文的多个副本占满、阅读器相邻条重复。
 */
export function dedupeCorpusChunks(chunks: RegulationChunk[]): RegulationChunk[] {
  // 结构化载体（JSON/HTML 数据块）的字段是整理时定版的，MD 的强条标记是文本推断，
  // 同 cite 时结构化载体优先，避免推断把非强条误标强条后反客为主
  const carrierRank = (c: RegulationChunk): number => {
    const f = (c.sourceFile ?? "").toLowerCase()
    if (f.endsWith(".json")) return 2
    if (f.endsWith(".html") || f.endsWith(".htm")) return 1
    return 0
  }
  const richness = (c: RegulationChunk): number =>
    carrierRank(c) * 8 +
    (c.pageNo ? 4 : 0) +
    (c.sourcePdf ? 2 : 0) +
    (c.tableImages?.length ? 1 : 0) +
    (c.explanation ? 1 : 0) +
    (c.warningText ? 1 : 0) +
    (c.supersededBy ? 1 : 0) +
    (c.successorClauses !== undefined ? 1 : 0)
  const best = new Map<string, RegulationChunk>()
  for (const chunk of chunks) {
    const existing = best.get(chunk.cite)
    if (!existing || richness(chunk) > richness(existing)) best.set(chunk.cite, chunk)
  }
  const seen = new Set<string>()
  const out: RegulationChunk[] = []
  for (const chunk of chunks) {
    if (seen.has(chunk.cite)) continue
    seen.add(chunk.cite)
    out.push(best.get(chunk.cite)!)
  }
  return out
}

/** 条号：至少两级点分（5.2.1）、附录条（A.0.1）与附表（附表1）；条号后紧跟「条」的多是引用而非条首，另行排除 */
const CLAUSE_START_RE =
  /^(?:第\s*)?(\d{1,3}(?:\.\d{1,3}){2,4}[A-Za-z]?|[A-Z]\.\d{1,3}\.\d{1,3}|附表\d+)(?![\d条])/
/** 附录/附表标题：目录结构用（附录A 计算方法 / 附表1 构件耐火极限） */
const APPENDIX_HEADING_RE = /^附录\s*([A-Z])\s+(.+)$/
const TABLE_HEADING_RE = /^附表\s*(\d+)\s+(.+)$/
/** 章/节标题：编号一至两级（1 总则 / 4.1 套内空间），与条号（至少三级）不重叠 */
const STRUCTURE_HEADING_RE = /^(\d{1,3}(?:\.\d{1,3})?)\s+(.+)$/
const STANDARD_NO_RE = /([A-Z]{1,4}\s*\/?[A-Z]?\s*\d{1,6}(?:[-—]\d{4})?)/

interface ClauseDraft {
  clauseId: string
  parts: string[]
  explanations: string[]
  /** 整行图片语法抽出的表格原图相对路径（加载侧解析为绝对路径） */
  images: string[]
}

/** 去掉行首的 Markdown 结构符号（标题 #、引用 >、列表标记），露出正文再认条号 */
function probeLine(line: string): string {
  return line
    .trim()
    .replace(/^#{1,6}\s*/, '')
    .replace(/^>\s*/, '')
    .trim()
}

function isExplanationHeading(probe: string): boolean {
  const compact = probe.replace(/\s+/g, '')
  return compact === '条文说明' || (compact.startsWith('条文说明') && probe.length <= 12)
}

function stripDetailsText(block: string): string {
  return block
    .replace(/<summary[^>]*>[\s\S]*?<\/summary>/gi, '')
    .replace(/<\/?details[^>]*>/gi, '')
    .replace(/<[^>]+>/g, '')
    .trim()
}

export interface MarkdownCorpusMeta {
  standardName: string
  standardNo: string
  /**
   * 全文强制性规范（GB 550xx 等）：前置说明声明后全部条文按强条标记，
   * 不再逐条按措辞推断——推断会漏掉「均应采用」这类弱措辞条文。
   */
  allMandatory?: boolean
}

/** 标准号优先从正文首部找、其次文件名；标准名取首个标题行（去掉编号与书名号） */
export function markdownCorpusMeta(text: string, fileBaseName: string): MarkdownCorpusMeta {
  const head = text.split(/\r?\n/).slice(0, 40).join('\n')
  const noMatch = STANDARD_NO_RE.exec(head) ?? STANDARD_NO_RE.exec(fileBaseName)
  const standardNo = noMatch ? noMatch[1].replace(/\s+/g, '') : ''
  let standardName = ''
  for (const line of text.split(/\r?\n/).slice(0, 40)) {
    const probe = probeLine(line)
    if (!probe) continue
    if (line.trim().startsWith('#') || /[《]/.test(probe)) {
      standardName = probe
        .replace(STANDARD_NO_RE, '')
        .replace(/[《》]/g, '')
        .trim()
      if (standardName) break
    }
  }
  if (!standardName) standardName = fileBaseName.replace(/\.[^.]+$/, '')
  // 全文强制声明认前置说明里的规范表述（「本规范为全文强制性工程建设规范」）或显式标记行；
  // 只扫首部窗口，避免正文/说明里引用他规范时误触发。部分强制的「其中…为强制性条文」不命中。
  const allMandatory = /全文强制/.test(head)
  return { standardName, standardNo, allMandatory }
}

/**
 * 解析 MD 语料文本；识别不出条文结构返回 null。
 * sourceFile 由调用方补（解析器不碰文件系统）。
 */
export function parseMarkdownCorpus(
  text: string,
  meta: MarkdownCorpusMeta
): Array<Omit<RegulationChunk, 'sourceFile'>> | null {
  const clauses: ClauseDraft[] = []
  const byId = new Map<string, ClauseDraft>()
  const sectionExplanations = new Map<string, string[]>()
  let mode: 'body' | 'explanation' = 'body'
  let skippingToc = false
  let current: ClauseDraft | null = null
  let currentExpl: { clauseId: string; parts: string[] } | null = null
  let detailsBuf: string[] | null = null

  // 两个游标只在闭包里赋值，控制流分析会把外层的读取收窄成 null，统一从这两个入口写
  const pushExplLine = (line: string): void => {
    if (currentExpl) currentExpl.parts.push(line)
  }
  const pushBodyLine = (line: string): void => {
    if (current) current.parts.push(line)
  }
  const pushBodyImage = (path: string): void => {
    if (current) current.images.push(path)
  }

  const flushExpl = (): void => {
    if (!currentExpl) return
    // 说明小节的标题行（裸条号，如「4.1.1」或「4.1.1 条文说明」）不算说明正文，去掉
    const parts = currentExpl.parts.slice()
    const bareHead = new RegExp(`^${currentExpl.clauseId.replace(/\./g, '\\.')}\\s*(条文说明)?$`)
    while (parts.length && bareHead.test(parts[0].trim())) parts.shift()
    const body = parts.join('\n').trim()
    if (body) {
      const list = sectionExplanations.get(currentExpl.clauseId) ?? []
      list.push(body)
      sectionExplanations.set(currentExpl.clauseId, list)
    }
    currentExpl = null
  }

  const startClause = (clauseId: string, firstLine: string): void => {
    if (mode === 'explanation') {
      flushExpl()
      currentExpl = { clauseId, parts: [firstLine] }
      return
    }
    const existing = byId.get(clauseId)
    if (existing) {
      current = existing
      existing.parts.push(firstLine)
      return
    }
    current = { clauseId, parts: [firstLine], explanations: [], images: [] }
    byId.set(clauseId, current)
    clauses.push(current)
  }

  const handleDetails = (block: string): void => {
    const content = stripDetailsText(block)
    if (!content) return
    if (mode === 'explanation') {
      const probe = probeLine(content.split(/\r?\n/)[0] ?? '')
      const m = CLAUSE_START_RE.exec(probe)
      if (m) {
        flushExpl()
        currentExpl = { clauseId: m[1], parts: [content] }
      } else if (currentExpl) {
        currentExpl.parts.push(content)
      }
      return
    }
    if (current) current.explanations.push(content)
  }

  for (const rawLine of text.split(/\r?\n/)) {
    // <details> 块（条文说明常用）：整块收走，归当前条的说明
    if (detailsBuf) {
      detailsBuf.push(rawLine)
      if (/<\/details>/i.test(rawLine)) {
        handleDetails(detailsBuf.join('\n'))
        detailsBuf = null
      }
      continue
    }
    if (/<details\b/i.test(rawLine)) {
      detailsBuf = [rawLine]
      if (/<\/details>/i.test(rawLine)) {
        handleDetails(detailsBuf.join('\n'))
        detailsBuf = null
      }
      continue
    }

    // 目录节整段跳过：目录条目同样以条号开头，会冒充正文条；遇到下一个标题行才恢复
    const rawTrim = rawLine.trim()
    if (rawTrim.startsWith('#')) {
      const headingProbe = probeLine(rawLine).replace(/\s+/g, '')
      if (/^(目录|目次)/.test(headingProbe)) {
        skippingToc = true
        continue
      }
      if (skippingToc) skippingToc = false
    }
    if (skippingToc) continue

    const probe = probeLine(rawLine)
    // 附录/附表标题行是目录结构，不是条首（附表N 与条号同形，须先于条号识别）
    if (
      rawTrim.startsWith("#") &&
      (APPENDIX_HEADING_RE.test(probe) || TABLE_HEADING_RE.test(probe))
    ) {
      continue
    }
    if (isExplanationHeading(probe)) {
      mode = 'explanation'
      current = null
      continue
    }
    const m = CLAUSE_START_RE.exec(probe)
    if (m) {
      startClause(m[1], probe)
      continue
    }
    // 整行图片语法：表格原图归宿主条的 tableImages，不进正文文本
    if (mode === 'body' && current) {
      const img = /^\s*!\[[^\]]*\]\(([^)\s]+)\)\s*$/.exec(rawLine)
      if (img) {
        pushBodyImage(img[1])
        continue
      }
    }
    // 章/节标题行不进条文正文（目录结构由 parseMarkdownStructure 另行提取）
    if (mode === 'body' && rawTrim.startsWith('#') && STRUCTURE_HEADING_RE.test(probe)) {
      continue
    }
    if (mode === 'explanation') {
      pushExplLine(rawLine)
    } else {
      pushBodyLine(rawLine)
    }
    // 第一条之前的前置内容（标题、前言、目录）不入记录
  }
  if (detailsBuf) handleDetails(detailsBuf.join('\n'))
  flushExpl()

  if (clauses.length === 0) return null

  return clauses.map((clause) => {
    const body = clause.parts
      .join('\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim()
    const explanations = [
      ...clause.explanations,
      ...(sectionExplanations.get(clause.clauseId) ?? [])
    ]
      .map((s) => s.trim())
      .filter(Boolean)
    return {
      cite: meta.standardNo ? `${meta.standardNo}-${clause.clauseId}` : clause.clauseId,
      standardName: meta.standardName,
      standardNo: meta.standardNo,
      clauseId: clause.clauseId,
      text: body,
      ...(clause.images.length > 0 ? { tableImages: clause.images } : {}),
      ...(explanations.length > 0 ? { explanation: explanations.join('\n\n') } : {}),
      validityStatus: '现行',
      isMandatory: meta.allMandatory ? true : inferClauseMandatory(body)
    }
  })
}

/**
 * 提取 MD 语料的章/节目录结构（整本阅读的目录树用）。
 * 只认正文部分的编号标题行；目录节与条文说明部分同名标题不重复计入。
 */
export function parseMarkdownStructure(
  text: string
): Array<{ id: string; title: string }> {
  const out: Array<{ id: string; title: string }> = []
  const seen = new Set<string>()
  let skippingToc = false
  let inExplanation = false
  let detailsBuf = false
  for (const rawLine of text.split(/\r?\n/)) {
    if (detailsBuf) {
      if (/<\/details>/i.test(rawLine)) detailsBuf = false
      continue
    }
    if (/<details\b/i.test(rawLine)) {
      if (!/<\/details>/i.test(rawLine)) detailsBuf = true
      continue
    }
    const rawTrim = rawLine.trim()
    if (!rawTrim.startsWith('#')) continue
    const probe = probeLine(rawLine)
    const compact = probe.replace(/\s+/g, '')
    if (/^(目录|目次)/.test(compact)) {
      skippingToc = true
      continue
    }
    if (skippingToc) skippingToc = false
    if (isExplanationHeading(probe)) {
      inExplanation = true
      continue
    }
    if (inExplanation) continue
    const m = STRUCTURE_HEADING_RE.exec(probe)
    if (m && !seen.has(m[1])) {
      seen.add(m[1])
      out.push({ id: m[1], title: m[2].trim() })
      continue
    }
    const appendix = APPENDIX_HEADING_RE.exec(probe)
    if (appendix && !seen.has(appendix[1])) {
      seen.add(appendix[1])
      out.push({ id: appendix[1], title: `附录${appendix[1]} ${appendix[2].trim()}` })
      continue
    }
    const table = TABLE_HEADING_RE.exec(probe)
    if (table && !seen.has(`附表${table[1]}`)) {
      seen.add(`附表${table[1]}`)
      out.push({ id: `附表${table[1]}`, title: `附表${table[1]} ${table[2].trim()}` })
    }
  }
  return out
}
