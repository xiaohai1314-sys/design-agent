import type { ImageGenChannel } from './protocol'
import { getVideoVendorMeta } from './videoPresets'
import { getMeshVendorMeta } from './modelingPresets'

type ChannelLike = {
  baseUrl?: string
  video?: { preset?: NonNullable<ImageGenChannel['video']>['preset'] } | undefined
  meshGen?: { preset?: NonNullable<ImageGenChannel['meshGen']>['preset'] } | undefined
}

/** 预设渠道允许 UI 留空 baseUrl；回填密钥与测试时按预设默认域名判定有效源。 */
export function effectiveImageChannelBaseUrl(channel?: ChannelLike | null): string {
  if (!channel) return ''
  const explicit = channel.baseUrl?.trim()
  if (explicit) return explicit
  return (
    getVideoVendorMeta(channel.video?.preset)?.defaultBaseUrl ||
    getMeshVendorMeta(channel.meshGen?.preset)?.defaultBaseUrl ||
    ''
  )
}
