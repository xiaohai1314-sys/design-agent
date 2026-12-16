import { createHash } from 'node:crypto'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { extname } from 'node:path'
import { HumanMessage, SystemMessage } from '../modelAdapter'
import { DynamicStructuredTool } from '../modelAdapter'
import { z } from 'zod'
import type { ModelProviderProfile } from '@shared/protocol'
import type { ImageReviewToolData } from '@shared/imageReviewTypes'
import { createChatModel } from '../modelFactory'
import { loadProjectProfile, summarizeProfile } from '../projectProfile'
import { resolveToolCallId } from './callId'
import { compressImageUnderLimit, forceJpegUnderLimit } from './imageResize'
import { withRequestTimeout } from './imageChannelExec'
import { resolveLocalFile } from './imageTools'
import { TOOL_NAMES } from './toolNames'

const REVIEW_PROMPT = `你是室内 / 建筑效果图的审图员。对照「出图要求」和「项目档案」检查这张图，只看图上真实可见的内容，不要脑补。
重点检查：
1. 空间关系：墙、门、窗的位置与数量是否和要求一致，有没有多出或缺少的墙、门窗，透视是否明显变形。
2. 风格与材质：整体风格、主材是否符合要求；有没有出现项目档案里明确否决的材料或元素。
3. 关键物件：要求中点名的家具、灯具、陈设是否出现、尺度是否合理。
4. 画面质量：明显的畸变、穿模、文字乱码、水印、人物或物体残缺。
只返回一个 JSON 对象，不要附加其他文字：
{"pass": true/false, "score": 0-100, "issues": ["具体问题，指出画面位置"], "prompt_fix": "重出时应在提示词里补充或修改的内容（通过时留空）"}
判定标准：存在空间关系错误、出现否决项、或缺少点名的关键物件时 pass 必须为 false；只有轻微瑕疵时 pass 为 true 并把瑕疵写进 issues。`

const MIME: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp'
}

const MAX_REVIEW_BYTES = 8 * 1024 * 1024
const MAX_REVIEW_DIM = 2048

function prepareImageForReview(buf: Buffer, mime: string): { buf: Buffer; mime: string } | null {
  return compressImageUnderLimit(buf, mime, MAX_REVIEW_BYTES, MAX_REVIEW_DIM)
}

/**
 * 部分视觉模型/中转（如 GLM 报 11135）只认 JPEG，PNG 会直接回「图片无法识别」。
 * 命中这些特征时值得把图转成 JPEG 重试一次；网络超时、鉴权失败等不要重试。
 */
export function isImageNotRecognizedError(message: string): boolean {
  return /image not recognized|图片无法识别|圖片無法辨識|unsupported image|invalid image|image format|11135/i.test(
    message
  )
}

/**
 * 从模型输出里取出第一个能解析的 JSON 对象（兼容 ```json 代码块、前后夹文字、多段花括号）。
 * 取不到返回 null —— 解析失败不能被当成「模型不支持看图」。
 */
export function extractJsonObject(text: string): Record<string, unknown> | null {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(text)
  const sources = fenced ? [fenced[1], text] : [text]
  for (const src of sources) {
    for (let start = src.indexOf('{'); start !== -1; start = src.indexOf('{', start + 1)) {
      let depth = 0
      let inStr = false
      let esc = false
      for (let i = start; i < src.length; i++) {
        const ch = src[i]
        if (inStr) {
          if (esc) esc = false
          else if (ch === '\\') esc = true
          else if (ch === '"') inStr = false
          continue
        }
        if (ch === '"') inStr = true
        else if (ch === '{') depth++
        else if (ch === '}' && --depth === 0) {
          try {
            const v = JSON.parse(src.slice(start, i + 1))
            if (v && typeof v === 'object' && !Array.isArray(v)) return v as Record<string, unknown>
          } catch {
            /* 继续找下一个 { */
          }
          break
        }
      }
    }
  }
  return null
}

function plainText(content: unknown): string {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    return content
      .map((part) => (part && typeof part === 'object' && 'text' in part ? String((part as { text?: unknown }).text ?? '') : ''))
      .join('')
  }
  return String(content ?? '')
}

export interface ReviewVerdict {
  pass: boolean
  score?: number
  issues: string[]
  promptFix: string
}

/**
 * 校验模型返回的审图结果，不合格返回 null。
 * pass 必须是布尔值：模型返回 {} 或缺字段时不能当成「不通过」——那会把成图误拦成失败、白白重出。
 * score 只接受 0–100 的有限数：超出范围的是模型乱写，不能当成真实评分。
 */
export function normalizeReviewResult(obj: Record<string, unknown>): ReviewVerdict | null {
  if (typeof obj.pass !== 'boolean') return null
  const score =
    typeof obj.score === 'number' && Number.isFinite(obj.score) && obj.score >= 0 && obj.score <= 100
      ? obj.score
      : undefined
  const issues = Array.isArray(obj.issues)
    ? obj.issues.filter((item): item is string => typeof item === 'string' && item.trim() !== '')
    : []
  const promptFix = typeof obj.prompt_fix === 'string' ? obj.prompt_fix : ''
  return { pass: obj.pass, score, issues, promptFix }
}

/**
 * review_image：用视觉模型审查效果图，返回是否通过、问题清单与改提示词的建议。
 * 支持同时传参考底图做双图对照（发现图生图/局部修图的结构漂移）；>8MB 自动压缩后再审。
 * 模型不支持看图或调用失败时如实返回「无法自动审查」，不阻断交付流程。
 */
export function createImageReviewTool(params: {
  rootDir: string
  modelProfile: ModelProviderProfile
  profilePath?: string
  allowedReadPaths?: string[]
  readOnlyRoots?: string[]
  signal: AbortSignal
  recordToolData: (toolCallId: string, data: ImageReviewToolData) => void
  /** 把本轮裁决登记给 deliver 做硬闸门：未通过的图片禁止交付 */
  onReviewed?: (path: string, verdict: { pass: boolean; issues: string[] }, sha256: string) => void
}): DynamicStructuredTool {
  return new DynamicStructuredTool({
    name: TOOL_NAMES.REVIEW_IMAGE,
    description:
      '出图后的自动审查：把生成的效果图交给视觉模型，对照出图要求和项目档案（风格、主材、否决项）检查空间关系、风格材质、关键物件和画面质量，返回 {pass, score, issues, prompt_fix}。' +
      '图生图/局部修图时请一并传入 reference_image_path 做双图对照，能发现结构漂移。每张准备交付的效果图都应先调用；pass=false 时按 prompt_fix 调整提示词重出一次再审，仍不通过就如实向用户说明问题，不要把不合格的图当成品交付。',
    schema: z.object({
      image_path: z.string().min(1).describe('要审查的图片路径（工作区内，png / jpg / webp）'),
      requirements: z.string().min(1).describe('这张图的出图要求：空间、视角、风格、必须出现的物件、门窗位置等，尽量具体'),
      reference_image_path: z
        .string()
        .optional()
        .describe('可选：参考底图/上一版成图的路径；提供后同时对比两张图，重点检查结构、门窗与视角是否漂移')
    }),
    func: async ({ image_path, requirements, reference_image_path }, runManager, config) => {
      const callId = resolveToolCallId(runManager, config)
      const target = resolveLocalFile(params.rootDir, image_path, params.allowedReadPaths, params.readOnlyRoots)
      if (!existsSync(target)) throw new Error(`图片不存在：${target}`)
      const mime = MIME[extname(target).toLowerCase()]
      if (!mime) throw new Error('只支持 png / jpg / webp 图片')
      const imageStat = statSync(target)
      const imageMtimeMs = imageStat.mtimeMs
      const refPath = reference_image_path
        ? resolveLocalFile(params.rootDir, reference_image_path, params.allowedReadPaths, params.readOnlyRoots)
        : null
      if (refPath && !existsSync(refPath)) throw new Error(`参考图不存在：${refPath}`)
      const refMime = refPath ? MIME[extname(refPath).toLowerCase()] : undefined
      if (refPath && !refMime) throw new Error('参考图只支持 png / jpg / webp')

      const imagePath = target.replace(/\\/g, '/')
      const original = readFileSync(target)
      const prepared = prepareImageForReview(original, mime)
      if (!prepared) {
        const reason = `图片过大（${Math.round(imageStat.size / 1024 / 1024)}MB）且无法自动压缩，请先缩小尺寸再审查`
        params.recordToolData(callId, {
          kind: 'image_review',
          imagePath,
          imageMtimeMs,
          reviewed: false,
          pass: null,
          issues: [],
          reason
        })
        return JSON.stringify({ pass: null, reviewed: false, reason })
      }
      const refPrepared = refPath && refMime ? prepareImageForReview(readFileSync(refPath), refMime) : null
      if (refPath && !refPrepared) {
        // 要求了双图对照就不能悄悄退回单图：没有参考图，结构漂移看不出来，判「通过」等于没审
        const sizeMb = Math.round(statSync(refPath).size / 1024 / 1024)
        const reason = `参考图过大（${sizeMb}MB）且无法自动压缩，无法做双图对照；请先把参考图缩小到 8MB 以内再审查。本次没有判定`
        params.recordToolData(callId, {
          kind: 'image_review',
          imagePath,
          imageMtimeMs,
          referenceImagePath: refPath.replace(/\\/g, '/'),
          reviewed: false,
          pass: null,
          issues: [],
          reason
        })
        return JSON.stringify({ pass: null, reviewed: false, reason })
      }
      // 参考图只有成功编码后才回传路径，避免 toolData 声称做了双图对照而实际没传图
      const referenceImagePath =
        refPrepared && refPath ? refPath.replace(/\\/g, '/') : undefined
      const base: Omit<ImageReviewToolData, 'reviewed' | 'pass' | 'issues'> = {
        kind: 'image_review',
        imagePath,
        imageMtimeMs,
        ...(referenceImagePath ? { referenceImagePath } : {})
      }

      const profile = params.profilePath ? loadProjectProfile(params.profilePath) : null
      const contextParts = [
        `出图要求：\n${requirements}`,
        profile ? `项目档案：\n${summarizeProfile(profile, 1500)}` : '项目档案：无'
      ]
      if (refPrepared) {
        contextParts.push(
          '本次附带两张图：第一张是待审成图，第二张是参考底图/上一版成图。请重点对比两张图的空间结构、墙体与门窗位置、视角是否发生漂移。'
        )
      }
      const buildContent = (
        image: { buf: Buffer; mime: string },
        ref: { buf: Buffer; mime: string } | null
      ): unknown[] => {
        const content: unknown[] = [
          { type: 'text', text: contextParts.join('\n\n') },
          {
            type: 'image_url',
            image_url: { url: `data:${image.mime};base64,${image.buf.toString('base64')}` }
          }
        ]
        if (ref) {
          content.push({
            type: 'image_url',
            image_url: { url: `data:${ref.mime};base64,${ref.buf.toString('base64')}` }
          })
        }
        return content
      }

      // 每次调用单独计时：超时要真正取消底层请求，否则 60 秒后报超时、请求仍在后台占连接计费
      const invokeReview = async (content: unknown[]): Promise<string> => {
        let timer: ReturnType<typeof setTimeout> | undefined
        try {
          const model = createChatModel(params.modelProfile, { thinking: false })
          const timeout = new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new Error('审查超时（60 秒）')), 60000)
          })
          const res = await Promise.race([
            model.invoke(
              [new SystemMessage(REVIEW_PROMPT), new HumanMessage({ content } as never)],
              { signal: withRequestTimeout(params.signal, 60000) }
            ),
            timeout
          ])
          return plainText(res.content).trim()
        } finally {
          if (timer) clearTimeout(timer)
        }
      }

      let jpegRetried = false
      try {
        let text: string
        try {
          text = await invokeReview(buildContent(prepared, refPrepared))
        } catch (err) {
          if (params.signal.aborted) throw err
          const message = err instanceof Error ? err.message : String(err)
          const needsJpeg =
            prepared.mime !== 'image/jpeg' ||
            (refPrepared !== null && refPrepared.mime !== 'image/jpeg')
          if (!isImageNotRecognizedError(message) || !needsJpeg) throw err
          // 模型不认这张图的格式：整组转 JPEG 重试一次。imagePath 仍指向原图，
          // 审图结论要挂回交付的那张 PNG，而不是转换出来的临时文件。
          const jpeg = forceJpegUnderLimit(prepared.buf, prepared.mime, MAX_REVIEW_BYTES, MAX_REVIEW_DIM)
          const refJpeg = refPrepared
            ? forceJpegUnderLimit(refPrepared.buf, refPrepared.mime, MAX_REVIEW_BYTES, MAX_REVIEW_DIM)
            : null
          if (!jpeg || (refPrepared && !refJpeg)) throw err
          jpegRetried = true
          text = await invokeReview(buildContent(jpeg, refJpeg))
        }
        const obj = extractJsonObject(text)
        if (!obj) {
          const reason = '审查模型没有返回可解析的结构化结果'
          params.recordToolData(callId, { ...base, reviewed: false, pass: null, issues: [], reason })
          return JSON.stringify({ pass: null, reviewed: false, reason, raw: text.slice(0, 600) })
        }
        const verdict = normalizeReviewResult(obj)
        if (!verdict) {
          const reason = '审查模型返回的结果缺少有效的 pass 判定（格式不符合约定），没有据此拦截图片'
          params.recordToolData(callId, { ...base, reviewed: false, pass: null, issues: [], reason })
          return JSON.stringify({ pass: null, reviewed: false, reason, raw: text.slice(0, 600) })
        }
        const data: ImageReviewToolData = {
          ...base,
          reviewed: true,
          pass: verdict.pass,
          score: verdict.score,
          issues: verdict.issues,
          promptFix: verdict.promptFix
        }
        params.recordToolData(callId, data)
        params.onReviewed?.(imagePath, { pass: data.pass === true, issues: data.issues },
          createHash('sha256').update(original).digest('hex'))
        return JSON.stringify(
          {
            reviewed: true,
            image: imagePath,
            ...(referenceImagePath ? { reference: referenceImagePath } : {}),
            pass: data.pass,
            score: data.score,
            issues: data.issues,
            prompt_fix: data.promptFix ?? ''
          },
          null,
          2
        )
      } catch (err) {
        if (params.signal.aborted) throw err
        const message = err instanceof Error ? err.message : String(err)
        const hint = jpegRetried ? '已尝试把图片转成 JPEG 重试，仍失败' : '当前模型可能不支持看图，或调用失败'
        const reason = `无法自动审查（${hint}：${message}）。请用 read_file 自行查看图片，对照要求检查后再决定是否交付。`
        params.recordToolData(callId, { ...base, reviewed: false, pass: null, issues: [], reason })
        return JSON.stringify({ pass: null, reviewed: false, reason })
      }
    }
  })
}
