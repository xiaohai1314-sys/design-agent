import type { CcSwitchCandidate } from '@shared/ipc'
import type { ModelProviderProfile } from '@shared/protocol'

export function ccCandidateProfileId(uid: string): string {
  return `cc_${uid.replace(/[^a-zA-Z0-9_-]/g, '_')}`
}

export function candidateToProfile(
  c: CcSwitchCandidate,
  existingId?: string
): ModelProviderProfile {
  return {
    id: existingId ?? ccCandidateProfileId(c.uid),
    label: c.name,
    protocol: c.protocol,
    baseUrl: c.baseUrl,
    // S5：候选的真实 Key 不再经过渲染进程，只记 uid，保存时由主进程按 uid 解析
    apiKey: '',
    ccUid: c.uid,
    model: c.model,
    subagentModel: '',
    supportsThinking: true,
    enablePromptCache: c.protocol === 'anthropic',
    useResponsesApi: Boolean(c.useResponsesApi),
    ...(c.authStyle ? { authStyle: c.authStyle } : {}),
    ...(c.contextWindowTokens ? { contextWindowTokens: c.contextWindowTokens } : {}),
    maxOutputTokens: 16384
  }
}

function normalizeEndpointBase(url: string): string {
  return url.trim().replace(/\/+$/, '').replace(/\/v\d+$/i, '')
}

/**
 * 只保留「本机当前正在激活且健康」或「所属中转已在软件内配置过」的候选模型，
 * 并按 (baseUrl, model) 去重，避免历史失效中转堆满界面。
 */
export function filterActiveRecognizedCandidates(
  candidates: CcSwitchCandidate[],
  profiles: ModelProviderProfile[]
): CcSwitchCandidate[] {
  const configured = profiles.filter((p) => Boolean(p.ccUid) || Boolean(p.apiKey?.trim()))
  const configuredIds = new Set(configured.map((p) => p.id))
  const seenKeys = new Set(
    configured.map((p) => `${normalizeEndpointBase(p.baseUrl)}::${p.model.trim()}`)
  )
  // S5 之后候选不再带明文 Key，改用 uid 判断“是否已导入过”
  const configuredCcUids = new Set(
    configured.map((p) => p.ccUid).filter((uid): uid is string => Boolean(uid))
  )

  const out: CcSwitchCandidate[] = []
  for (const c of candidates) {
    if (!c.hasKey || !c.baseUrl?.trim() || !c.model?.trim()) continue
    if (c.isHealthy === false) continue

    if (!c.isCurrent && !configuredCcUids.has(c.uid)) continue

    if (configuredIds.has(ccCandidateProfileId(c.uid))) continue
    const dedupKey = `${normalizeEndpointBase(c.baseUrl)}::${c.model.trim()}`
    if (seenKeys.has(dedupKey)) continue
    seenKeys.add(dedupKey)
    out.push(c)
  }
  return out
}
