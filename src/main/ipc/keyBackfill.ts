import { sameOrigin } from '@shared/urlOrigin'

/**
 * 测活 / 拉取模型列表的 Key 回填同源判定（纯函数）。
 *
 * 可信来源有两级：已保存配置优先；候选未保存时用 CC Switch 候选自己的 baseUrl。
 * 任一级同源都放行，否则一律不回填 Key——防止渲染层拿真实 Key 请求任意地址。
 */
export function keyBackfillAllowed(input: {
  requestedBaseUrl: string
  savedBaseUrl?: string
  candidateBaseUrl?: string
  /** 仅按 ccUid 回填时要求候选地址独立同源；savedBaseUrl 同源不能替它背书。 */
  requireCandidateOrigin?: boolean
}): boolean {
  const { requestedBaseUrl, savedBaseUrl, candidateBaseUrl, requireCandidateOrigin } = input
  if (requireCandidateOrigin) {
    return Boolean(candidateBaseUrl && sameOrigin(requestedBaseUrl, candidateBaseUrl))
  }
  if (savedBaseUrl && sameOrigin(requestedBaseUrl, savedBaseUrl)) return true
  if (candidateBaseUrl && sameOrigin(requestedBaseUrl, candidateBaseUrl)) return true
  return false
}
