import { existsSync, readFileSync, statSync } from 'node:fs'
import { extname } from 'node:path'
import { PNG } from 'pngjs'
import jpeg from 'jpeg-js'
import { HumanMessage, SystemMessage } from '../modelAdapter'
import { DynamicStructuredTool } from '../modelAdapter'
import { z } from 'zod'
import type { ModelProviderProfile } from '@shared/protocol'
import type { ImageReviewToolData } from '@shared/imageReviewTypes'
import { createChatModel } from '../modelFactory'
import { loadProjectProfile, summarizeProfile } from '../projectProfile'
import { resolveToolCallId } from './callId'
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

type Rgba = { width: number; height: number; data: Uint8Array }

function decodeRgba(buf: Buffer, mime: string): Rgba {
  if (mime === 'image/png') {
    const png = PNG.sync.read(buf)
    return { width: png.width, height: png.height, data: png.data }
  }
  const img = jpeg.decode(buf, { useTArray: true })
  return { width: img.width, height: img.height, data: img.data }
}

function resizeNearest(src: Rgba, dstW: number, dstH: number): Rgba {
  const out = new Uint8Array(dstW * dstH * 4)
  for (let y = 0; y < dstH; y++) {
    const sy = Math.min(src.height - 1, Math.floor((y * src.height) / dstH))
    for (let x = 0; x < dstW; x++) {
      const sx = Math.min(src.width - 1, Math.floor((x * src.width) / dstW))
      const si = (sy * src.width + sx) * 4
      const di = (y * dstW + x) * 4
      out[di] = src.data[si]
      out[di + 1] = src.data[si + 1]
      out[di + 2] = src.data[si + 2]
      out[di + 3] = src.data[si + 3]
    }
  }
  return { width: dstW, height: dstH, data: out }
}

/** 超过 8MB 的成品先缩到 2048 内再转 JPEG，避免 2K/4K 图直接跳过质检。 */
function prepareImageForReview(buf: Buffer, mime: string): { buf: Buffer; mime: string } | null {
  if (buf.byteLength <= MAX_REVIEW_BYTES) return { buf, mime }
  try {
    const src = decodeRgba(buf, mime)
    let scale = Math.min(1, MAX_REVIEW_DIM / Math.max(src.width, src.height))
    for (let attempt = 0; attempt < 3; attempt++) {
      const w = Math.max(1, Math.round(src.width * scale))
      const h = Math.max(1, Math.round(src.height * scale))
      const img = w === src.width && h === src.height ? src : resizeNearest(src, w, h)
      const quality = attempt === 0 ? 72 : attempt === 1 ? 60 : 48
      const encoded = jpeg.encode(
        { data: img.data, width: img.width, height: img.height },
        quality
      )
      const out = Buffer.from(encoded.data)
      if (out.byteLength <= MAX_REVIEW_BYTES) return { buf: out, mime: 'image/jpeg' }
      scale *= 0.7
    }
  } catch {
    // 解码失败（如 webp 不在 jpeg-js/pngjs 支持范围）：保留原图交给后续判断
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
  onReviewed?: (path: string, verdict: { pass: boolean; issues: string[] }) => void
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
      const refPath = reference_image_path
        ? resolveLocalFile(params.rootDir, reference_image_path, params.allowedReadPaths, params.readOnlyRoots)
        : null
      if (refPath && !existsSync(refPath)) throw new Error(`参考图不存在：${refPath}`)
      const refMime = refPath ? MIME[extname(refPath).toLowerCase()] : undefined
      if (refPath && !refMime) throw new Error('参考图只支持 png / jpg / webp')

      const imagePath = target.replace(/\\/g, '/')
      const prepared = prepareImageForReview(readFileSync(target), mime)
      if (!prepared) {
        const reason = `图片过大（${Math.round(statSync(target).size / 1024 / 1024)}MB）且无法自动压缩，请先缩小尺寸再审查`
        params.recordToolData(callId, {
          kind: 'image_review',
          imagePath,
          reviewed: false,
          pass: null,
          issues: [],
          reason
        })
        return JSON.stringify({ pass: null, reviewed: false, reason })
      }
      const refPrepared = refPath && refMime ? prepareImageForReview(readFileSync(refPath), refMime) : null
      // 参考图只有成功编码后才回传路径，避免 toolData 声称做了双图对照而实际没传图
      const referenceImagePath =
        refPrepared && refPath ? refPath.replace(/\\/g, '/') : undefined
      const base: Omit<ImageReviewToolData, 'reviewed' | 'pass' | 'issues'> = {
        kind: 'image_review',
        imagePath,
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
      const content: unknown[] = [
        { type: 'text', text: contextParts.join('\n\n') },
        {
          type: 'image_url',
          image_url: { url: `data:${prepared.mime};base64,${prepared.buf.toString('base64')}` }
        }
      ]
      if (refPrepared) {
        content.push({
          type: 'image_url',
          image_url: { url: `data:${refPrepared.mime};base64,${refPrepared.buf.toString('base64')}` }
        })
      }

      let timer: ReturnType<typeof setTimeout> | undefined
      try {
        const model = createChatModel(params.modelProfile, { thinking: false })
        const timeout = new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('审查超时（60 秒）')), 60000)
        })
        const res = await Promise.race([
          model.invoke(
            [new SystemMessage(REVIEW_PROMPT), new HumanMessage({ content } as never)],
            { signal: params.signal }
          ),
          timeout
        ])
        const text = plainText(res.content).trim()
        const match = /\{[\s\S]*\}/.exec(text)
        if (!match) {
          const reason = '审查模型没有返回结构化结果'
          params.recordToolData(callId, { ...base, reviewed: false, pass: null, issues: [], reason })
          return JSON.stringify({ pass: null, reviewed: false, reason, raw: text.slice(0, 600) })
        }
        const parsed = JSON.parse(match[0]) as {
          pass?: boolean
          score?: number
          issues?: string[]
          prompt_fix?: string
        }
        const data: ImageReviewToolData = {
          ...base,
          reviewed: true,
          pass: parsed.pass === true,
          score: typeof parsed.score === 'number' ? parsed.score : undefined,
          issues: Array.isArray(parsed.issues) ? parsed.issues : [],
          promptFix: parsed.prompt_fix ?? ''
        }
        params.recordToolData(callId, data)
        params.onReviewed?.(imagePath, { pass: data.pass === true, issues: data.issues })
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
        const reason = `无法自动审查（当前模型可能不支持看图，或调用失败：${message}）。请用 read_file 自行查看图片，对照要求检查后再决定是否交付。`
        params.recordToolData(callId, { ...base, reviewed: false, pass: null, issues: [], reason })
        return JSON.stringify({ pass: null, reviewed: false, reason })
      } finally {
        if (timer) clearTimeout(timer)
      }
    }
  })
}
