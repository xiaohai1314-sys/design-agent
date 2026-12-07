import type {
  ImageChannelProtocol,
  ImageChannelTestLevel,
  ImageGenChannel
} from './protocol'
import { sameOrigin } from './urlOrigin'
import { getVideoVendorMeta } from './videoPresets'
import { getMeshVendorMeta } from './modelingPresets'

const ARK_DEFAULT_BASE_URL = 'https://ark.cn-beijing.volces.com/api/v3'
const COMFY_DEFAULT_BASE_URL = 'http://127.0.0.1:8188'
const OPENAI_DEFAULT_BASE_URL = 'https://api.openai.com/v1'

type ChannelLike = Pick<ImageGenChannel, 'baseUrl'> & {
  protocol?: ImageChannelProtocol
  video?: { enabled?: boolean; preset?: NonNullable<ImageGenChannel['video']>['preset'] } | undefined
  meshGen?: { enabled?: boolean; preset?: NonNullable<ImageGenChannel['meshGen']>['preset'] } | undefined
}

function imageProtocolBaseUrl(protocol?: ImageChannelProtocol): string {
  if (protocol === 'ark') return ARK_DEFAULT_BASE_URL
  if (protocol === 'controlnet') return COMFY_DEFAULT_BASE_URL
  return OPENAI_DEFAULT_BASE_URL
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
  if (level === 'save' || level === 'probe' || level === 'generate') {
    // 生图协议空 baseUrl 时实际会回落到这些默认域名；同源判定必须按同一口径。
    return imageProtocolBaseUrl(channel.protocol)
  }
  return ''
}

/** 保存时逐一校验主生图与各启用子协议的源，任一变化都要清占位 Key 防跨服务串发。 */
export function imageChannelSourceChanged(
  next: ChannelLike | null | undefined,
  current: ChannelLike | null | undefined
): boolean {
  const levels: Array<ImageChannelTestLevel | 'save'> = [
    'save',
    'video',
    'mesh',
    'probe',
    'generate'
  ]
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
    return level === 'video' || level === 'mesh'
      ? true
      : !next?.baseUrl?.trim() && !current?.baseUrl?.trim()
  }
  return sameOrigin(a, b)
}
