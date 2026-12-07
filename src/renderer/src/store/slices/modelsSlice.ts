import type { WorkspaceState } from '../workspaceState'
import type { StateSliceCreator } from '../sliceTypes'
import type { ModelSettingsState } from '@shared/ipc'
import { ccCandidateProfileId, candidateToProfile } from '../ccSwitchHelpers'

// 模型配置切片：权限模式、thinking、模型设置、CC Switch 导入与激活
// 每个方法体逐行原样外移，行为不变；set/get 仍是完整 WorkspaceState 的句柄。
export const createModelsSlice: StateSliceCreator = (set, get) => ({

  setPermissionMode: async (mode) => {
    const saved = await window.designAgent.agent.setPermissionMode(mode)
    set({ permissionMode: saved })
  },

  setThinkingEnabled: (on) => set({ thinkingEnabled: on }),
  setAiSchemeMode: (on) => set({ aiSchemeMode: on }),
  setSettingsModalOpen: (open) => set({ settingsModalOpen: open }),

  saveModelSettings: async (next) => {
    const prev = get().modelSettings
    const saved = await window.designAgent.models.saveSettings(next)
    set({ modelSettings: saved })
    // 保存设置后规范目录（或文档库目录）变更时刷新状态，RegulationTab 的统计卡片才会跟着更新
    const regulationChanged = prev?.regulation?.folderPath !== saved.regulation?.folderPath
    const documentsChanged = prev?.documents?.folderPath !== saved.documents?.folderPath
    if (regulationChanged || documentsChanged) {
      await get().refreshRegulationStats().catch(() => {})
    }
  },

  setActiveProfileId: async (profileId) => {
    const cur = get().modelSettings
    if (!cur) return
    const next: ModelSettingsState = { ...cur, activeProfileId: profileId }
    const saved = await window.designAgent.models.saveSettings(next)
    set({ modelSettings: saved })
  },

  refreshCcSwitchCandidates: async () => {
    if (get().ccSwitchLoading) return
    set({ ccSwitchLoading: true })
    try {
      const res = await window.designAgent.models.discoverCcSwitch()
      const valid = (res.candidates ?? []).filter(
        (c) => Boolean(c.hasKey) && Boolean(c.baseUrl?.trim()) && Boolean(c.model?.trim())
      )
      set({ ccSwitchCandidates: valid })
    } catch {
      // 本机无 CC Switch / Claude / Codex 配置时保持空列表
    } finally {
      set({ ccSwitchLoading: false })
    }
  },

  importAndActivateCandidate: async (c) => {
    const cur = get().modelSettings
    if (!cur) return
    const generatedId = ccCandidateProfileId(c.uid)
    const normalizedBase = c.baseUrl.replace(/\/+$/, '')
    const matchIdx = cur.profiles.findIndex(
      (p) =>
        p.id === generatedId ||
        (p.label === c.name &&
          p.baseUrl.replace(/\/+$/, '') === normalizedBase &&
          p.model === c.model)
    )
    const nextProfiles = [...cur.profiles]
    let targetId: string
    if (matchIdx >= 0) {
      targetId = nextProfiles[matchIdx].id
      nextProfiles[matchIdx] = {
        ...nextProfiles[matchIdx],
        ...candidateToProfile(c, targetId)
      }
    } else {
      const created = candidateToProfile(c)
      targetId = created.id
      nextProfiles.push(created)
    }
    const saved = await window.designAgent.models.saveSettings({
      ...cur,
      activeProfileId: targetId,
      profiles: nextProfiles
    })
    set({ modelSettings: saved })
  },
})
