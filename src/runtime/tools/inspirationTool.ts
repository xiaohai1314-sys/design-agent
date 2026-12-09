import { existsSync, readFileSync } from 'node:fs'
import { isAbsolute, resolve } from 'node:path'
import { DynamicStructuredTool } from '../modelAdapter'
import { z } from 'zod'
import { resolveToolCallId } from './callId'
import type {
  InspirationHit,
  InspirationIndexRecord,
  InspirationToolData,
  WebSearchConfig
} from '@shared/protocol'
import { runWebSearch } from '@shared/webSearch'
import { getClipEngine } from './clipEngine'
import { ensureDecodableImage } from './clipImagePrep'
import { cosine, isClipModelReady } from './clipVectors'
import {
  INSPIRATION_INDEX_FILES,
  inspirationVectors,
  loadInspirationIndex,
  resolveSafeInspirationPath,
  scoreInspirationRecord,
  toInspirationHit,
  tokenizeInspirationQuery
} from './inspirationSearchCore'
import { TOOL_NAMES } from './toolNames'

const INDEX_FILES = INSPIRATION_INDEX_FILES
const MAX_HITS = 8
const TEXT_VECTOR_WEIGHT = 25
const IMAGE_VECTOR_WEIGHT = 30
const SEMANTIC_MIN_COS = 0.24
const IMAGE_MIN_COS = 0.5
const loadIndex = loadInspirationIndex
const tokenizeQuery = tokenizeInspirationQuery
const scoreRecord = scoreInspirationRecord
const toHit = toInspirationHit

export function createSearchInspirationTool(params: {
  inspirationFolder?: string
  clipModelDir?: string
  webSearchConfig?: WebSearchConfig
  /** 随包 Python：WebP/GIF 等非 JPEG/PNG 参考图转码用 */
  pythonExe?: string
  signal: AbortSignal
  recordToolData: (toolCallId: string, data: InspirationToolData) => void
}): DynamicStructuredTool {
  return new DynamicStructuredTool({
    name: TOOL_NAMES.SEARCH_INSPIRATION,
    description:
      '本地灵感/素材检索工具（任务「搜索」专用）：先检索本机灵感库中的建筑参考图与生图配方（recipe，含提示词、风格与建筑类型）及 3D 模型/贴图/HDRI 素材（asset），返回名称、风格、类型、本地文件路径与来源；支持语义检索（换个说法也能找到）与以图搜图（传 image_path 找视觉相近的参考图）。默认只查本地，不联网；本地没有结果时如实告知并询问用户是否要联网检索建筑案例站，用户同意后才以 web_fallback=true 重试。找参考图、找素材、查产品资料时优先调用本工具，不要直接凭记忆编造素材来源。' +
      '拿到结果后按 inspiration-search 技能讲给用户：hits 最多 8 条、未经二次筛选，不要说成「精选」；vectorUsed=false 时不能说「语义匹配」；webFallback 的结果要单独标出是联网补充的。',
    schema: z.object({
      query: z.string().min(1).describe('检索目标关键词或描述（如“现代独栋住宅 效果图”“木质家具 模型”）'),
      kind: z
        .enum(['recipe', 'asset'])
        .optional()
        .describe('限定结果类型：recipe=参考图/生图配方，asset=模型/贴图素材；不填则两类都查'),
      style: z.string().optional().describe('限定配方风格（如 photo / render），仅对 recipe 生效'),
      building_type: z
        .string()
        .optional()
        .describe(
          '限定建筑类型（villa_house 独栋住宅 / cityscape 城市街景 / highrise 高层 / traditional 传统古典 / futuristic 未来科幻 / commercial 商业 / public 公共 / rural 乡村），仅对 recipe 生效'
        ),
      image_path: z
        .string()
        .optional()
        .describe(
          '可选：参考图路径（绝对路径，或相对灵感库目录）。传入时按图搜图——找视觉上相近的参考图/贴图，与 query 文本混合排序；需要本地向量模型与带图像向量的索引'
        ),
      web_fallback: z
        .boolean()
        .optional()
        .describe(
          '是否同时联网检索。默认 false，只查本地；仅在用户明确同意联网后传 true。联网结果会单独标注来源，不含图片文件'
        )
    }),
    func: async ({ query, kind, style, building_type, image_path, web_fallback }, runManager, config) => {
      const callId =
        resolveToolCallId(runManager, config)

      const folder = params.inspirationFolder?.trim() ?? ''
      const records = folder ? loadIndex(folder) : null

      // ---- 向量准备（模型缺失/加载失败一律退化为纯关键词，不硬失败） ----
      const clipDir = params.clipModelDir?.trim() ?? ''
      let vectorNote: string | undefined
      let queryVec: Float32Array | null = null
      let imageVec: Float32Array | null = null
      let vectorUsed = false
      const hasVectors = Boolean(
        records?.some((rec) => {
          const vec = inspirationVectors(rec)
          return Boolean(vec.text || vec.image)
        })
      )
      if (hasVectors && records && records.length > 0 && clipDir) {
        const engine = await getClipEngine(clipDir)
        if (engine) {
          try {
            queryVec = await engine.embedText(query)
          } catch {
            queryVec = null
          }
          if (image_path) {
            const cleaned = typeof image_path === 'string' ? image_path.trim() : ''
            const candidates = cleaned
              ? isAbsolute(cleaned)
                ? [cleaned]
                : [resolve(cleaned), resolve(folder, cleaned)]
              : []
            const imgFile = candidates.find(
              (p) => existsSync(p) && Boolean(resolveSafeInspirationPath(folder, p))
            )
            if (imgFile) {
              try {
                imageVec = await engine.embedImage(
                  await ensureDecodableImage(readFileSync(imgFile), params.pythonExe)
                )
              } catch {
                imageVec = null
              }
            }
          }
          if (!queryVec && !imageVec) {
            vectorNote = '本地向量模型推理失败，本次为纯关键词检索'
          } else if (image_path && !imageVec) {
            // 以图搜图没跑起来（参考图不存在/越界/解码失败）时必须告知模型：
            // 否则它会因 vectorUsed=true（文本语义）而宣称「已按图搜到相似参考」，误导用户
            vectorNote =
              '以图搜图未生效：参考图不存在、不在灵感库目录内或无法解码，本次仅按文本语义/关键词排序'
          }
        } else if (!isClipModelReady(clipDir)) {
          vectorNote =
            '本地向量模型未下载，本次为纯关键词检索（可在「设置 → 本地规范知识库 → 本地向量模型」下载模型，启用语义检索与以图搜图）'
        } else {
          vectorNote = '本地向量模型加载失败，本次为纯关键词检索'
        }
      }

      let hits: InspirationHit[] = []
      let total = 0
      if (records && records.length > 0) {
        const tokens = tokenizeQuery(query)
        const scored: { rec: InspirationIndexRecord; score: number }[] = []
        for (const rec of records) {
          if (kind && rec.kind !== kind) continue
          if (style && rec.style !== style) continue
          if (building_type && rec.buildingType !== building_type) continue
          const kw = scoreRecord(rec, tokens, query)
          let semCos = -1
          let imgCos = -1
          const vec = inspirationVectors(rec)
          if (queryVec) {
            if (vec.text) semCos = Math.max(semCos, cosine(queryVec, vec.text))
            if (vec.image) semCos = Math.max(semCos, cosine(queryVec, vec.image))
          }
          if (imageVec && vec.image) {
            imgCos = cosine(imageVec, vec.image)
          }
          let score = kw
          if (semCos > 0) score += TEXT_VECTOR_WEIGHT * semCos
          if (imgCos > 0) score += IMAGE_VECTOR_WEIGHT * imgCos
          const included =
            kw > 0 || semCos >= SEMANTIC_MIN_COS || imgCos >= IMAGE_MIN_COS
          if (included && score > 0) {
            if (semCos > 0 || imgCos > 0) vectorUsed = true
            scored.push({ rec, score })
          }
        }
        scored.sort((a, b) => b.score - a.score)
        total = scored.length
        hits = scored.slice(0, MAX_HITS).map((x) => toHit(folder, x.rec, x.score))
      }

      // 联网检索只在用户明确同意后执行（web_fallback=true）；被禁用或失败时静默降级为纯本地结论
      let webFallbackUsed = false
      let webAttempted = false
      let webProvider: string | undefined
      let webResults: InspirationToolData['webResults']
      if (web_fallback === true && params.webSearchConfig?.enabled !== false) {
        webAttempted = true
        try {
          const web = await runWebSearch({
            config: params.webSearchConfig,
            query,
            signal: params.signal
          })
          if (web.results.length > 0) {
            webFallbackUsed = true
            webProvider = web.provider
            webResults = web.results
          }
        } catch {
          // 联网失败不阻断本地结果返回
        }
      }

      params.recordToolData(callId, {
        kind: 'search_inspiration',
        query,
        total,
        localHits: hits,
        webFallbackUsed,
        vectorUsed,
        ...(webProvider ? { webProvider } : {}),
        ...(webResults ? { webResults } : {})
      })

      if (!records) {
        const head = folder
          ? `本地灵感库尚未就绪：目录（${folder}）内没有可用的索引文件（${INDEX_FILES.join(' / ')}）。可在「设置 → 本地规范知识库」页签确认灵感/素材库目录并用「重建索引」生成，或先放入索引文件。`
          : '本地灵感库目录尚未配置。可在「设置 → 本地规范知识库」页签的「本地灵感 / 素材库目录」中指定存放索引文件的文件夹。'
        if (webFallbackUsed) {
          return `${head}\n本次按用户要求联网补充了公开资料：\n${JSON.stringify({ query, provider: webProvider, results: webResults }, null, 2)}`
        }
        return webAttempted
          ? `${head}\n本次联网检索也未取得结果，请更换关键词或提示用户先配置本地灵感库。`
          : `${head}\n请提示用户先配置本地灵感库后重试。`
      }

      if (hits.length === 0 && !webFallbackUsed) {
        const vecHint = vectorNote ? `\n（${vectorNote}）` : ''
        return webAttempted
          ? `在本地灵感库（共 ${records.length} 条索引）中未检索到与“${query}”直接匹配的灵感/素材，联网检索亦无结果。请调整检索词（可补充风格、建筑类型或材质关键词）或扩充本地库。${vecHint}`
          : `在本地灵感库（共 ${records.length} 条索引）中未检索到与“${query}”直接匹配的灵感/素材。请调整检索词（可补充风格、建筑类型或材质关键词）或扩充本地库；如需外部案例，先询问用户是否要联网检索 ArchDaily / 谷德 / 有方，用户同意后再以 web_fallback=true 重试。${vecHint}`
      }

      return JSON.stringify(
        {
          query,
          libraryFolder: folder,
          indexTotal: records.length,
          localTotal: total,
          vectorUsed,
          ...(vectorNote ? { vectorNote } : {}),
          hits: hits.map((h) => ({
            kind: h.kind,
            title: h.title,
            ...(h.style ? { style: h.style } : {}),
            ...(h.buildingType ? { buildingType: h.buildingType } : {}),
            ...(h.prompt ? { prompt: h.prompt } : {}),
            ...(h.filePath ? { filePath: h.filePath } : {}),
            ...(h.channels ? { channels: h.channels } : {}),
            ...(h.resolutions ? { resolutions: h.resolutions } : {}),
            ...(h.sourceUrl ? { sourceUrl: h.sourceUrl } : {}),
            source: h.source,
            tags: h.tags
          })),
          ...(webFallbackUsed
            ? { webFallback: { provider: webProvider, results: webResults } }
            : {})
        },
        null,
        2
      )
    }
  })
}
