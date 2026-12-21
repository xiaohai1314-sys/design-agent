import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { ImageChannelRole, ImageGenChannel, ImageGenConfig, ModelProviderProfile } from '@shared/protocol'
import { capturePreEditSnapshot } from '@shared/fileSnapshots'
import { resolveImageGenChannels, sortChannelsForRole } from '@shared/imageChannels'
import { imageReviewSidecarPath } from '@shared/reviewWorkbench'
import { imagePathWithMagicExt } from './imageMagic'
import { channelHonorsMask, channelMaxRefImages, runImageOnChannel, type ImageRunRequest } from './imageChannelExec'
import { profileGeneratesImages } from './imageCapability'

/**
 * 生图公共函数：候选渠道解析 + 降级链 + 落盘。
 * generate_image 工具与画布 AI 节点直连出图（direct_image）共用，避免两套降级/写盘逻辑漂移。
 */

export function resolveCandidateImageChannels(params: {
  imageGenConfig?: ImageGenConfig
  modelProfile?: ModelProviderProfile
}): ImageGenChannel[] {
  const configured = resolveImageGenChannels(params.imageGenConfig)
  // 非主渠道要求字段完整；本地 ComfyUI（controlnet）允许空 baseUrl，填了 comfyWorkflow 时允许空 model
  const usable = configured.filter((c, i) => {
    if (i === 0) return true
    if (c.protocol === 'controlnet') return Boolean(c.comfyWorkflow?.trim() || c.model.trim())
    return Boolean(c.baseUrl.trim() && c.model.trim())
  })
  if (usable.length > 0) return usable
  const p = params.modelProfile
  if (p?.apiKey?.trim() && profileGeneratesImages(p)) {
    return [
      {
        id: 'chat-profile',
        name: `主对话模型（${p.label || p.model}）`,
        enabled: true,
        baseUrl: p.baseUrl || '',
        apiKey: p.apiKey,
        model: p.model || '',
        protocol: 'auto'
      }
    ]
  }
  return []
}

/** 降级链：按角色排序，用户显式指定的单次渠道置顶；全部失败才报错 */
export async function runImageWithChannelChain(params: {
  channels: ImageGenChannel[]
  req: ImageRunRequest
  signal: AbortSignal
  role?: ImageChannelRole | ImageRunRequest['kind']
  preferredChannelId?: string
  fallbackDefaultSize?: string
  /**
   * 按渠道 maxRefImages 裁剪参考图（直连图生图用）：
   * 能力不足的渠道只取前 N 张，避免多图 image[] 被 400 拒绝后整条渠道作废。
   * 工具层不走此分支（其参考图数量由工具 schema 与渠道能力共同约束）。
   */
  clampRefsToChannel?: boolean
}): Promise<{
  buf: Buffer
  bufs: Buffer[]
  channel: ImageGenChannel
  model: string
  /** 该渠道实际送出的参考图张数（小于请求数即发生了能力降级） */
  usedRefCount: number
}> {
  const roleOrdered = sortChannelsForRole(params.channels, (params.role ?? params.req.kind) as never)
  const preferred = params.preferredChannelId
    ? roleOrdered.find((c) => c.id === params.preferredChannelId)
    : undefined
  // 用户显式指定的单次渠道始终置顶（明确意图优先，即便其参考图能力不足）
  const head = preferred ? [preferred] : []
  const body = preferred ? roleOrdered.filter((c) => c.id !== preferred.id) : roleOrdered
  // 局部重绘：优先把能真正用上 mask 的渠道排前面（chat/ark/comfy 会忽略 mask，等于整图重绘）
  const orderByMask = (list: ImageGenChannel[]): ImageGenChannel[] =>
    params.req.maskBuf !== undefined
      ? [...list.filter(channelHonorsMask), ...list.filter((c) => !channelHonorsMask(c))]
      : list
  // 多参考图：先走「能一次吃下全部参考图」的渠道，避免首选渠道裁成 1 张导致参考信息丢失；
  // 能力不足的渠道仍留在队尾兜底（届时按 maxRefImages 裁剪）
  const refCount = params.req.refPaths?.length ?? 0
  const ordered =
    refCount >= 2
      ? [
          ...head,
          ...orderByMask(body.filter((c) => channelMaxRefImages(c) >= refCount)),
          ...orderByMask(body.filter((c) => channelMaxRefImages(c) < refCount))
        ]
      : [...head, ...orderByMask(body)]
  const failures: string[] = []
  for (const channel of ordered) {
    try {
      const refs = params.req.refPaths
      const clampedRefs =
        params.clampRefsToChannel && refs && refs.length > 1
          ? refs.slice(0, Math.max(1, channelMaxRefImages(channel)))
          : refs
      // 按渠道实际可用参考图张数改写提示词（多图提示词在单图兜底渠道回落时不再引用「图2」）
      const prompt = params.req.promptByRefCount
        ? params.req.promptByRefCount(clampedRefs?.length ?? 0)
        : params.req.prompt
      const req: ImageRunRequest =
        clampedRefs !== refs || prompt !== params.req.prompt
          ? {
              ...params.req,
              prompt,
              ...(clampedRefs !== refs ? { refPaths: clampedRefs } : {})
            }
          : params.req
      const hit = await runImageOnChannel({
        channel,
        req,
        signal: params.signal,
        fallbackDefaultSize: params.fallbackDefaultSize
      })
      return {
        buf: hit.buf,
        bufs: hit.bufs,
        channel,
        model: hit.model,
        usedRefCount: hit.usedRefCount
      }
    } catch (err) {
      if (params.signal.aborted) throw err
      failures.push(`${channel.name}：${err instanceof Error ? err.message : String(err)}`)
    }
  }
  throw new Error(
    `已依次尝试全部 ${ordered.length} 个生图渠道仍未出图（${failures.join('；')}）。请直接停下并如实告知用户检查或切换生图渠道，严禁用相同参数重试或改用 Python 编写三维模型/软渲染器代替。`
  )
}

export function sanitizeImageName(name: string | undefined): string {
  return (name || `render_${Date.now()}`).replace(/[<>:"/\\|?*]/g, '_').replace(/\.png$/i, '')
}

/**
 * 覆盖同名效果图后，旧图的 AI 审图 sidecar 必须一起失效。
 * 否则工作台会把旧图的审查结论显示在新图旁边，用户会以为新图已经审过。
 */
export function clearImageReviewSidecar(imagePath: string): void {
  try {
    rmSync(imageReviewSidecarPath(imagePath), { force: true })
  } catch (err) {
    throw new Error(`新图已写入，但旧审图记录清理失败：${err instanceof Error ? err.message : String(err)}`)
  }
}

/** 批量写盘到 renders/：首张用原名，其余加 _N；按魔数纠正扩展名，覆盖前留快照 */
export function saveRenderedImages(params: {
  rootDir: string
  safeName: string
  bufs: Buffer[]
  prompt: string
  sourceTool: string
  onImageWritten?: (path: string) => void
}): string[] {
  return params.bufs.map((buf, index) => {
    const target = join(
      params.rootDir,
      'renders',
      index === 0 ? `${params.safeName}.png` : `${params.safeName}_${index + 1}.png`
    )
    const finalPath = imagePathWithMagicExt(target, buf)
    if (existsSync(finalPath)) {
      capturePreEditSnapshot({
        targetPath: finalPath,
        rootDir: params.rootDir,
        sourceTool: params.sourceTool as never,
        summary: params.prompt.slice(0, 80)
      })
    }
    mkdirSync(dirname(finalPath), { recursive: true })
    writeFileSync(finalPath, buf)
    clearImageReviewSidecar(finalPath)
    params.onImageWritten?.(finalPath)
    return finalPath
  })
}
