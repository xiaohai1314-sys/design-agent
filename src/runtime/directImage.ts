import type { RuntimeInbound } from '@shared/protocol'
import {
  resolveCandidateImageChannels,
  runImageWithChannelChain,
  sanitizeImageName,
  saveRenderedImages
} from './tools/imageGenerateCore'

/** 进行中的直连出图：requestId → 取消控制器 */
export const directImageJobs = new Map<string, AbortController>()

/**
 * 画布 AI 节点直连出图：不经自然语言 Agent，直接走生图公共函数。
 * 审批由主进程按当前权限模式在发起前完成，这里只负责出图与落盘。
 */
export async function runDirectImage(
  msg: Extract<RuntimeInbound, { type: 'direct_image' }>,
  signal: AbortSignal
): Promise<{
  paths: string[]
  channelName: string
  model: string
  usedRefCount: number
  requestedRefCount: number
}> {
  const channels = resolveCandidateImageChannels({
    imageGenConfig: msg.imageGenConfig,
    modelProfile: msg.modelProfile
  })
  if (channels.length === 0) throw new Error('未配置可用的生图渠道，请在设置页添加生图渠道')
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
