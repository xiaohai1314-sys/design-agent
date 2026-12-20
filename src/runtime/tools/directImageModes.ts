import { existsSync, readFileSync } from 'node:fs'
import { basename } from 'node:path'
import type { DirectImageProgress, ImageGenChannel, RuntimeInbound } from '@shared/protocol'
import {
  FURNITURE_VIEWS,
  anglePresetById,
  blendModeLabel,
  buildFusionPrompt,
  buildFurnitureViewPrompt,
  buildLayerSplitPrompts,
  buildModelPurifyPrompt,
  buildMultiAnglePrompt,
  buildPlanColorizePrompt,
  buildQuickRenderPrompt,
  buildStoryboardShotPrompt,
  buildStyleTransferPrompt,
  channelModeLabel,
  clampBlendOpacity,
  clampChannelStrength,
  clampStoryboardShots,
  normalizeAngles,
  normalizeBlendMode,
  normalizeChannelMode,
  planPaletteById,
  stylePresetById
} from '@shared/imageTaskPresets'
import { runImageWithChannelChain, sanitizeImageName } from './imageGenerateCore'
import type { ImageRunRequest } from './imageChannelExec'
import { upscaleImageBuffer } from './imageUpscale'
import { composeGridBuffers } from './imageCollage'
import { composeBlendBuffers, composeChannelTransferBuffers } from './imageBlend'

/**
 * 画布生成节点的运行时执行：
 * 第二批：高清放大（本地 Lanczos）、图层分解、灯光/风格迁移与风格复刻、多角度一致性、分镜拼图；
 * 可选项 6：多图融合、叠加混合（本地像素）、通道迁移（本地像素）、模型净化、一键渲染、平面填色、家具三视图。
 * 除本地模式（高清放大 / 叠加混合 / 通道迁移）外均走既有生图渠道降级链（runImageWithChannelChain）。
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
  /** 批量模式分步进度回调（主进程经 IPC 转发到画布占位卡） */
  onProgress?: (progress: DirectImageProgress) => void
}

/** 上报分步进度：回调自身异常不得影响出图主流程 */
function emitProgress(ctx: DirectImageModeContext, progress: DirectImageProgress): void {
  try {
    ctx.onProgress?.(progress)
  } catch {
    // ignore
  }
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

function requireRefImages(ctx: DirectImageModeContext, label: string, min = 2): string[] {
  const refs = refPathsOf(ctx)
  if (refs.length < min) throw new Error(`${label}需要先连入至少 ${min} 张图片`)
  for (const p of refs) {
    if (!existsSync(p)) throw new Error(`参考图不存在：${p}`)
  }
  return refs
}

function readImageFile(path: string, label: string): Buffer {
  try {
    return readFileSync(path)
  } catch (err) {
    throw new Error(`无法读取${label}：${err instanceof Error ? err.message : String(err)}`)
  }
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
  const total = 2
  emitProgress(ctx, { index: 1, total, completed: 0, label: '主体层', state: 'start' })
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
  emitProgress(ctx, { index: 1, total, completed: 1, label: '主体层', state: 'done' })
  emitProgress(ctx, { index: 2, total, completed: 1, label: '背景层', state: 'start' })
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
  emitProgress(ctx, { index: 2, total, completed: 2, label: '背景层', state: 'done' })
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
    .map((id) => anglePresetById(id))
    .filter((a): a is NonNullable<ReturnType<typeof anglePresetById>> => Boolean(a))
  const stamp = stampSuffix()
  const paths: string[] = []
  let last: ChainHit | null = null
  const labels: string[] = []
  const total = angles.length
  let completed = 0
  for (let i = 0; i < angles.length; i++) {
    ctx.signal.throwIfAborted()
    const angle = angles[i]
    emitProgress(ctx, { index: i + 1, total, completed, label: angle.label, state: 'start' })
    const prompt = buildMultiAnglePrompt(angle.id, ctx.msg.prompt)
    const hit = await runChain(ctx, {
      kind: 'edit',
      prompt,
      refPaths: [base],
      size: ctx.msg.size
    })
    ctx.signal.throwIfAborted()
    last = hit
    labels.push(angle.label)
    paths.push(
      ctx.save(hit.buf, `多角度_${angle.label}_${stamp}`, 'direct_image_multi_angle', prompt)
    )
    completed += 1
    emitProgress(ctx, { index: i + 1, total, completed, label: angle.label, state: 'done' })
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
  let completed = 0
  for (let i = 0; i < shots; i++) {
    ctx.signal.throwIfAborted()
    const label = `分镜 ${i + 1}/${shots}`
    emitProgress(ctx, { index: i + 1, total: shots, completed, label, state: 'start' })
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
    ctx.signal.throwIfAborted()
    last = hit
    bufs.push(hit.buf)
    paths.push(
      ctx.save(hit.buf, `分镜_${String(i + 1).padStart(2, '0')}_${stamp}`, 'direct_image_storyboard', prompt)
    )
    completed += 1
    emitProgress(ctx, { index: i + 1, total: shots, completed, label, state: 'done' })
  }
  if (!last) throw new Error('分镜生成未返回结果')
  const notes = [`已生成 ${paths.length} 格分镜`]
  if (ctx.msg.storyboardCollage !== false && bufs.length > 1) {
    emitProgress(ctx, { index: shots, total: shots, completed, label: '拼图', state: 'start' })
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
    emitProgress(ctx, { index: shots, total: shots, completed, label: '拼图', state: 'done' })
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

/** 多图融合：把 2 张及以上参考图的元素自然融合成一张新图 */
export async function runFusionMode(ctx: DirectImageModeContext): Promise<DirectImageModeResult> {
  const refs = requireRefImages(ctx, '多图融合', 2)
  const prompt = buildFusionPrompt({ refCount: refs.length, userPrompt: ctx.msg.prompt })
  const hit = await runChain(ctx, {
    kind: 'edit',
    prompt,
    refPaths: refs,
    size: ctx.msg.size
  })
  ctx.signal.throwIfAborted()
  const path = ctx.save(
    hit.buf,
    `多图融合_${refs.length}图_${stampSuffix()}`,
    'direct_image_fusion',
    prompt
  )
  const notes = [`已融合 ${refs.length} 张参考图`]
  if (hit.usedRefCount < refs.length) {
    notes.push(`当前渠道只接收 ${hit.usedRefCount} 张参考图，其余参考图未生效`)
  }
  return {
    paths: [path],
    channelName: hit.channel.name,
    model: hit.model,
    usedRefCount: hit.usedRefCount,
    requestedRefCount: refs.length,
    note: notes.join('；')
  }
}

/** 叠加混合：本地像素混合，第 1 张为底图，后续图片按混合模式与不透明度依次叠加 */
export async function runBlendMode(ctx: DirectImageModeContext): Promise<DirectImageModeResult> {
  const refs = requireRefImages(ctx, '叠加混合', 2)
  const mode = normalizeBlendMode(ctx.msg.blendMode)
  const opacityPct = clampBlendOpacity(ctx.msg.blendOpacity)
  const bufs = refs.map((p) => readImageFile(p, '图片'))
  const res = composeBlendBuffers(bufs, { mode, opacity: opacityPct / 100 })
  const label = blendModeLabel(mode)
  const path = ctx.save(
    res.buf,
    `叠加混合_${label}_${opacityPct}%_${stampSuffix()}`,
    'direct_image_blend',
    `叠加混合 ${label} ${opacityPct}%`
  )
  return {
    paths: [path],
    channelName: '本地像素混合',
    model: `${label} ${opacityPct}%`,
    usedRefCount: refs.length,
    requestedRefCount: refs.length,
    note: `已把 ${refs.length} 张图叠加为 ${res.width}×${res.height}（${label}，不透明度 ${opacityPct}%）`
  }
}

/** 通道迁移：本地像素处理，把第 2 张图的色彩 / 明暗 / RGB 通道迁移到底图 */
export async function runChannelTransferMode(
  ctx: DirectImageModeContext
): Promise<DirectImageModeResult> {
  const refs = requireRefImages(ctx, '通道迁移', 2)
  const mode = normalizeChannelMode(ctx.msg.channelMode)
  const strengthPct = clampChannelStrength(ctx.msg.channelStrength)
  const res = composeChannelTransferBuffers(
    readImageFile(refs[0], '底图'),
    readImageFile(refs[1], '通道源图'),
    { mode, strength: strengthPct / 100 }
  )
  const label = channelModeLabel(mode)
  const path = ctx.save(
    res.buf,
    `通道迁移_${label}_${strengthPct}%_${stampSuffix()}`,
    'direct_image_channel_transfer',
    `通道迁移 ${label} ${strengthPct}%`
  )
  const notes = [`已把第 2 张图的${label}迁移到底图，输出 ${res.width}×${res.height}（强度 ${strengthPct}%）`]
  if (refs.length > 2) notes.push('仅使用前 2 张图（底图 + 通道源）')
  return {
    paths: [path],
    channelName: '本地通道迁移',
    model: `${label} ${strengthPct}%`,
    usedRefCount: 2,
    requestedRefCount: 2,
    note: notes.join('；')
  }
}

/** 模型净化：清理模型 / 白模截图中的标注、文字、水印与杂物，保留几何与视角 */
export async function runModelPurifyMode(
  ctx: DirectImageModeContext
): Promise<DirectImageModeResult> {
  const base = requireBaseImage(ctx, '模型净化')
  const prompt = buildModelPurifyPrompt(ctx.msg.prompt)
  const hit = await runChain(ctx, {
    kind: 'edit',
    prompt,
    refPaths: [base],
    size: ctx.msg.size
  })
  ctx.signal.throwIfAborted()
  const path = ctx.save(hit.buf, `模型净化_${stampSuffix()}`, 'direct_image_model_purify', prompt)
  return {
    paths: [path],
    channelName: hit.channel.name,
    model: hit.model,
    usedRefCount: hit.usedRefCount,
    requestedRefCount: 1,
    note: '已清理标注 / 杂物并保留模型几何与视角'
  }
}

/** 一键渲染：把白模 / 线稿 / 草图渲染为写实效果图，可选灯光 / 风格预设 */
export async function runQuickRenderMode(
  ctx: DirectImageModeContext
): Promise<DirectImageModeResult> {
  const base = requireBaseImage(ctx, '一键渲染')
  const preset = stylePresetById(ctx.msg.stylePreset)
  const prompt = buildQuickRenderPrompt({ presetId: ctx.msg.stylePreset, userPrompt: ctx.msg.prompt })
  const hit = await runChain(ctx, {
    kind: 'edit',
    prompt,
    refPaths: [base],
    size: ctx.msg.size
  })
  ctx.signal.throwIfAborted()
  const label = preset?.label ?? '自定义'
  const path = ctx.save(hit.buf, `一键渲染_${label}_${stampSuffix()}`, 'direct_image_quick_render', prompt)
  return {
    paths: [path],
    channelName: hit.channel.name,
    model: hit.model,
    usedRefCount: hit.usedRefCount,
    requestedRefCount: 1,
    note: preset ? `已按「${preset.label}」渲染为写实效果图` : '已渲染为写实效果图'
  }
}

/** 平面填色：保持线稿、墙线与标注不变，为房间与家具填充配色 */
export async function runPlanColorizeMode(
  ctx: DirectImageModeContext
): Promise<DirectImageModeResult> {
  const base = requireBaseImage(ctx, '平面填色')
  const palette = planPaletteById(ctx.msg.planPalette)
  const prompt = buildPlanColorizePrompt({
    paletteId: ctx.msg.planPalette,
    userPrompt: ctx.msg.prompt
  })
  const hit = await runChain(ctx, {
    kind: 'edit',
    prompt,
    refPaths: [base],
    size: ctx.msg.size
  })
  ctx.signal.throwIfAborted()
  const label = palette?.label ?? '自动配色'
  const path = ctx.save(hit.buf, `平面填色_${label}_${stampSuffix()}`, 'direct_image_plan_colorize', prompt)
  return {
    paths: [path],
    channelName: hit.channel.name,
    model: hit.model,
    usedRefCount: hit.usedRefCount,
    requestedRefCount: 1,
    note: `已按「${label}」完成平面填色，保留原有线稿与标注`
  }
}

/**
 * 家具三视图：正 / 侧 / 俯三视图互不依赖，并行生成（耗时接近单张而非 3 倍），
 * 再自动拼成三视图版面。任一视图失败会取消其余在飞请求，避免继续等待与消耗额度。
 */
export async function runFurnitureThreeViewMode(
  ctx: DirectImageModeContext
): Promise<DirectImageModeResult> {
  const base = requireBaseImage(ctx, '家具三视图')
  const stamp = stampSuffix()
  const total = FURNITURE_VIEWS.length
  const results: Array<{ hit: ChainHit; path: string } | null> = new Array(total).fill(null)
  let completed = 0
  const progress = (index: number, label: string, state: 'start' | 'done'): void => {
    emitProgress(ctx, { index, total, completed, label, state })
  }
  const group = new AbortController()
  const onParentAbort = (): void => group.abort(ctx.signal.reason)
  if (ctx.signal.aborted) group.abort(ctx.signal.reason)
  else ctx.signal.addEventListener('abort', onParentAbort, { once: true })
  const runView = async (i: number): Promise<void> => {
    const view = FURNITURE_VIEWS[i]
    ctx.signal.throwIfAborted()
    progress(i + 1, view.label, 'start')
    const prompt = buildFurnitureViewPrompt(view.id, ctx.msg.prompt)
    const hit = await runChain(
      { ...ctx, signal: group.signal },
      {
        kind: 'edit',
        prompt,
        refPaths: [base],
        size: ctx.msg.size
      }
    )
    if (group.signal.aborted) throw group.signal.reason ?? new Error('已取消')
    const path = ctx.save(
      hit.buf,
      `三视图_${view.label}_${stamp}`,
      'direct_image_furniture_three_view',
      prompt
    )
    results[i] = { hit, path }
    completed += 1
    progress(i + 1, view.label, 'done')
  }
  try {
    await Promise.all(
      FURNITURE_VIEWS.map((_, i) =>
        runView(i).catch((err: unknown) => {
          group.abort(err)
          throw err
        })
      )
    )
  } finally {
    ctx.signal.removeEventListener('abort', onParentAbort)
  }
  const views = results.filter((r): r is { hit: ChainHit; path: string } => r !== null)
  if (views.length !== total) throw new Error('家具三视图未返回结果')
  const bufs = views.map((v) => v.hit.buf)
  const paths = views.map((v) => v.path)
  const last = views[total - 1].hit
  const notes = [`已生成 ${FURNITURE_VIEWS.map((v) => v.label).join('、')}`]
  progress(total, '拼版', 'start')
  try {
    const sheet = composeGridBuffers(bufs, { cols: 3, label: '家具三视图' })
    const sheetPath = ctx.save(
      sheet.buf,
      `家具三视图_${stamp}`,
      'direct_image_furniture_three_view_sheet',
      ctx.msg.prompt ?? '家具三视图'
    )
    paths.push(sheetPath)
    notes.push(`已拼成 ${sheet.width}×${sheet.height} 三视图版面`)
  } catch (err) {
    notes.push(`拼版跳过：${err instanceof Error ? err.message : String(err)}`)
  }
  progress(total, '拼版', 'done')
  return {
    paths,
    channelName: last.channel.name,
    model: last.model,
    usedRefCount: last.usedRefCount,
    requestedRefCount: 1,
    note: notes.join('；')
  }
}
