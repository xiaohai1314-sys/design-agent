import { existsSync, readFileSync } from 'node:fs'
import { basename } from 'node:path'
import type { ImageGenChannel, RuntimeInbound } from '@shared/protocol'
import {
  anglePresetById,
  buildLayerSplitPrompts,
  buildMultiAnglePrompt,
  buildStoryboardShotPrompt,
  buildStyleTransferPrompt,
  clampStoryboardShots,
  normalizeAngles,
  stylePresetById
} from '@shared/imageTaskPresets'
import { runImageWithChannelChain, sanitizeImageName } from './imageGenerateCore'
import type { ImageRunRequest } from './imageChannelExec'
import { upscaleImageBuffer } from './imageUpscale'
import { composeGridBuffers } from './imageCollage'

/**
 * 画布生成节点（第二批）的运行时执行：
 * 高清放大（本地 Lanczos）、图层分解、灯光/风格迁移与风格复刻、多角度一致性、分镜拼图。
 * 除高清放大外均走既有生图渠道降级链（runImageWithChannelChain），与直连出图共用一套渠道能力处理。
 */

export type DirectImageMsg = Extract<RuntimeInbound, { type: 'direct_image' }>

export interface DirectImageModeResult {
  paths: string[]
  channelName: string
  model: string
  usedRefCount: number
  requestedRefCount: number
  note?: string
}

export interface DirectImageModeContext {
  msg: DirectImageMsg
  channels: ImageGenChannel[]
  signal: AbortSignal
  /** 保存一张图片到 renders/，返回最终落盘路径（按魔数纠正扩展名） */
  save: (buf: Buffer, safeName: string, sourceTool: string, prompt: string) => string
}

interface ChainHit {
  buf: Buffer
  bufs: Buffer[]
  channel: ImageGenChannel
  model: string
  usedRefCount: number
}

async function runChain(ctx: DirectImageModeContext, req: ImageRunRequest): Promise<ChainHit> {
  return runImageWithChannelChain({
    channels: ctx.channels,
    req,
    signal: ctx.signal,
    preferredChannelId: ctx.msg.preferredImageChannelId,
    fallbackDefaultSize: ctx.msg.imageGenConfig?.defaultSize,
    clampRefsToChannel: true
  })
}

function refPathsOf(ctx: DirectImageModeContext): string[] {
  return (ctx.msg.refPaths ?? []).filter(Boolean)
}

function requireBaseImage(ctx: DirectImageModeContext, label: string): string {
  const refs = refPathsOf(ctx)
  if (refs.length === 0) throw new Error(`${label}需要先连入一张底图（参考图）`)
  const base = refs[0]
  if (!existsSync(base)) throw new Error(`底图不存在：${base}`)
  return base
}

function stampSuffix(): string {
  return new Date().toISOString().replace(/[-:T.Z]/g, '').slice(0, 14)
}

/** 高清放大：本地 Lanczos3 + 轻度锐化，不调用生图模型 */
export async function runUpscaleMode(ctx: DirectImageModeContext): Promise<DirectImageModeResult> {
  const base = requireBaseImage(ctx, '高清放大')
  const factor = ctx.msg.upscaleFactor === 4 ? 4 : 2
  let src: Buffer
  try {
    src = readFileSync(base)
  } catch (err) {
    throw new Error(`无法读取底图：${err instanceof Error ? err.message : String(err)}`)
  }
  const res = upscaleImageBuffer(src, { factor, sharpen: ctx.msg.upscaleSharpen !== false })
  const stem = sanitizeImageName(basename(base).replace(/\.[^.]+$/, '')).slice(0, 40)
  const safeName = `高清放大_${factor}x_${stem}_${stampSuffix()}`
  const path = ctx.save(res.buf, safeName, 'direct_image_upscale', `高清放大 ${factor}x`)
  const note =
    res.scale < factor - 0.001
      ? `原图较大，受 ${res.width}×${res.height} 上限限制实际放大 ${res.scale.toFixed(2)}×`
      : `已放大到 ${res.width}×${res.height}（${factor}×，本地 Lanczos + 锐化）`
  return {
    paths: [path],
    channelName: '本地高清放大',
    model: `Lanczos ${factor}x`,
    usedRefCount: 1,
    requestedRefCount: 1,
    note
  }
}

/** 图层分解：拆成主体层与背景层两张图，便于分别做局部修改 */
export async function runLayerSplitMode(ctx: DirectImageModeContext): Promise<DirectImageModeResult> {
  const base = requireBaseImage(ctx, '图层分解')
  const prompts = buildLayerSplitPrompts(ctx.msg.prompt)
  const stamp = stampSuffix()
  const subjectHit = await runChain(ctx, {
    kind: 'edit',
    prompt: prompts.subject,
    refPaths: [base],
    size: ctx.msg.size
  })
  ctx.signal.throwIfAborted()
  const subjectPath = ctx.save(
    subjectHit.buf,
    `图层_主体_${stamp}`,
    'direct_image_layer_split',
    prompts.subject
  )
  const bgHit = await runChain(ctx, {
    kind: 'edit',
    prompt: prompts.background,
    refPaths: [base],
    size: ctx.msg.size
  })
  ctx.signal.throwIfAborted()
  const bgPath = ctx.save(
    bgHit.buf,
    `图层_背景_${stamp}`,
    'direct_image_layer_split',
    prompts.background
  )
  return {
    paths: [subjectPath, bgPath],
    channelName: bgHit.channel.name,
    model: bgHit.model,
    usedRefCount: Math.min(subjectHit.usedRefCount, bgHit.usedRefCount),
    requestedRefCount: 1,
    note: '已拆分为主体层与背景层；可对单层做局部修改后再合成'
  }
}

/** 灯光/风格迁移：单图按预设调整；连入两张图时第 2 张作为风格参考（风格复刻） */
export async function runStyleTransferMode(
  ctx: DirectImageModeContext
): Promise<DirectImageModeResult> {
  const refs = refPathsOf(ctx)
  const base = requireBaseImage(ctx, '风格迁移')
  const styleRef = refs[1] && existsSync(refs[1]) ? refs[1] : undefined
  const preset = stylePresetById(ctx.msg.stylePreset)
  const user = (ctx.msg.prompt ?? '').trim()
  if (!styleRef && !preset && !user) {
    throw new Error('请选择灯光/风格预设或填写提示词；也可再连入一张风格参考图做风格复刻')
  }
  const prompt = buildStyleTransferPrompt({
    presetId: ctx.msg.stylePreset,
    userPrompt: user,
    hasStyleRef: Boolean(styleRef)
  })
  const useRefs = styleRef ? [base, styleRef] : [base]
  const hit = await runChain(ctx, {
    kind: 'edit',
    prompt,
    refPaths: useRefs,
    size: ctx.msg.size
  })
  ctx.signal.throwIfAborted()
  const label = styleRef ? '风格复刻' : preset?.label ?? '自定义'
  const path = ctx.save(hit.buf, `风格迁移_${label}_${stampSuffix()}`, 'direct_image_style_transfer', prompt)
  const notes: string[] = []
  if (styleRef && hit.usedRefCount < useRefs.length) {
    notes.push('当前渠道只接收 1 张参考图，风格参考图未生效，已按单图风格迁移处理')
  }
  return {
    paths: [path],
    channelName: hit.channel.name,
    model: hit.model,
    usedRefCount: hit.usedRefCount,
    requestedRefCount: useRefs.length,
    note: notes.length > 0 ? notes.join('；') : undefined
  }
}

/** 多角度一致性：同一底图依次生成多个机位，保持空间、材质与灯光一致 */
export async function runMultiAngleMode(ctx: DirectImageModeContext): Promise<DirectImageModeResult> {
  const base = requireBaseImage(ctx, '多角度')
  const angles = normalizeAngles(ctx.msg.angles)
  const stamp = stampSuffix()
  const paths: string[] = []
  let last: ChainHit | null = null
  const labels: string[] = []
  for (const angleId of angles) {
    ctx.signal.throwIfAborted()
    const angle = anglePresetById(angleId)
    if (!angle) continue
    const prompt = buildMultiAnglePrompt(angleId, ctx.msg.prompt)
    const hit = await runChain(ctx, {
      kind: 'edit',
      prompt,
      refPaths: [base],
      size: ctx.msg.size
    })
    last = hit
    labels.push(angle.label)
    paths.push(
      ctx.save(hit.buf, `多角度_${angle.label}_${stamp}`, 'direct_image_multi_angle', prompt)
    )
  }
  if (!last) throw new Error('未选择有效的视角，请至少勾选一个角度')
  return {
    paths,
    channelName: last.channel.name,
    model: last.model,
    usedRefCount: last.usedRefCount,
    requestedRefCount: 1,
    note: `已生成 ${paths.length} 个视角：${labels.join('、')}`
  }
}

/** 分镜 / 拼图：按故事或逐行分镜生成多格分镜，并自动拼成一张网格图 */
export async function runStoryboardMode(ctx: DirectImageModeContext): Promise<DirectImageModeResult> {
  const overall = (ctx.msg.prompt ?? '').trim()
  if (!overall) throw new Error('请填写分镜故事或逐行分镜描述')
  const refs = refPathsOf(ctx)
  const missing = refs.find((p) => !existsSync(p))
  if (missing) throw new Error(`参考图不存在：${missing}`)
  const shots = clampStoryboardShots(ctx.msg.storyboardShots)
  const stamp = stampSuffix()
  const bufs: Buffer[] = []
  const paths: string[] = []
  let last: ChainHit | null = null
  for (let i = 0; i < shots; i++) {
    ctx.signal.throwIfAborted()
    const prompt = buildStoryboardShotPrompt({
      overall,
      shotIndex: i,
      shots,
      hasRef: refs.length > 0
    })
    const hit = await runChain(ctx, {
      kind: refs.length > 0 ? 'edit' : 'generate',
      prompt,
      refPaths: refs.length > 0 ? refs : undefined,
      size: ctx.msg.size
    })
    last = hit
    bufs.push(hit.buf)
    paths.push(
      ctx.save(hit.buf, `分镜_${String(i + 1).padStart(2, '0')}_${stamp}`, 'direct_image_storyboard', prompt)
    )
  }
  if (!last) throw new Error('分镜生成未返回结果')
  const notes = [`已生成 ${paths.length} 格分镜`]
  if (ctx.msg.storyboardCollage !== false && bufs.length > 1) {
    try {
      const grid = composeGridBuffers(bufs)
      const collagePath = ctx.save(
        grid.buf,
        `分镜拼图_${stamp}_${bufs.length}格`,
        'direct_image_storyboard_collage',
        overall
      )
      paths.push(collagePath)
      notes.push(`已拼成 ${grid.width}×${grid.height} 拼图`)
    } catch (err) {
      notes.push(`拼图跳过：${err instanceof Error ? err.message : String(err)}`)
    }
  }
  return {
    paths,
    channelName: last.channel.name,
    model: last.model,
    usedRefCount: last.usedRefCount,
    requestedRefCount: refs.length,
    note: notes.join('；')
  }
}
