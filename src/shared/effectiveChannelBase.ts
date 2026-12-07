import type { ImageChannelTestLevel, ImageGenChannel } from './protocol'
import { sameOrigin } from './urlOrigin'
import { getVideoVendorMeta } from './videoPresets'
import { getMeshVendorMeta } from './modelingPresets'

type ChannelLike = Pick<ImageGenChannel, 'baseUrl'> & {
  video?: { enabled?: boolean; preset?: NonNullable<ImageGenChannel['video']>['preset'] } | undefined
  meshGen?: { enabled?: boolean; preset?: NonNullable<ImageGenChannel['meshGen']>['preset'] } | undefined
}

/** 预设渠道允许 UI 留空 baseUrl；回填密钥与测试时按本次请求实际使用的源判定。 */
export function effectiveImageChannelBaseUrl(
  channel?: ChannelLike | null,
  level: ImageChannelTestLevel | 'save' = 'save'
): string {
  if (!channel) return ''
  const explicit = channel.baseUrl?.trim()
  if (explicit) return explicit
  if (level === 'video' && channel.video?.enabled) {
    return getVideoVendorMeta(channel.video.preset)?.defaultBaseUrl || ''
  }
  if (level === 'mesh' && channel.meshGen?.enabled) {
    return getMeshVendorMeta(channel.meshGen.preset)?.defaultBaseUrl || ''
  }
  if (level === 'save') {
    return (
      (channel.video?.enabled ? getVideoVendorMeta(channel.video.preset)?.defaultBaseUrl : undefined) ||
      (channel.meshGen?.enabled ? getMeshVendorMeta(channel.meshGen.preset)?.defaultBaseUrl : undefined) ||
      ''
    )
  }
  return ''
}

/** 保存时逐一校验主生图与各启用子协议的源，任一变化都要清占位 Key 防跨服务串发。 */
export function imageChannelSourceChanged(
  next: ChannelLike | null | undefined,
  current: ChannelLike | null | undefined
): boolean {
  if (!sameEffectiveBase(next, current, 'save')) return true
  const levels: Array<ImageChannelTestLevel | 'save'> = ['video', 'mesh']
  for (const level of levels) {
    if (!sameEffectiveBase(next, current, level)) return true
  }
  return false
}

function sameEffectiveBase(
  next: ChannelLike | null | undefined,
  current: ChannelLike | null | undefined,
  level: ImageChannelTestLevel | 'save'
): boolean {
  const a = effectiveImageChannelBaseUrl(next, level)
  const b = effectiveImageChannelBaseUrl(current, level)
  if (!a && !b) {
    return level === 'save'
      ? !next?.baseUrl?.trim() && !current?.baseUrl?.trim()
      : true
  }
  return sameOrigin(a, b)
}
