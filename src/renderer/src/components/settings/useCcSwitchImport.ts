import type { Dispatch, SetStateAction } from 'react'
import type { CcSwitchCandidate, ModelSettingsState } from '@shared/ipc'
import { candidateToProfile, ccCandidateProfileId } from '../../store/useWorkspaceStore'
import type { ProbeResultState } from './types'

/**
 * CC Switch / Claude / Codex 配置导入：发现、逐个探测、批量探测与确认导入。
 * 从 ModelSettingsModal.tsx 抽出，控制其 800 行通用兜底线（ADR #13）。
 */
export function useCcSwitchImport(params: {
  draft: ModelSettingsState | null
  setDraft: Dispatch<SetStateAction<ModelSettingsState | null>>
  setSelectedId: (v: string) => void
  ccCandidates: CcSwitchCandidate[]
  ccChecked: Record<string, boolean>
  setCcPickerOpen: (v: boolean) => void
  setCcLoading: (v: boolean) => void
  setCcError: (v: string | null) => void
  setCcCandidates: Dispatch<SetStateAction<CcSwitchCandidate[]>>
  setCcChecked: Dispatch<SetStateAction<Record<string, boolean>>>
  setCcSearch: (v: string) => void
  setCcProbes: Dispatch<SetStateAction<Record<string, ProbeResultState>>>
}) {
  const {
    draft,
    setDraft,
    setSelectedId,
    ccCandidates,
    ccChecked,
    setCcPickerOpen,
    setCcLoading,
    setCcError,
    setCcCandidates,
    setCcChecked,
    setCcSearch,
    setCcProbes
  } = params

  const openCcSwitchPicker = async (): Promise<void> => {
    setCcPickerOpen(true)
    setCcLoading(true)
    setCcError(null)
    setCcProbes({})
    setCcSearch('')
    try {
      const res = await window.designAgent.models.discoverCcSwitch()
      setCcCandidates(res.candidates)
      if (res.error) setCcError(res.error)
      // 打开 CC 配置时不自动预选任何节点，全部留给用户自己勾选
      setCcChecked({})
    } catch (err) {
      setCcError(err instanceof Error ? err.message : String(err))
    } finally {
      setCcLoading(false)
    }
  }

  const probeCandidate = async (c: CcSwitchCandidate): Promise<void> => {
    setCcProbes((prev) => ({ ...prev, [c.uid]: { status: 'testing' } }))
    const res = await window.designAgent.models.testConnection(candidateToProfile(c))
    if (
      res.ok &&
      (res.resolvedBaseUrl !== undefined ||
        res.resolvedUseResponsesApi !== undefined ||
        res.resolvedAuthStyle !== undefined)
    ) {
      setCcCandidates((prev) =>
        prev.map((item) =>
          item.uid === c.uid
            ? {
                ...item,
                ...(res.resolvedBaseUrl !== undefined ? { baseUrl: res.resolvedBaseUrl } : {}),
                ...(res.resolvedUseResponsesApi !== undefined
                  ? { useResponsesApi: res.resolvedUseResponsesApi }
                  : {}),
                ...(res.resolvedAuthStyle !== undefined
                  ? { authStyle: res.resolvedAuthStyle }
                  : {})
              }
            : item
        )
      )
    }
    setCcProbes((prev) => ({
      ...prev,
      [c.uid]: res.ok
        ? { status: 'ok', latencyMs: res.latencyMs, message: res.detail }
        : { status: 'fail', latencyMs: res.latencyMs, message: res.error }
    }))
  }

  const probeCheckedCandidates = async (): Promise<void> => {
    const targets = ccCandidates.filter((c) => ccChecked[c.uid])
    for (let i = 0; i < targets.length; i += 3) {
      await Promise.all(targets.slice(i, i + 3).map((c) => probeCandidate(c)))
    }
  }

  const confirmImportCcSwitch = (): void => {
    if (!draft) return
    const picked = ccCandidates.filter((c) => ccChecked[c.uid])
    if (picked.length === 0) return

    const nextProfiles = [...draft.profiles]
    let firstImportedId = ''

    for (const c of picked) {
      const generatedId = ccCandidateProfileId(c.uid)
      const matchIdx = nextProfiles.findIndex(
        (p) =>
          p.id === generatedId ||
          (p.label === c.name && p.baseUrl.replace(/\/+$/, '') === c.baseUrl.replace(/\/+$/, ''))
      )
      if (matchIdx >= 0) {
        const updated = candidateToProfile(c, nextProfiles[matchIdx].id)
        nextProfiles[matchIdx] = { ...nextProfiles[matchIdx], ...updated }
        if (!firstImportedId) firstImportedId = nextProfiles[matchIdx].id
      } else {
        const created = candidateToProfile(c)
        nextProfiles.push(created)
        if (!firstImportedId) firstImportedId = created.id
      }
    }

    setDraft({
      ...draft,
      activeProfileId: firstImportedId || draft.activeProfileId,
      profiles: nextProfiles
    })
    if (firstImportedId) setSelectedId(firstImportedId)
    setCcPickerOpen(false)
  }

  return { openCcSwitchPicker, probeCandidate, probeCheckedCandidates, confirmImportCcSwitch }
}
