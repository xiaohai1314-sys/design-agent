import { normalizeGenerateMode } from '@shared/imageTaskPresets'
import type { DirectImageProgress } from '@shared/protocol'
import {
  resolveCandidateImageChannels,
  runImageWithChannelChain,
  sanitizeImageName,
  saveRenderedImages
} from './tools/imageGenerateCore'
import {
  runBlendMode,
  runChannelTransferMode,
  runFurnitureThreeViewMode,
  runFusionMode,
  runLayerSplitMode,
  runModelPurifyMode,
  runMultiAngleMode,
  runPlanColorizeMode,
  runQuickRenderMode,
  runStoryboardMode,
  runStyleTransferMode,
  runUpscaleMode,
  type DirectImageModeResult,
  type DirectImageMsg
} from './tools/directImageModes'

/** 进行中的直连出图：requestId → 取消控制器 */
export const directImageJobs = new Map<string, AbortController>()

/**
 * 画布 AI 节点直连出图：不经自然语言 Agent，直接走生图公共函数。
 * 审批由主进程按当前权限模式在发起前完成，这里只负责出图与落盘。
 * 生成节点按 mode 分派：本地模式（高清放大 / 叠加混合 / 通道迁移）不调用生图渠道；
 * 其余模式（第二批 + 可选项 6）共用同一套渠道降级链与落盘口径。
 */
export async function runDirectImage(
  msg: DirectImageMsg,
  signal: AbortSignal,
  onProgress?: (progress: DirectImageProgress) => void
): Promise<DirectImageModeResult> {
  const save = (buf: Buffer, safeName: string, sourceTool: string, prompt: string): string =>
    saveRenderedImages({
      rootDir: msg.rootDir,
      safeName,
      bufs: [buf],
      prompt,
      sourceTool
    })[0]

  const mode = normalizeGenerateMode(msg.mode)
  // 本地像素模式：不依赖生图渠道，无渠道配置也可用
  if (mode === 'upscale') {
    return runUpscaleMode({ msg, channels: [], signal, save })
  }
  if (mode === 'blend') {
    return runBlendMode({ msg, channels: [], signal, save })
  }
  if (mode === 'channelTransfer') {
    return runChannelTransferMode({ msg, channels: [], signal, save })
  }

  const channels = resolveCandidateImageChannels({
    imageGenConfig: msg.imageGenConfig,
    modelProfile: msg.modelProfile
  })
  if (channels.length === 0) throw new Error('未配置可用的生图渠道，请在设置页添加生图渠道')
  const ctx = { msg, channels, signal, save, onProgress }

  if (mode === 'layerSplit') return runLayerSplitMode(ctx)
  if (mode === 'styleTransfer') return runStyleTransferMode(ctx)
  if (mode === 'multiAngle') return runMultiAngleMode(ctx)
  if (mode === 'storyboard') return runStoryboardMode(ctx)
  if (mode === 'fusion') return runFusionMode(ctx)
  if (mode === 'modelPurify') return runModelPurifyMode(ctx)
  if (mode === 'quickRender') return runQuickRenderMode(ctx)
  if (mode === 'planColorize') return runPlanColorizeMode(ctx)
  if (mode === 'furnitureThreeView') return runFurnitureThreeViewMode(ctx)

  // 有参考图即走图生图（与 edit_image_with_ref 同口径：kind=edit，走各渠道的改图端点/模型）
  const refPaths = (msg.refPaths ?? []).filter(Boolean)
  const isEdit = refPaths.length > 0
  const { bufs, channel, model, usedRefCount } = await runImageWithChannelChain({
    channels,
    req: {
      kind: isEdit ? 'edit' : 'generate',
      prompt: msg.prompt,
      refPaths: isEdit ? refPaths : undefined,
      size: msg.size,
      count: msg.batch,
      seed: msg.seed,
      negativePrompt: msg.negativePrompt
    },
    signal,
    preferredChannelId: msg.preferredImageChannelId,
    fallbackDefaultSize: msg.imageGenConfig?.defaultSize,
    clampRefsToChannel: true
  })
  signal.throwIfAborted()
  const paths = saveRenderedImages({
    rootDir: msg.rootDir,
    safeName: sanitizeImageName(msg.imageName ?? (isEdit ? `edit_${Date.now()}` : undefined)),
    bufs,
    prompt: msg.prompt,
    sourceTool: isEdit ? 'edit_image_with_ref' : 'generate_image'
  })
  return {
    paths,
    channelName: channel.name,
    model,
    usedRefCount,
    requestedRefCount: refPaths.length
  }
}
