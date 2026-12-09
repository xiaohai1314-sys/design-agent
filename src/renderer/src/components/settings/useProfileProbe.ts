import type { Dispatch, SetStateAction } from 'react'
import type { ModelSettingsState } from '@shared/ipc'
import type { ModelProviderProfile } from '@shared/protocol'
import type { ProbeResultState } from './types'

/**
 * 当前对话配置的连通性与看图能力实测，以及字段回写。
 * 从 ModelSettingsModal.tsx 抽出，控制其 800 行通用兜底线（ADR #13）。
 */
export function useProfileProbe(params: {
  current: ModelProviderProfile | undefined
  draft: ModelSettingsState | null
  setDraft: Dispatch<SetStateAction<ModelSettingsState | null>>
  setProfileProbe: (v: ProbeResultState | null) => void
  setVisionProbe: (v: ProbeResultState | null) => void
}) {
  const { current, draft, setDraft, setProfileProbe, setVisionProbe } = params

  const updateCurrent = (patch: Partial<ModelProviderProfile>): void => {
    if (!current || !draft) return
    setDraft({
      ...draft,
      profiles: draft.profiles.map((p) => (p.id === current.id ? { ...p, ...patch } : p))
    })
  }

  const testCurrentProfile = async (): Promise<void> => {
    if (!current) return
    setProfileProbe({ status: 'testing' })
    const res = await window.designAgent.models.testConnection(current)
    if (
      res.ok &&
      (res.resolvedBaseUrl !== undefined ||
        res.resolvedUseResponsesApi !== undefined ||
        res.resolvedAuthStyle !== undefined)
    ) {
      updateCurrent({
        ...(res.resolvedBaseUrl !== undefined ? { baseUrl: res.resolvedBaseUrl } : {}),
        ...(res.resolvedUseResponsesApi !== undefined
          ? { useResponsesApi: res.resolvedUseResponsesApi }
          : {}),
        ...(res.resolvedAuthStyle !== undefined ? { authStyle: res.resolvedAuthStyle } : {})
      })
    }
    setProfileProbe(
      res.ok
        ? { status: 'ok', latencyMs: res.latencyMs, message: res.detail }
        : { status: 'fail', latencyMs: res.latencyMs, message: res.error }
    )
  }

  /** 实测这个对话模型能不能看图，结果直接写回配置的 supportsVision */
  const testCurrentVision = async (): Promise<void> => {
    if (!current) return
    setVisionProbe({ status: 'testing' })
    const res = await window.designAgent.models.testVision(current)
    if (res.visionSupported !== undefined) {
      updateCurrent({
        supportsVision: res.visionSupported,
        ...(res.resolvedBaseUrl !== undefined ? { baseUrl: res.resolvedBaseUrl } : {}),
        ...(res.resolvedUseResponsesApi !== undefined ? { useResponsesApi: res.resolvedUseResponsesApi } : {}),
        ...(res.resolvedAuthStyle !== undefined ? { authStyle: res.resolvedAuthStyle } : {})
      })
    }
    setVisionProbe(
      res.ok
        ? { status: 'ok', latencyMs: res.latencyMs, message: res.detail }
        : { status: 'fail', latencyMs: res.latencyMs, message: res.error ?? '连接失败，无法判断' }
    )
  }

  return { testCurrentProfile, testCurrentVision, updateCurrent }
}
