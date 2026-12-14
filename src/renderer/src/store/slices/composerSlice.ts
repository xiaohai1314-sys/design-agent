import type { WorkspaceState } from '../workspaceState'
import type { StateSliceCreator } from '../sliceTypes'

// 草稿装配切片：标注/会话引用附件、PPT 选择与提案处置
// 每个方法体逐行原样外移，行为不变；set/get 仍是完整 WorkspaceState 的句柄。
export const createComposerSlice: StateSliceCreator = (set, get) => ({

  setComposerText: (next) => {
    set((state) => ({
      composerText: typeof next === 'function' ? next(state.composerText) : next
    }))
  },

  attachAnnotationRef: (ref) => {
    set((state) => {
      const rest = state.draftAnnotations.filter((a) => a.path !== ref.path)
      return { draftAnnotations: [...rest, ref] }
    })
  },

  removeAnnotationRef: (path) => {
    set((state) => ({
      draftAnnotations: state.draftAnnotations.filter((a) => a.path !== path)
    }))
  },

  clearDraftAnnotations: () => set({ draftAnnotations: [] }),

  attachConversationRef: (ref) => {
    set((state) => {
      if (state.draftConversationRefs.some((c) => c.path === ref.path)) return state
      return { draftConversationRefs: [...state.draftConversationRefs, ref] }
    })
  },

  removeConversationRef: (path) => {
    set((state) => ({
      draftConversationRefs: state.draftConversationRefs.filter((c) => c.path !== path)
    }))
  },

  clearDraftConversationRefs: () => set({ draftConversationRefs: [] }),

  setPptSelection: (sel) => set({ pptSelection: sel }),

  resolvePptProposal: async (pptPath, accept) => {
    const key = pptPath.replace(/\\/g, '/').toLowerCase()
    const prop = get().pendingPptProposals[key]
    if (!prop) return
    let applied: { ok?: boolean; canUndo?: boolean; revision?: number; error?: string } | undefined
    if (accept) {
      const res = await window.designAgent.pptWorkbench.applyProposal(prop)
      if (!res.ok) {
        // 应用失败要原样透传给调用方（工作台据此弹用户可见错误），
        // 保留提案待确认状态：用户可以看到失败原因后重试或拒绝
        return { ok: false, error: res.error }
      }
      applied = res
    }
    set((state) => {
      const next = { ...state.pendingPptProposals }
      delete next[key]
      return { pendingPptProposals: next }
    })
    // 接受提案在主进程 bump 了 revision：透传给工作台同步乐观锁与撤销状态
    return applied
  },
})
