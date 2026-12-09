import type { Dispatch, SetStateAction } from 'react'
import type { ModelSettingsState } from '@shared/ipc'
import type { ModelProviderProfile } from '@shared/protocol'

/**
 * 对话渠道增删与三类目录选择（规范库 / 文档 / 灵感库）。
 * 从 ModelSettingsModal.tsx 抽出，控制其 800 行通用兜底线（ADR #13）。
 */
export function useProfileCrud(params: {
  draft: ModelSettingsState | null
  current: ModelProviderProfile | undefined
  setDraft: Dispatch<SetStateAction<ModelSettingsState | null>>
  setSelectedId: (v: string) => void
}) {
  const { draft, current, setDraft, setSelectedId } = params

  const addNewProfile = (): void => {
    if (!draft) return
    const id = `custom_${Date.now()}`
    const item: ModelProviderProfile = {
      id,
      label: '自定义 OpenAI 兼容渠道',
      protocol: 'openai',
      baseUrl: 'https://api.openai.com/v1',
      apiKey: '',
      model: 'gpt-4o',
      subagentModel: '',
      supportsThinking: true,
      maxOutputTokens: 16384
    }
    setDraft({
      ...draft,
      activeProfileId: id,
      profiles: [...draft.profiles, item]
    })
    setSelectedId(id)
  }

  const removeCurrent = (): void => {
    if (!current || !draft) return
    const rest = draft.profiles.filter((p) => p.id !== current.id)
    const nextActive =
      draft.activeProfileId === current.id ? (rest[0]?.id ?? '') : draft.activeProfileId
    setDraft({
      ...draft,
      activeProfileId: nextActive,
      profiles: rest
    })
    setSelectedId(rest[0]?.id ?? '')
  }

  const handlePickRegulationFolder = async (): Promise<void> => {
    if (!draft) return
    const folder = await window.designAgent.agent.pickFolder('model-settings')
    if (folder) {
      // 保留 regulation 下其他字段（corpusManifestUrl 等），只改 folderPath
      setDraft({ ...draft, regulation: { ...draft.regulation, folderPath: folder } })
    }
  }

  const handlePickDocumentsFolder = async (): Promise<void> => {
    if (!draft) return
    const folder = await window.designAgent.agent.pickFolder('model-settings')
    if (folder) {
      setDraft({ ...draft, documents: { folderPath: folder } })
    }
  }

  const handlePickInspirationFolder = async (): Promise<void> => {
    if (!draft) return
    const folder = await window.designAgent.agent.pickFolder('model-settings')
    if (folder) {
      setDraft({ ...draft, inspiration: { ...draft.inspiration, folderPath: folder } })
    }
  }

  return {
    addNewProfile,
    removeCurrent,
    handlePickRegulationFolder,
    handlePickDocumentsFolder,
    handlePickInspirationFolder
  }
}
