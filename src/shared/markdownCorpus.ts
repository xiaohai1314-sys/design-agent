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
  // 先区分同条号的修订版，再在同一版本内选择载体。版本推断只用于本次加载。
  const old = (c: RegulationChunk): boolean => /旧版本|废止/.test(c.validityStatus ?? '')
  const edition = (c: RegulationChunk): number =>
    Number(/((?:19|20)\d{2})\s*年版/.exec(c.standardName)?.[1] ?? 0)
  const normalizeText = (text: string): string => (text ?? '').replace(/\s+/g, '').trim()
  interface VersionBucket {
    key: string
    edition: number
    isOld: boolean
    /** 同一版本内按正文分组：正文相同视为多载体，只留信息最全的一份 */
    byText: Map<string, RegulationChunk>
  }
  // 条号身份按「标准号 + 条号」归一，不依赖 cite 的写法：不同载体里 cite 可能是
  // 「GB55038-2025-4.1.2」或「GB55038-2025 第4.1.2条」，同条号正文冲突仍必须识别出来。
  const normalizeId = (value: string | undefined): string =>
    (value ?? '').replace(/[—–]/g, '-').replace(/\s+/g, '').toLowerCase()
  const normalizeClause = (value: string | undefined): string => normalizeId(value).replace(/[第条]/g, '')
  const identityOf = (c: RegulationChunk): string => {
    const no = normalizeId(c.standardNo)
    const clause = normalizeClause(c.clauseId)
    return no && clause ? `id:${no}|${clause}` : `cite:${normalizeId(c.cite)}`
  }
  const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0)
  // 信息量相同的重复来源按稳定字段定序，避免保留者及其 cite 随文件加载顺序变化。
  const carrierKey = (c: RegulationChunk): string =>
    [c.cite ?? '', c.sourceFile ?? '', String(c.pageNo ?? ''), c.validityStatus ?? '', c.text ?? ''].join('\u0000')
  const compareCarrier = (a: RegulationChunk, b: RegulationChunk): number =>
    compareText(carrierKey(a), carrierKey(b))
  const groups = new Map<string, Map<string, VersionBucket>>()
  for (const c of chunks) {
    const identity = identityOf(c)
    let versions = groups.get(identity)
    if (!versions) groups.set(identity, versions = new Map())
    const isOld = old(c)
    const key = `${edition(c)}:${isOld ? c.validityStatus : 'active'}`
    let bucket = versions.get(key)
    if (!bucket) {
      bucket = { key, edition: edition(c), isOld, byText: new Map() }
      versions.set(key, bucket)
    }
    const textKey = normalizeText(c.text)
    const existing = bucket.byText.get(textKey)
    const richnessDelta = existing ? richness(c) - richness(existing) : 1
    if (!existing || richnessDelta > 0 || (richnessDelta === 0 && compareCarrier(c, existing) < 0)) {
      bucket.byText.set(textKey, c)
    }
  }
  const conflictNote = (count: number): string =>
    `同条号存在 ${count} 份缺少版本区分且内容不一致的记录，请核对原文后再引用`
  const appendWarning = (c: RegulationChunk, note: string): string =>
    c.warningText ? `${c.warningText}；${note}` : note
  const rankVariants = (a: RegulationChunk, b: RegulationChunk): number =>
    richness(b) - richness(a) ||
    compareText(normalizeText(a.text), normalizeText(b.text)) ||
    compareText(a.cite ?? '', b.cite ?? '')
  // 旧版桶既可能来自显式废止/旧版本标记，也可能来自年份推断；两种信息都要保留。
  const oldValidityStatus = (c: RegulationChunk, inferredOld: boolean): string => {
    const status = (c.validityStatus ?? '').trim()
    if (old(c)) return status || '旧版本'
    if (!inferredOld) return status
    return status && status !== '现行' ? `${status}·旧版本` : '旧版本'
  }
  // 版本冲突不能覆盖原有的效力标记（废止/旧版本/部分条文已被替代等）。
  const conflictStatus = (c: RegulationChunk, inferredOld = false): string => {
    const base = oldValidityStatus(c, inferredOld)
    if (!base || base === '现行') return '版本冲突（待核对）'
    return /版本冲突/.test(base) ? base : `${base}（版本冲突，待核对）`
  }
  const out: RegulationChunk[] = []
  for (const [, versions] of groups) {
    const buckets = [...versions.values()].sort(
      (a, b) =>
        Number(a.isOld) - Number(b.isOld) ||
        b.edition - a.edition ||
        compareText(a.key, b.key)
    )
    const latest = buckets[0]
    const latestChunk = [...latest.byText.values()].sort(rankVariants)[0]
    const baseCite = latestChunk?.cite || ''
    let oldIndex = 0
    for (const [bucketIndex, bucket] of buckets.entries()) {
      const variants = [...bucket.byText.values()].sort(rankVariants)
      const conflict = variants.length > 1
      const note = conflict ? conflictNote(variants.length) : ''
      for (const [variantIndex, c] of variants.entries()) {
        if (bucketIndex === 0 && variantIndex === 0) {
          // 最新版的主记录保留原 cite；若同版本存在无版本信息的冲突文本，两条都直观标成待核对
          out.push(
            conflict
              ? {
                  ...c,
                  validityStatus: conflictStatus(c),
                  warningText: appendWarning(c, note),
                  versionConflict: true
                }
              : c
          )
          continue
        }
        if (bucketIndex === 0) {
          // 缺少版本区分但正文冲突：保留全部记录并给出独立 cite 与冲突标记，不能按信息量丢弃
          out.push({
            ...c,
            cite: `${baseCite}~conflict-${variantIndex}`,
            validityStatus: conflictStatus(c),
            warningText: appendWarning(c, note),
            versionConflict: true
          })
          continue
        }
        oldIndex += 1
        const suffix = variantIndex === 0
          ? `old-${bucket.edition || 'base'}-${oldIndex}`
          : `old-${bucket.edition || 'base'}-${oldIndex}-conflict-${variantIndex}`
        // 旧版单独保留可回查的标识，避免证据表按 cite 覆盖现行条文。
        out.push({
          ...c,
          cite: `${baseCite}~${suffix}`,
          validityStatus: conflict
            ? conflictStatus(c, bucketIndex > 0)
            : oldValidityStatus(c, bucketIndex > 0),
          supersededBy: c.supersededBy ?? latestChunk?.standardName,
          ...(conflict ? { warningText: appendWarning(c, note), versionConflict: true } : {})
        })
      }
    }
  }
  return out
}

/** 条号：至少两级点分（5.2.1）、附录条（A.0.1）与附表（附表1）；条号后紧跟「条」的多是引用而非条首，另行排除 */
const CLAUSE_START_RE =
  /^(?:第\s*)?(\d{1,3}(?:\.\d{1,3}){2,4}[A-Za-z]?|[A-Z]\.\d{1,3}\.\d{1,3}|附表\d+)(?![\d条])/
/**
 * 两段式条号（地方标准术语与章内条文，如 DB32/T 3904 的 3.1～3.8、DB32/T 3377 的 5.1～5.6）：
 * 与节标题（4.1 套内空间）同形，不能只靠正则区分，须叠加护栏——非标题行、条号后空格接汉字、
 * 行内无表格竖线、首段与当前章号一致、且该编号不是已知节标题/三段式条文的前缀。
 * 表格数值行（6.0 | 12.2）、公式行（1.25——系数）靠空格+汉字与竖线两关挡住。
 */
const TWO_SEG_CLAUSE_RE = /^(?:第\s*)?(\d{1,3})\.(\d{1,3})\s+(?!条)[\u4e00-\u9fff]/
/** 附录/附表标题：目录结构用（附录A 计算方法 / 附表1 构件耐火极限） */
const APPENDIX_HEADING_RE = /^附录\s*([A-Z])\s+(.+)$/
const TABLE_HEADING_RE = /^附表\s*(\d+)\s+(.+)$/
/** 章/节标题：编号一至两级（1 总则 / 4.1 套内空间），与三段式条号不重叠；两段式条文靠护栏与节标题区分 */
const STRUCTURE_HEADING_RE = /^(\d{1,3}(?:\.\d{1,3})?)\s+(.+)$/
/** 标准号：地方/行业标准 DBxx/T、DGJxx/J、RFJ 分支须排在通用分支前，否则 DB32/T 3904-2020 会被截断为 DB32、DGJ32/J122-2011 会被截断为 DGJ32 */
const STANDARD_NO_RE =
  /(DB\d{2}\s*\/?\s*T\s*\d{1,6}(?:[-—]\d{4})?|DGJ\d{2}\s*\/?\s*J\s*\d{1,6}(?:[-—]\d{4})?|RFJ\s*\d{1,6}(?:[-—]\d{4})?|[A-Z]{1,4}\s*\/?[A-Z]?\s*\d{1,6}(?:[-—]\d{4})?)/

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
  // 去空白保留斜杠（DB32/T3904-2020、DGJ32/J122-2011），使规范库按标准号归一后与 JSON 的带空格写法合并；
  // 文件名形态 DB32T3904-2020、DGJ32J122-2011 补回斜杠，两种写法归一到同一标准号
  const standardNo = noMatch
    ? noMatch[1]
        .replace(/\s+/g, '')
        .replace(/^DB(\d{2})\/?T/, 'DB$1/T')
        .replace(/^DGJ(\d{2})\/?J/, 'DGJ$1/J')
    : ''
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
  if (!standardName || /^\d+(?:\.\d+)+$/.test(standardName)) standardName = fileBaseName.replace(/\.[^.]+$/, '')
  const editionLabel = fileBaseName.match(/(?:19|20)\d{2}\s*年版/)?.[0]
  if (editionLabel && !standardName.includes(editionLabel)) standardName += `（${editionLabel}）`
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
  let currentChapter: string | null = null

  // 两段式条号护栏的预扫描：已知节标题编号与三段式条文的节前缀都不是两段式条文
  // （编号体系里 X.Y 若下辖 X.Y.1 式条文，它就是节而非条）
  const headingSectionIds = new Set<string>()
  const threeSegPrefixes = new Set<string>()
  {
    let toc = false
    for (const rawLine of text.split(/\r?\n/)) {
      const rawTrim = rawLine.trim()
      if (rawTrim.startsWith('#')) {
        const compact = probeLine(rawLine).replace(/\s+/g, '')
        if (/^(目录|目次)/.test(compact)) {
          toc = true
          continue
        }
        toc = false
        const s = STRUCTURE_HEADING_RE.exec(probeLine(rawLine))
        if (s) headingSectionIds.add(s[1])
        continue
      }
      if (toc) continue
      const p = /^(?:第\s*)?(\d{1,3}\.\d{1,3})\.\d{1,3}/.exec(probeLine(rawLine))
      if (p) threeSegPrefixes.add(p[1])
    }
  }

  /** 两段式条首识别：格式关（空格+汉字、无表格竖线）+ 语境关（章号一致、非节编号）全过才算条 */
  const matchTwoSegClause = (probe: string): string | null => {
    const m = TWO_SEG_CLAUSE_RE.exec(probe)
    if (!m) return null
    if (/[|｜]/.test(probe)) return null
    const id = `${m[1]}.${m[2]}`
    // 说明小节引用正文已有条文：说明部分未必重排章标题，章号语境不可靠，以正文条号存在为准
    if (mode === 'explanation' && byId.has(id)) return id
    if (headingSectionIds.has(id) || threeSegPrefixes.has(id)) return null
    if (currentChapter !== null && m[1] !== currentChapter) return null
    return id
  }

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
      const clauseId = m?.[1] ?? matchTwoSegClause(probe)
      if (clauseId) {
        flushExpl()
        currentExpl = { clauseId, parts: [content] }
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
    // 章号语境：标题行更新当前章，供两段式条首识别核对首段（说明部分同名章标题同样更新）
    if (rawTrim.startsWith('#')) {
      const s = STRUCTURE_HEADING_RE.exec(probe)
      if (s) currentChapter = s[1].split('.')[0]
    }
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
    // 两段式条首只认正文行：标题行（### 4.1 目标）是节标题，永远不当条
    if (!rawTrim.startsWith('#')) {
      const twoSeg = matchTwoSegClause(probe)
      if (twoSeg) {
        startClause(twoSeg, probe)
        continue
      }
      // 说明小节的裸两段式标题行（如「3.1」独行）：正文已有该条才认作说明小节，避免误拆
      if (mode === 'explanation') {
        const bare = /^(\d{1,3}\.\d{1,3})$/.exec(probe)
        if (bare && byId.has(bare[1])) {
          startClause(bare[1], probe)
          continue
        }
      }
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

  // cite 前缀与 JSON 载体一致：标准号去空白与斜杠（DB32/T3904-2020 → DB32T3904-2020），
  // 否则同包 MD/JSON 同条 cite 不等、多载体去重失效；standardNo 字段保留斜杠写法供书目归一合并
  const citePrefix = meta.standardNo.replace(/[\s/]+/g, '')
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
      cite: citePrefix ? `${citePrefix}-${clause.clauseId}` : clause.clauseId,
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
