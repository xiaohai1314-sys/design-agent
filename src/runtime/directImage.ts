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
): Promise<{ paths: string[]; channelName: string; model: string }> {
  const channels = resolveCandidateImageChannels({
    imageGenConfig: msg.imageGenConfig,
    modelProfile: msg.modelProfile
  })
  if (channels.length === 0) throw new Error('未配置可用的生图渠道，请在设置页添加生图渠道')
  const { bufs, channel, model } = await runImageWithChannelChain({
    channels,
    req: {
      kind: 'generate',
      prompt: msg.prompt,
      size: msg.size,
      count: msg.batch,
      seed: msg.seed,
      negativePrompt: msg.negativePrompt
    },
    signal,
    preferredChannelId: msg.preferredImageChannelId,
    fallbackDefaultSize: msg.imageGenConfig?.defaultSize
  })
  signal.throwIfAborted()
  const paths = saveRenderedImages({
    rootDir: msg.rootDir,
    safeName: sanitizeImageName(msg.imageName),
    bufs,
    prompt: msg.prompt,
    sourceTool: 'generate_image'
  })
  return { paths, channelName: channel.name, model }
}
