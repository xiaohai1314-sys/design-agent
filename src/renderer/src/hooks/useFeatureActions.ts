import type { AgentAttachment } from '@shared/protocol'
import type { FeatureSubmission } from '../features/taskForm/compose'
import type { SceneToolboxPreset } from '../components/SceneToolboxBar'
import type { ComposerMode } from '../store/useWorkspaceStore'

type SendMessage = (payload: {
  text: string
  attachments?: AgentAttachment[]
  sceneParam?: FeatureSubmission['sceneParam']
}) => Promise<{ ok: boolean; error?: string }>

/**
 * 工具箱表单的两个出口：直接提交（新任务里发出去）与回填输入框。
 * 从 App.tsx 抽出，控制其 900 行预算（ADR #13）。
 */
export function useFeatureActions(params: {
  hasApiKey: boolean
  openSettingsAt: () => void
  setSendError: (v: string | null) => void
  createNewTask: (opts?: { title?: string }) => Promise<unknown>
  setActiveView: (v: 'chat') => void
  setComposerMode: (v: ComposerMode) => void
  setInputText: (v: string) => void
  setAttachments: (v: AgentAttachment[]) => void
  setActiveScenePreset: (v: SceneToolboxPreset | null) => void
  setSceneParamValues: (v: Record<string, string>) => void
  sendMessage: SendMessage
  activeTaskId: string | null
  turnCount: number
  composerMode: ComposerMode
}) {
  const {
    hasApiKey,
    openSettingsAt,
    setSendError,
    createNewTask,
    setActiveView,
    setComposerMode,
    setInputText,
    setAttachments,
    setActiveScenePreset,
    setSceneParamValues,
    sendMessage,
    activeTaskId,
    turnCount,
    composerMode
  } = params

  const restoreFeature = (sub: FeatureSubmission): void => {
    setInputText(sub.text)
    setAttachments(sub.attachments)
    setActiveScenePreset({
      id: 'catalog-feature',
      category: '专业工作流',
      title: sub.sceneParam.toolTitle || sub.title,
      desc: '',
      prompt: sub.text,
      params: [],
      sceneParam: sub.sceneParam
    })
    setSceneParamValues(sub.sceneParam.paramValues ?? {})
  }

  const handleSubmitFeature = async (sub: FeatureSubmission): Promise<void> => {
    if (!hasApiKey) {
      openSettingsAt()
      return
    }
    setSendError(null)
    try {
      await createNewTask({ title: sub.title })
      setActiveView('chat')
      setActiveScenePreset(null)
      setSceneParamValues({})
      const res = await sendMessage({
        text: sub.text,
        attachments: sub.attachments.length > 0 ? sub.attachments : undefined,
        sceneParam: sub.sceneParam
      })
      if (res.ok) return
      setSendError(res.error || '发送失败，请重试')
    } catch (err) {
      setSendError(err instanceof Error ? err.message : String(err))
    }
    restoreFeature(sub)
  }

  const handleFillFeature = async (sub: FeatureSubmission): Promise<void> => {
    if (!activeTaskId || turnCount > 0) {
      await createNewTask({ title: sub.title })
    } else if (composerMode !== 'general') {
      setComposerMode('general')
    }
    setActiveView('chat')
    restoreFeature(sub)
  }

  return { handleSubmitFeature, handleFillFeature }
}
