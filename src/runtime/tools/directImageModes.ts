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

/** 批量并行模式默认并发上限：兼顾速度与中转渠道并发限流（避免瞬间 429） */
export const BATCH_IMAGE_CONCURRENCY = 2

/** 有限并发执行器：最多同时跑 limit 个任务，任一 worker 抛错时冒泡（调用方自行决定容错或中止） */
export async function runWithConcurrency<T>(
  items: readonly T[],
  limit: number,
  worker: (item: T, index: number) => Promise<void>
): Promise<void> {
  if (items.length === 0) return
  const max = Math.max(1, Math.min(Math.floor(limit), items.length))
  let next = 0
  const workers = Array.from({ length: max }, async () => {
    while (next < items.length) {
      const idx = next++
      await worker(items[idx], idx)
    }
  })
  await Promise.all(workers)
}

interface BatchStepFailure {
  label: string
  reason: string
  err: unknown
}

function isAbortError(err: unknown, signal: AbortSignal): boolean {
  if (signal.aborted) return true
  return err instanceof Error && err.name === 'AbortError'
}

function errorReason(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err)
  return msg.trim().slice(0, 80) || '未知错误'
}

function formatFailureSummary(failures: BatchStepFailure[], succeededCount: number): string {
  const detail = failures.map((f) => `${f.label}（${f.reason}）`).join('、')
  return `失败 ${failures.length} 项：${detail}，其余 ${succeededCount} 张已保留`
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

/** 图层分解：拆成主体层与背景层两张图，便于分别做局部修改（单项失败时保留已成功图层） */
export async function runLayerSplitMode(ctx: DirectImageModeContext): Promise<DirectImageModeResult> {
  const base = requireBaseImage(ctx, '图层分解')
  const prompts = buildLayerSplitPrompts(ctx.msg.prompt)
  const stamp = stampSuffix()
  const steps = [
    { label: '主体层', prompt: prompts.subject, name: `图层_主体_${stamp}` },
    { label: '背景层', prompt: prompts.background, name: `图层_背景_${stamp}` }
  ]
  const total = steps.length
  const results: Array<{ hit: ChainHit; path: string; label: string } | null> =
    new Array(total).fill(null)
  const failures: BatchStepFailure[] = []
  let completed = 0
  const runStep = async (i: number): Promise<void> => {
    ctx.signal.throwIfAborted()
    const step = steps[i]
    emitProgress(ctx, { index: i + 1, total, completed, label: step.label, state: 'start' })
    try {
      const hit = await runChain(ctx, {
        kind: 'edit',
        prompt: step.prompt,
        refPaths: [base],
        size: ctx.msg.size
      })
      ctx.signal.throwIfAborted()
      results[i] = {
        hit,
        label: step.label,
        path: ctx.save(hit.buf, step.name, 'direct_image_layer_split', step.prompt)
      }
      completed += 1
      emitProgress(ctx, { index: i + 1, total, completed, label: step.label, state: 'done' })
    } catch (err) {
      if (isAbortError(err, ctx.signal)) throw err
      failures.push({ label: step.label, reason: errorReason(err), err })
      emitProgress(ctx, { index: i + 1, total, completed, label: step.label, state: 'error' })
    }
  }
  // 主体层与背景层互不依赖：有限并发（2）并行，结果按原始序号落位
  await runWithConcurrency(
    steps.map((_, i) => i),
    BATCH_IMAGE_CONCURRENCY,
    runStep
  )
  ctx.signal.throwIfAborted()
  const doneSteps = results.filter((r): r is NonNullable<typeof r> => r !== null)
  if (doneSteps.length === 0) throw failures[0]?.err ?? new Error('图层分解未返回结果')
  const last = doneSteps[doneSteps.length - 1].hit
  const paths = doneSteps.map((r) => r.path)
  const labels = doneSteps.map((r) => r.label)
  const note =
    failures.length === 0
      ? '已拆分为主体层与背景层；可对单层做局部修改后再合成'
      : `已生成${labels.join('、')}；${formatFailureSummary(failures, paths.length)}`
  return {
    paths,
    channelName: last.channel.name,
    model: last.model,
    usedRefCount: Math.min(...doneSteps.map((r) => r.hit.usedRefCount)),
    requestedRefCount: 1,
    note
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
    size: ctx.msg.size,
    // 双图风格复刻被单图渠道裁掉风格参考图时，若有预设或提示词则切回单图风格迁移措辞
    ...(styleRef && (preset || user)
      ? {
          promptByRefCount: (n: number) =>
            buildStyleTransferPrompt({
              presetId: ctx.msg.stylePreset,
              userPrompt: user,
              hasStyleRef: n >= 2
            })
        }
      : {})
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

/** 多角度一致性：同一底图依次生成多个机位，保持空间、材质与灯光一致（单项失败时保留已成功视角） */
export async function runMultiAngleMode(ctx: DirectImageModeContext): Promise<DirectImageModeResult> {
  const base = requireBaseImage(ctx, '多角度')
  const angles = normalizeAngles(ctx.msg.angles)
    .map((id) => anglePresetById(id))
    .filter((a): a is NonNullable<ReturnType<typeof anglePresetById>> => Boolean(a))
  const stamp = stampSuffix()
  const total = angles.length
  const results: Array<{ hit: ChainHit; path: string; label: string } | null> =
    new Array(total).fill(null)
  const failures: BatchStepFailure[] = []
  let completed = 0
  const runAngle = async (i: number): Promise<void> => {
    ctx.signal.throwIfAborted()
    const angle = angles[i]
    emitProgress(ctx, { index: i + 1, total, completed, label: angle.label, state: 'start' })
    const prompt = buildMultiAnglePrompt(angle.id, ctx.msg.prompt)
    try {
      const hit = await runChain(ctx, {
        kind: 'edit',
        prompt,
        refPaths: [base],
        size: ctx.msg.size
      })
      ctx.signal.throwIfAborted()
      results[i] = {
        hit,
        label: angle.label,
        path: ctx.save(hit.buf, `多角度_${angle.label}_${stamp}`, 'direct_image_multi_angle', prompt)
      }
      completed += 1
      emitProgress(ctx, { index: i + 1, total, completed, label: angle.label, state: 'done' })
    } catch (err) {
      if (isAbortError(err, ctx.signal)) throw err
      failures.push({ label: angle.label, reason: errorReason(err), err })
      emitProgress(ctx, { index: i + 1, total, completed, label: angle.label, state: 'error' })
    }
  }
  // 各机位互不依赖：有限并发（2）并行，结果按所选机位原始顺序落位
  await runWithConcurrency(
    angles.map((_, i) => i),
    BATCH_IMAGE_CONCURRENCY,
    runAngle
  )
  ctx.signal.throwIfAborted()
  const views = results.filter((r): r is NonNullable<typeof r> => r !== null)
  if (views.length === 0) {
    if (failures.length > 0) throw failures[0].err
    throw new Error('未选择有效的视角，请至少勾选一个角度')
  }
  const last = views[views.length - 1].hit
  const paths = views.map((v) => v.path)
  const labels = views.map((v) => v.label)
  const notes = [`已生成 ${paths.length} 个视角：${labels.join('、')}`]
  if (failures.length > 0) notes.push(formatFailureSummary(failures, paths.length))
  return {
    paths,
    channelName: last.channel.name,
    model: last.model,
    usedRefCount: last.usedRefCount,
    requestedRefCount: 1,
    note: notes.join('；')
  }
}

/** 分镜 / 拼图：按故事或逐行分镜生成多格分镜，并自动拼成一张网格图（单格失败时保留其余分镜） */
export async function runStoryboardMode(ctx: DirectImageModeContext): Promise<DirectImageModeResult> {
  const overall = (ctx.msg.prompt ?? '').trim()
  if (!overall) throw new Error('请填写分镜故事或逐行分镜描述')
  const refs = refPathsOf(ctx)
  const missing = refs.find((p) => !existsSync(p))
  if (missing) throw new Error(`参考图不存在：${missing}`)
  const shots = clampStoryboardShots(ctx.msg.storyboardShots)
  const stamp = stampSuffix()
  const results: Array<{ hit: ChainHit; path: string; buf: Buffer; label: string } | null> =
    new Array(shots).fill(null)
  const failures: BatchStepFailure[] = []
  let completed = 0
  const runShot = async (i: number): Promise<void> => {
    ctx.signal.throwIfAborted()
    const label = `分镜 ${i + 1}/${shots}`
    emitProgress(ctx, { index: i + 1, total: shots, completed, label, state: 'start' })
    const prompt = buildStoryboardShotPrompt({
      overall,
      shotIndex: i,
      shots,
      hasRef: refs.length > 0
    })
    try {
      const hit = await runChain(ctx, {
        kind: refs.length > 0 ? 'edit' : 'generate',
        prompt,
        refPaths: refs.length > 0 ? refs : undefined,
        size: ctx.msg.size
      })
      ctx.signal.throwIfAborted()
      results[i] = {
        hit,
        buf: hit.buf,
        label,
        path: ctx.save(
          hit.buf,
          `分镜_${String(i + 1).padStart(2, '0')}_${stamp}`,
          'direct_image_storyboard',
          prompt
        )
      }
      completed += 1
      emitProgress(ctx, { index: i + 1, total: shots, completed, label, state: 'done' })
    } catch (err) {
      if (isAbortError(err, ctx.signal)) throw err
      failures.push({ label, reason: errorReason(err), err })
      emitProgress(ctx, { index: i + 1, total: shots, completed, label, state: 'error' })
    }
  }
  // 各格分镜互不依赖：有限并发（2）并行，结果与拼图按原始分镜顺序排列
  await runWithConcurrency(
    Array.from({ length: shots }, (_, i) => i),
    BATCH_IMAGE_CONCURRENCY,
    runShot
  )
  ctx.signal.throwIfAborted()
  const doneShots = results.filter((r): r is NonNullable<typeof r> => r !== null)
  if (doneShots.length === 0) throw failures[0]?.err ?? new Error('分镜生成未返回结果')
  const bufs = doneShots.map((r) => r.buf)
  const paths = doneShots.map((r) => r.path)
  const last = doneShots[doneShots.length - 1].hit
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
      // 总览拼图置顶在 paths[0]，画布落位时占据左上首格便于一眼预览全局
      paths.unshift(collagePath)
      notes.push(`已拼成 ${grid.width}×${grid.height} 拼图`)
    } catch (err) {
      notes.push(`拼图跳过：${err instanceof Error ? err.message : String(err)}`)
    }
    emitProgress(ctx, { index: shots, total: shots, completed, label: '拼图', state: 'done' })
  }
  if (failures.length > 0) notes.push(formatFailureSummary(failures, bufs.length))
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
    size: ctx.msg.size,
    // 渠道吃不下全部参考图时按实际送出张数改写提示词（如 4 图裁成 2 图 → 「图1至图2」）
    promptByRefCount: (n: number) =>
      buildFusionPrompt({ refCount: n, userPrompt: ctx.msg.prompt })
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
  const notes = [
    mode === 'reinhard'
      ? `已按第 2 张图的全局色调匹配底图（Reinhard 均值/方差），输出 ${res.width}×${res.height}（强度 ${strengthPct}%）`
      : `已把第 2 张图的${label}迁移到底图，输出 ${res.width}×${res.height}（强度 ${strengthPct}%）`
  ]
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
 * 家具三视图：
 * - 两步高一致模式（threeViewConsistent=true）：先生成正视图，再把 [原图, 正视图] 并行送给侧视与俯视，
 *   显著提升三视图高度/宽度/材质一致性（耗时与 2 并发并行几乎相同；单参考图渠道自动回落单图）。
 * - 单步并行模式（默认/关闭开关）：三视图经有限并发池（默认并发 2）并行生成。
 * 单项失败保留其余已成图，用户主动停止时取消全部在飞请求。
 */
export async function runFurnitureThreeViewMode(
  ctx: DirectImageModeContext
): Promise<DirectImageModeResult> {
  const base = requireBaseImage(ctx, '家具三视图')
  const stamp = stampSuffix()
  const total = FURNITURE_VIEWS.length
  const twoStep = ctx.msg.threeViewConsistent === true
  const results: Array<{ hit: ChainHit; path: string; label: string; requestedRefs: number } | null> =
    new Array(total).fill(null)
  const failures: BatchStepFailure[] = []
  let completed = 0
  const progress = (index: number, label: string, state: 'start' | 'done' | 'error'): void => {
    emitProgress(ctx, { index, total, completed, label, state })
  }
  const group = new AbortController()
  const onParentAbort = (): void => group.abort(ctx.signal.reason)
  if (ctx.signal.aborted) group.abort(ctx.signal.reason)
  else ctx.signal.addEventListener('abort', onParentAbort, { once: true })
  const runView = async (i: number, refPaths: string[], alignFront = false): Promise<void> => {
    const view = FURNITURE_VIEWS[i]
    if (group.signal.aborted) throw group.signal.reason ?? new Error('已取消')
    progress(i + 1, view.label, 'start')
    const prompt = buildFurnitureViewPrompt(view.id, ctx.msg.prompt, alignFront)
    try {
      const hit = await runChain(
        { ...ctx, signal: group.signal },
        {
          kind: 'edit',
          prompt,
          refPaths,
          size: ctx.msg.size,
          // 渠道只能吃 1 张参考图时同步改写提示词，避免仍要求对照不存在的「图2」
          ...(alignFront
            ? {
                promptByRefCount: (n: number) =>
                  buildFurnitureViewPrompt(view.id, ctx.msg.prompt, n >= 2)
              }
            : {})
        }
      )
      if (group.signal.aborted) throw group.signal.reason ?? new Error('已取消')
      const path = ctx.save(
        hit.buf,
        `三视图_${view.label}_${stamp}`,
        'direct_image_furniture_three_view',
        prompt
      )
      results[i] = { hit, path, label: view.label, requestedRefs: refPaths.length }
      completed += 1
      progress(i + 1, view.label, 'done')
    } catch (err) {
      if (isAbortError(err, group.signal)) throw err
      failures.push({ label: view.label, reason: errorReason(err), err })
      progress(i + 1, view.label, 'error')
    }
  }
  let usedFrontAsRef = false
  try {
    if (twoStep) {
      await runView(0, [base], false)
      const frontPath = results[0]?.path
      const step2Refs = frontPath ? [base, frontPath] : [base]
      usedFrontAsRef = Boolean(frontPath)
      await runWithConcurrency([1, 2], BATCH_IMAGE_CONCURRENCY, (i) =>
        runView(i, step2Refs, usedFrontAsRef)
      )
    } else {
      await runWithConcurrency(
        FURNITURE_VIEWS.map((_, i) => i),
        BATCH_IMAGE_CONCURRENCY,
        (i) => runView(i, [base], false)
      )
    }
  } finally {
    ctx.signal.removeEventListener('abort', onParentAbort)
  }
  ctx.signal.throwIfAborted()
  const views = results.filter(
    (r): r is { hit: ChainHit; path: string; label: string; requestedRefs: number } => r !== null
  )
  if (views.length === 0) throw failures[0]?.err ?? new Error('家具三视图未返回结果')
  const bufs = views.map((v) => v.hit.buf)
  const paths = views.map((v) => v.path)
  const last = views[views.length - 1].hit
  const notes = [`已生成 ${views.map((v) => v.label).join('、')}`]
  const step2Views = views.filter((v) => v.requestedRefs >= 2)
  const step2Fallback = step2Views.some((v) => v.hit.usedRefCount < v.requestedRefs)
  if (usedFrontAsRef && step2Views.length > 0) {
    notes.push(
      step2Fallback
        ? '两步一致模式：当前渠道只接收 1 张参考图，侧/俯视图已自动回落单图参考'
        : '两步高一致模式（侧/俯视已参照正视图对齐）'
    )
  }
  if (bufs.length > 1) {
    progress(total, '拼版', 'start')
    try {
      const sheet = composeGridBuffers(bufs, { cols: bufs.length, label: '家具三视图' })
      const sheetPath = ctx.save(
        sheet.buf,
        `家具三视图_${stamp}`,
        'direct_image_furniture_three_view_sheet',
        ctx.msg.prompt ?? '家具三视图'
      )
      // 三视图总览版面置顶在 paths[0]，画布落位时占据左上首格
      paths.unshift(sheetPath)
      notes.push(`已拼成 ${sheet.width}×${sheet.height} 三视图版面`)
    } catch (err) {
      notes.push(`拼版跳过：${err instanceof Error ? err.message : String(err)}`)
    }
    progress(total, '拼版', 'done')
  }
  if (failures.length > 0) notes.push(formatFailureSummary(failures, views.length))
  const requestedRefCount = usedFrontAsRef && step2Views.length > 0 ? 2 : 1
  const usedRefCount =
    requestedRefCount >= 2
      ? Math.min(...step2Views.map((v) => v.hit.usedRefCount))
      : Math.min(...views.map((v) => v.hit.usedRefCount))
  return {
    paths,
    channelName: last.channel.name,
    model: last.model,
    usedRefCount,
    requestedRefCount,
    note: notes.join('；')
  }
}
