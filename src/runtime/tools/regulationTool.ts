import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { existsSync, mkdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { DynamicStructuredTool } from '../modelAdapter'
import { z } from 'zod'
import { resolveToolCallId } from './callId'
import { scoreText, tokenizeQuery } from './textSearch'
import { fuseRrf, regSemanticKey } from '@shared/regSemantic'
import { TEXT_EMBED_QUERY_PREFIX, textEmbedModelPaths } from '@shared/textEmbedModel'
import type {
  RegulationChunk,
  RegulationClauseVerificationData,
  RegulationEvidenceData,
  RegulationToolData
} from '@shared/protocol'
import { TOOL_NAMES } from './toolNames'
import {
  collectRegulationFiles,
  loadChunksFromFileWithDiagnostic
} from './regulationFallback'
import {
  companionJsonBaseKeys,
  hasCompanionJson
} from '@shared/regulationLoadDiagnostics'
import { dedupeCorpusChunks } from '@shared/markdownCorpus'

// R15：改为异步子进程，检索期间不再冻结整个 runtime（其他会话的流式输出、停止按钮照常工作）
const execFileAsync = promisify(execFile)

/**
 * 语义向量召回：模型与侧车索引都存在时才启用；任何失败都静默退回关键词打分。
 * 动态导入 onnxruntime，未下载模型时不把 ONNX 拉进运行时。
 */
async function querySemanticChunks(params: {
  modelDir?: string
  indexDir?: string
  query: string
  signal?: AbortSignal
}): Promise<RegulationChunk[] | null> {
  const { modelDir, indexDir } = params
  if (!modelDir || !indexDir) return null
  const { model, vocab } = textEmbedModelPaths(modelDir)
  if (!existsSync(model) || !existsSync(vocab)) return null
  if (params.signal?.aborted) return null
  try {
    const [{ getTextEmbedEngine }, { searchRegSemantic }] = await Promise.all([
      import('./textEmbedEngine'),
      import('./regSemanticStore')
    ])
    const engine = await getTextEmbedEngine(modelDir)
    if (!engine) return null
    const vector = await engine.embed(`${TEXT_EMBED_QUERY_PREFIX}${params.query}`)
    const hits = searchRegSemantic(indexDir, vector, 30)
    return hits.map(({ entry }) => ({
      cite: entry.cite || `${entry.standardNo} 第${entry.pageNo}页 (${entry.clauseId})`,
      standardName: entry.standardName,
      standardNo: entry.standardNo,
      clauseId: entry.clauseId,
      pageNo: entry.pageNo,
      text: entry.text,
      validityStatus: entry.validityStatus || '现行',
      isMandatory: entry.isMandatory,
      sourceFile: entry.sourceFile
    }))
  } catch {
    return null
  }
}

/** 证据登记时回报的条文信息：只保留能核验身份和效力的字段，正文不回传 */
interface RetrievedClause {
  cite: string
  standardName: string
  standardNo: string
  clauseId: string
  validityStatus: string
  isMandatory: boolean
  supersededBy?: string
  warningText?: string
  versionConflict?: boolean
}

/** 子问缺证时的原因（闭集，避免模型用「资料不足」这种含糊说法糊过去） */
const GAP_REASONS = [
  'no_evidence',
  'asset_unavailable',
  'region_unconfirmed',
  'project_input_missing',
  'filter_unavailable',
  'timeout',
  'tool_error'
] as const

/** 严格证据模式的状态探针：运行时据此判断本轮是否检索过、是否登记过证据 */
export interface RegulationEvidenceTracker {
  searched: boolean
  submitted: boolean
}

/** 规范检索核心：工具与「规范检索」直连入口共用同一套语料加载 / 混合检索逻辑。 */
export interface RegulationSearchOptions {
  folder?: string
  pythonExe: string
  textEmbedModelDir?: string
  regSemanticDir?: string
  query: string
  standard?: string
  currentOnly?: boolean
  mandatoryOnly?: boolean
  signal?: AbortSignal
}

export interface RegulationSearchOutcome {
  /** 返回给模型 / 用户的文本：命中时是结构化 JSON，零命中时是说明句 */
  text: string
  data: RegulationToolData
  chunks: RegulationChunk[]
}

/** 语料缓存：文件大小与修改时间都没变就复用，避免每次检索重读重解析整个语料库 */
let corpusCache: { folder: string; stamp: string; chunks: RegulationChunk[] } | null = null

/** 规范检索筛选条件（standard / 现行 / 强制）统一判定：关键词结果与语义召回共用 */
export function filterRegulationChunks(
  chunks: readonly RegulationChunk[],
  options: Pick<RegulationSearchOptions, 'standard' | 'currentOnly' | 'mandatoryOnly'>
): RegulationChunk[] {
  const standard = options.standard?.trim().toLowerCase()
  return chunks.filter((c) => {
    if (
      standard &&
      !`${c.standardName} ${c.standardNo} ${c.cite}`.toLowerCase().includes(standard)
    ) {
      return false
    }
    const validity = c.validityStatus ?? ''
    if (
      options.currentOnly &&
      (validity.includes('废止') || validity.includes('旧版本') || validity.includes('版本冲突') || c.versionConflict)
    ) {
      return false
    }
    if (options.mandatoryOnly && !c.isMandatory) return false
    return true
  })
}

/** 加载规范库目录里的全部整理语料条文 */
async function loadCorpusChunks(folder: string): Promise<RegulationChunk[]> {
  const files = collectRegulationFiles(folder)
  const stamp = files
    .map((file) => {
      try {
        const s = statSync(file)
        return `${file}:${s.size}:${s.mtimeMs}`
      } catch {
        return `${file}:?`
      }
    })
    .join('|')
  if (corpusCache && corpusCache.folder === folder && corpusCache.stamp === stamp) {
    return corpusCache.chunks
  }
  const loaded: RegulationChunk[] = []
  const jsonKeys = companionJsonBaseKeys(files)
  for (const f of files) {
    const { chunks, diagnostic } = await loadChunksFromFileWithDiagnostic(f, folder, {
      hasCompanionJson: hasCompanionJson(f, jsonKeys)
    })
    if (diagnostic) {
      console.warn(`[regulation] 未加载 ${diagnostic.file}：${diagnostic.reason}`)
    }
    loaded.push(...chunks)
  }
  // 同一规范的 JSON/HTML/MD 多载体同目录时按 cite 去重，检索池只留一份
  const allChunks = dedupeCorpusChunks(loaded)
  corpusCache = { folder, stamp, chunks: allChunks }
  return allChunks
}

export async function searchRegulationChunks(
  options: RegulationSearchOptions
): Promise<RegulationSearchOutcome> {
  const query = options.query
  const empty = (text: string): RegulationSearchOutcome => ({
    text,
    data: { kind: 'regulation_chunks', queriesUsed: [query], total: 0, retrievedChunks: [] },
    chunks: []
  })

  const folder = options.folder?.trim()
  if (!folder || !existsSync(folder)) {
    return empty(
      '本地规范库目录尚未配置或为空。可在「设置 → 本地规范库目录」指定存放整理好的语料包（.json / .html / .md）的文件夹。'
    )
  }

  const files = collectRegulationFiles(folder)
  if (files.length === 0) {
    return empty(
      `本地规范库目录（${folder}）内暂无语料包文件（.json / .html / .htm / .md）。规范库只加载整理好的语料包。`
    )
  }

  const allChunks = await loadCorpusChunks(folder)

  const tokens = tokenizeQuery(query)
  const ranked = filterRegulationChunks(allChunks, options)
    .map((chunk) => ({
      chunk,
      score: scoreText(
        `${chunk.standardName} ${chunk.standardNo} ${chunk.clauseId} ${chunk.text} ${chunk.explanation ?? ''}`,
        tokens,
        query
      )
    }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score)
    .map((x) => x.chunk)

  // 关键词打分前 30 条作融合池：语义召回存在时用 RRF 融合（语义命中的条文即使
  // 关键词分低也能靠向量排名上来），否则直接取关键词前 8 条。
  let chunks = ranked.slice(0, 8)
  let engineLabel = 'keyword'
  const semantic = await querySemanticChunks({
    modelDir: options.textEmbedModelDir,
    indexDir: options.regSemanticDir,
    query,
    signal: options.signal
  })
  // 语义召回同样必须服从 standard / 现行 / 强制筛选，不能借向量兜底绕过条件
  const filteredSemantic = semantic ? filterRegulationChunks(semantic, options) : []
  if (filteredSemantic.length > 0) {
    if (ranked.length > 0) {
      chunks = fuseRrf(
        [ranked.slice(0, 30), filteredSemantic],
        (chunk) =>
          regSemanticKey({
            sourceFile: chunk.sourceFile ?? '',
            pageNo: chunk.pageNo ?? 0,
            clauseId: chunk.clauseId,
            cite: chunk.cite
          })
      ).slice(0, 8)
      engineLabel = 'hybrid-keyword-vector'
    } else {
      // 关键词零命中时向量召回兜底（换说法提问靠它），与旧索引路径的行为一致
      chunks = filteredSemantic.slice(0, 8)
      engineLabel = 'vector'
    }
  }

  // 语义召回命中可能绕过了语料去重结果，按 cite 或标准号+条号回填版本冲突标记与提示，
  // 避免同条号不同 cite 写法的冲突条文被当成普通现行条文。
  const normId = (value: string | undefined): string =>
    (value ?? '').replace(/[—–]/g, '-').replace(/\s+/g, '').toLowerCase()
  const normClause = (value: string | undefined): string => normId(value).replace(/[第条]/g, '')
  chunks = chunks.map((chunk) => {
    const known =
      allChunks.find((c) => c.cite === chunk.cite) ??
      allChunks.find(
        (c) =>
          normId(c.standardNo) &&
          normClause(c.clauseId) &&
          normId(c.standardNo) === normId(chunk.standardNo) &&
          normClause(c.clauseId) === normClause(chunk.clauseId)
      )
    if (!known) return chunk
    return {
      ...chunk,
      ...(known.warningText ? { warningText: known.warningText } : {}),
      ...(known.versionConflict ? { versionConflict: true } : {})
    }
  })
  if (options.currentOnly) {
    chunks = chunks.filter(
      (chunk) => !chunk.versionConflict && !(chunk.validityStatus ?? '').includes('版本冲突')
    )
  }

  const data: RegulationToolData = {
    kind: 'regulation_chunks',
    queriesUsed: [query],
    total: chunks.length,
    retrievedChunks: chunks
  }
  if (chunks.length === 0) {
    return {
      text: `在本地规范库（${files.length} 份语料包）中未检索到与“${query}”直接匹配的条文。请补充整理好的语料包，或尝试调整检索词。`,
      data,
      chunks: []
    }
  }
  return {
    text: JSON.stringify(
      {
        engine: engineLabel,
        sourceFolder: folder,
        total: chunks.length,
        chunks: chunks.map((c) => ({
          cite: c.cite,
          standardName: c.standardName,
          standardNo: c.standardNo,
          clauseId: c.clauseId,
          ...(typeof c.pageNo === 'number' ? { pageNo: c.pageNo } : {}),
          validityStatus: c.validityStatus,
          ...(c.supersededBy ? { supersededBy: c.supersededBy } : {}),
          ...(c.warningText ? { warningText: c.warningText } : {}),
          ...(c.versionConflict ? { versionConflict: true } : {}),
          isMandatory: Boolean(c.isMandatory),
          text: c.text,
          ...(c.explanation ? { explanation: c.explanation } : {})
        }))
      },
      null,
      2
    ),
    data,
    chunks
  }
}

function normalizeCite(value: string): string {
  return value.replace(/[\s第条]/g, '').toLowerCase()
}

/** 按 cite 回查单条：直接在整理语料里精确匹配（cite 本身，或标准号-条号拼写） */
async function fetchClauseByCite(params: {
  folder: string
  cite: string
}): Promise<RegulationChunk | null> {
  const { folder, cite } = params
  const all = await loadCorpusChunks(folder)
  const target = normalizeCite(cite)
  return (
    all.find((chunk) => normalizeCite(chunk.cite) === target) ??
    all.find((chunk) => normalizeCite(`${chunk.standardNo}-${chunk.clauseId}`) === target) ??
    null
  )
}

/** 把条文所在 PDF 页渲染成 PNG，供表格/图件读取；失败返回 null，不阻断核验 */
async function renderPdfPageImage(params: {
  pdfPath: string
  pageNo: number
  outDir: string
  pythonExe: string
  signal?: AbortSignal
}): Promise<string | null> {
  if (!existsSync(params.pdfPath)) return null
  const safeName =
    params.pdfPath.split(/[\\/]/).pop()?.replace(/\.[^.]+$/, '').replace(/[<>:"/\\|?*]/g, '_') ??
    'page'
  const outPath = join(params.outDir, `${safeName}-p${params.pageNo}.png`)
  const pyCode = `
import sys, fitz
pdf, page, out = sys.argv[1], int(sys.argv[2]), sys.argv[3]
doc = fitz.open(pdf)
if page < 1 or page > len(doc):
    sys.exit(2)
pix = doc[page - 1].get_pixmap(dpi=150)
pix.save(out)
`
  try {
    mkdirSync(params.outDir, { recursive: true })
    await execFileAsync(
      params.pythonExe,
      ['-c', pyCode, params.pdfPath, String(params.pageNo), outPath],
      { timeout: 30000, encoding: 'utf8', windowsHide: true, maxBuffer: 4 * 1024 * 1024, signal: params.signal }
    )
    return existsSync(outPath) ? outPath : null
  } catch {
    return null
  }
}

export function createLocalRegulationTools(params: {
  rootDir: string
  regulationFolder?: string
  pythonExe: string
  /** 语义模型目录；与 regSemanticDir 同时存在时才启用混合检索 */
  textEmbedModelDir?: string
  /** 语义侧车索引目录（主进程按规范库目录计算） */
  regSemanticDir?: string
  recordToolData: (
    toolCallId: string,
    data: RegulationToolData | RegulationClauseVerificationData | RegulationEvidenceData
  ) => void
  tracker?: RegulationEvidenceTracker
}): DynamicStructuredTool[] {
  /** 本轮检索到过的条文（按 cite）：证据登记只认这里面的条，挡住「引用没查过的条文」 */
  const retrieved = new Map<string, RetrievedClause>()
  /** 本轮二次核验过的条文（fetch_standard_clauses）：证据登记据此给「未核验」提醒 */
  const verifiedCites = new Set<string>()
  /** 本轮提交次数：第一次有问题回 review_evidence，再次失败标记为未核实 —— 只给一轮补证 */
  let submissions = 0
  /** 本轮检索次数：区分「没检索」和「检索了但没查到」，后者可以直接空数组登记 */
  let searches = 0

  const remember = (chunks: ReadonlyArray<RegulationChunk>): void => {
    for (const c of chunks) {
      if (!c.cite) continue
      retrieved.set(c.cite, {
        cite: c.cite,
        standardName: c.standardName,
        standardNo: c.standardNo,
        clauseId: c.clauseId,
        validityStatus: c.validityStatus,
        isMandatory: Boolean(c.isMandatory),
        ...(c.supersededBy ? { supersededBy: c.supersededBy } : {}),
        ...(c.warningText ? { warningText: c.warningText } : {}),
        ...(c.versionConflict ? { versionConflict: true } : {})
      })
    }
  }

  const retrieveTool = new DynamicStructuredTool({
    name: TOOL_NAMES.RETRIEVE_REGULATION_CHUNKS,
    description:
      '本地建筑规范知识库检索：检索本地规范库目录中整理好的语料包（JSON、含 corpus-data 数据块的 HTML、Markdown）里的国标/行标/地标条文，返回可核验的规范名称、编号、条号、正文及效力状态。查询规范限值或合规依据前必须先阅读 regulation-consultation 技能再调用本工具。',
    schema: z.object({
      query: z.string().min(1).describe('检索查询语句（建议包含建筑用途、空间对象与具体指标，如“无障碍厕所 轮椅回转空间 扶手”）'),
      standard: z.string().optional().describe('限定规范编号或名称关键词（仅当用户点名规范时填写）'),
      current_only: z.boolean().optional().describe('是否只返回现行有效条文'),
      mandatory_only: z.boolean().optional().describe('是否仅过滤强制性/含强约束关键词条文')
    }),
    func: async ({ query, standard, current_only, mandatory_only }, runManager, config) => {
      searches += 1
      if (params.tracker) params.tracker.searched = true
      const callId = resolveToolCallId(runManager, config)
      const signal = (config as { signal?: AbortSignal } | undefined)?.signal

      const outcome = await searchRegulationChunks({
        folder: params.regulationFolder,
        pythonExe: params.pythonExe,
        textEmbedModelDir: params.textEmbedModelDir,
        regSemanticDir: params.regSemanticDir,
        query,
        standard,
        currentOnly: current_only,
        mandatoryOnly: mandatory_only,
        signal
      })
      params.recordToolData(callId, outcome.data)
      if (outcome.chunks.length > 0) remember(outcome.chunks)
      return outcome.text
    }
  })

  const fetchTool = new DynamicStructuredTool({
    name: TOOL_NAMES.FETCH_STANDARD_CLAUSES,
    description:
      '规范条文二次核验：按本轮检索到的 cite 回查条文正文、效力状态与替代关系，确认引用确实存在且有效。' +
      '关键结论所依赖的条文应在作答前调用一次；返回 missing 的条号不能作为已核实引用。' +
      '条文正文只指向某张表时，把 with_page_image 设为 true 取该页版面图，再用 read_file 查看图片确认表内数值。',
    schema: z.object({
      clause_keys: z
        .array(z.string().min(1))
        .min(1)
        .max(8)
        .describe('本轮 retrieve_regulation_chunks 返回过的 cite，可一次核验多条'),
      with_page_image: z
        .boolean()
        .optional()
        .describe('需要看表格/图件版面时设为 true（会渲染 PDF 页，较慢）')
    }),
    func: async ({ clause_keys, with_page_image }, runManager, config) => {
      const callId = resolveToolCallId(runManager, config)
      const signal = (config as { signal?: AbortSignal } | undefined)?.signal
      const folder = params.regulationFolder?.trim()
      if (!folder || !existsSync(folder)) {
        return '本地规范库目录尚未配置或为空，无法二次核验条文。'
      }
      const verified: Array<RegulationChunk & { found: true; pageImage?: string }> = []
      const missing: string[] = []
      for (const key of [...new Set(clause_keys)]) {
        const chunk = await fetchClauseByCite({ folder, cite: key })
        if (!chunk) {
          missing.push(key)
          continue
        }
        verifiedCites.add(key)
        const entry: RegulationChunk & { found: true; pageImage?: string } = {
          ...chunk,
          found: true
        }
        if (
          with_page_image &&
          chunk.sourcePdf &&
          typeof chunk.pageNo === 'number' &&
          chunk.pageNo > 0
        ) {
          const image = await renderPdfPageImage({
            pdfPath: chunk.sourcePdf,
            pageNo: chunk.pageNo,
            outDir: join(params.rootDir, 'renders', 'regulation'),
            pythonExe: params.pythonExe,
            signal
          })
          if (image) entry.pageImage = image
        }
        verified.push(entry)
      }
      const data: RegulationClauseVerificationData = {
        kind: 'regulation_clause_verification',
        verified,
        missing
      }
      params.recordToolData(callId, data)
      return JSON.stringify(
        {
          verified,
          missing,
          instruction:
            missing.length > 0
              ? 'missing 里的条号没有在本地语料中核验到，不能作为已核实引用；请重新检索或如实说明缺口。'
              : '条文已核验。表格数值只能来自 pageImage 实际读取，不能从正文推断。'
        },
        null,
        2
      )
    }
  })

  const evidenceTool = new DynamicStructuredTool({
    name: TOOL_NAMES.SUBMIT_REGULATION_EVIDENCE,
    description:
      '规范问答的证据登记：把本轮实际检索到、并真正用于作答的条文登记给系统，逐个子问说明用了哪几条、缺证的原因是什么。' +
      '回答任何规范问题之前必须先调用本工具；只能登记本轮 retrieve_regulation_chunks 返回过的条文（用它的 cite）。' +
      '返回 status=review_evidence 时按 issues 修正后重新提交（本轮只允许补证一次）；status=accepted 后按证据作答，unverified 只能说明缺证。',
    schema: z.object({
      question_type: z.enum(['条文精准检索', '宽泛检索', '设计检索推荐', '综合咨询']).describe('本轮问题的类型'),
      // 不设 min(1)：所有子问都查不到条文时也要能登记（每个子问写 gap_reason），
      // 否则模型只能编一条 cite 凑数才交得上
      selected_clause_keys: z.array(z.string().min(1)).describe('按优先级列出实际采用的条文 cite；全部子问都缺证时可为空'),
      coverage: z
        .array(
          z.object({
            question: z.string().min(1).describe('用户的一个子问'),
            clause_keys: z.array(z.string()).default([]).describe('回答这个子问用到的条文 cite；没有就留空并写 gap_reason'),
            gap_reason: z
              .enum(GAP_REASONS)
              .optional()
              .describe('缺证原因：no_evidence / asset_unavailable / region_unconfirmed / project_input_missing / filter_unavailable / timeout / tool_error')
          })
        )
        .min(1)
        .describe('逐个子问的覆盖情况')
    }),
    func: async ({ question_type, selected_clause_keys, coverage }, runManager, config) => {
      submissions += 1
      if (params.tracker) params.tracker.submitted = false
      const callId = resolveToolCallId(runManager, config)
      const available = [...retrieved.keys()]
      const used = [...new Set([...selected_clause_keys, ...coverage.flatMap((entry) => entry.clause_keys)])]
      const unknown = used.filter((key) => !retrieved.has(key))
      // 二次核验只是提醒，不阻断：避免条文卡在登记这一步
      const unverified = used.filter((key) => !verifiedCites.has(key))
      const covered = new Set(coverage.flatMap((entry) => entry.clause_keys))
      const uncovered = selected_clause_keys.filter((key) => !covered.has(key))
      const conflicting = used.filter((key) => {
        const clause = retrieved.get(key)
        if (!clause) return false
        return (
          Boolean(clause.versionConflict) ||
          clause.validityStatus.includes('版本冲突') ||
          clause.cite.includes('~conflict-') ||
          /同条号存在.*不一致/.test(clause.warningText ?? '')
        )
      })
      const issues: string[] = []

      if (searches === 0) {
        issues.push('本轮还没有检索过条文：先用 retrieve_regulation_chunks 检索，再登记证据。')
      }
      if (unknown.length > 0) {
        issues.push(`这些条号本轮没有检索到，不能引用：${unknown.join('、')}。可用的是：${available.join('、') || '（无）'}`)
      }
      if (conflicting.length > 0) {
        issues.push(
          `这些条文存在同条号版本冲突（正文不一致且缺少版本区分），不能登记为已核准证据：${conflicting.join('、')}。请核对原文后只引用确认无误的版本，或如实说明冲突。`
        )
      }
      if (uncovered.length > 0) {
        issues.push(`这些条没有写进任何子问的 coverage：${uncovered.join('、')}`)
      }
      coverage.forEach((entry, index) => {
        if (entry.clause_keys.length === 0 && !entry.gap_reason) {
          issues.push(`第 ${index + 1} 个子问「${entry.question}」既没有条文，也没有 gap_reason`)
        }
      })

      const evidenceData = (
        status: RegulationEvidenceData['status'],
        warns: string[]
      ): RegulationEvidenceData => ({
        kind: 'regulation_evidence',
        status,
        questionType: question_type,
        coverage: coverage.map((entry) => ({
          question: entry.question,
          ...(entry.gap_reason ? { gapReason: entry.gap_reason } : {}),
          clauses: entry.clause_keys
            .map((key) => retrieved.get(key))
            .filter((clause): clause is RetrievedClause => Boolean(clause))
            .map((clause) => ({ ...clause, verified: verifiedCites.has(clause.cite) }))
        })),
        warnings: warns,
        issues
      })

      // 只给一轮补证：再次失败时只能说明缺证，避免模型卡在登记这一步出不来
      if (issues.length > 0 && submissions === 1) {
        params.recordToolData(callId, evidenceData('review_evidence', []))
        return JSON.stringify(
          {
            status: 'review_evidence',
            issues,
            available_clause_keys: available,
            instruction: '按 issues 修正后重新提交；本轮只剩这一次补证机会，再次失败时只能说明未核实的原因。'
          },
          null,
          2
        )
      }

      const warnings = [
        ...issues,
        ...(unverified.length > 0
          ? [
              `以下条文未二次核验：${unverified.join('、')}。建议先用 fetch_standard_clauses 回查正文与效力。`
            ]
          : [])
      ]
      const status = issues.length === 0 && used.length > 0 ? 'accepted' : 'unverified'
      if (params.tracker) params.tracker.submitted = status === 'accepted'
      params.recordToolData(callId, evidenceData(status, warnings))
      return JSON.stringify(
        {
          status,
          question_type,
          evidence: coverage.map((entry) => ({
            question: entry.question,
            ...(entry.gap_reason ? { gap_reason: entry.gap_reason } : {}),
            clauses: entry.clause_keys
              .map((key) => retrieved.get(key))
              .filter((clause): clause is RetrievedClause => Boolean(clause))
              .map((clause) => ({ ...clause }))
          })),
          ...(warnings.length > 0 ? { warnings } : {}),
          instruction: status === 'unverified'
            ? '证据未核实。只说明缺少的条件或证据，不得据此作出规范结论或标注未核实条号。'
            : '按上述证据作答：每条结论句末用 <source>cite</source> 标注；有 gap_reason 的子问要如实说明没查到什么、缺什么条件，不要用记忆补限值。'
        },
        null,
        2
      )
    }
  })

  return [retrieveTool, fetchTool, evidenceTool]
}
