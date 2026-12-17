import type {
  AgentAttachment,
  ConversationRef,
  ModelAnnotationRef,
  PptWorkbenchSelection,
  RegulationScope,
  SceneParam
} from '@shared/protocol'
import type { SceneToolboxPreset } from '../components/SceneToolboxBar'
import type { ComposerMode } from '../store/useWorkspaceStore'
import { useWorkspaceStore } from '../store/useWorkspaceStore'
import { pushRegulationHistory } from '../regulationHistory'
import { useQueuedSend } from './useQueuedSend'

type SendMessage = (params: {
  text: string
  attachments?: AgentAttachment[]
  annotations?: ModelAnnotationRef[]
  conversationRefs?: ConversationRef[]
  sceneParam?: SceneParam
  regulationScope?: RegulationScope
  imageChannelId?: string
}) => Promise<{ ok: boolean; error?: string }>

type AppSendPayload = Parameters<SendMessage>[0] & { restore: () => void }

/**
 * 发送链路（原 App.tsx 内联段外移，控制 800 行上限）：构建 payload、任务进行中排队、
 * 「旁问加入主对话」直送。只搬移不改行为；状态仍由 App / store 持有。
 */
export function useAppSend(opts: {
  activeTaskId: string | null
  running: boolean
  sendMessage: SendMessage
  setSendError: (v: string | null) => void
  setInputText: (v: string) => void
  attachments: AgentAttachment[]
  setAttachments: (v: AgentAttachment[]) => void
  draftAnnotations: ModelAnnotationRef[]
  draftConversationRefs: ConversationRef[]
  attachAnnotationRef: (ref: ModelAnnotationRef) => void
  attachConversationRef: (ref: ConversationRef) => void
  clearDraftAnnotations: () => void
  clearDraftConversationRefs: () => void
  activeScenePreset: SceneToolboxPreset | null
  setActiveScenePreset: (v: SceneToolboxPreset | null) => void
  sceneParamValues: Record<string, string>
  setSceneParamValues: (v: Record<string, string>) => void
  pptSelection: PptWorkbenchSelection | null
  composerMode: ComposerMode
  regScope: RegulationScope
}) {
  const {
    activeTaskId,
    running,
    sendMessage,
    setSendError,
    setInputText,
    attachments,
    setAttachments,
    draftAnnotations,
    draftConversationRefs,
    attachAnnotationRef,
    attachConversationRef,
    clearDraftAnnotations,
    clearDraftConversationRefs,
    activeScenePreset,
    setActiveScenePreset,
    sceneParamValues,
    setSceneParamValues,
    pptSelection,
    composerMode,
    regScope
  } = opts

  const buildSendPayload = (overrideText?: string): AppSendPayload | null => {
    const content = (overrideText ?? useWorkspaceStore.getState().composerText).trim()
    const filesToSend = [...attachments]
    const annotationsToSend = [...draftAnnotations]
    const convRefsToSend = [...draftConversationRefs]
    if (
      !content &&
      filesToSend.length === 0 &&
      annotationsToSend.length === 0 &&
      convRefsToSend.length === 0 &&
      !pptSelection
    )
      return null
    const sceneParam: SceneParam | undefined = activeScenePreset
      ? {
          ...(activeScenePreset.sceneParam ?? {}),
          toolTitle: activeScenePreset.sceneParam?.toolTitle ?? activeScenePreset.title,
          paramValues: sceneParamValues
        }
      : composerMode === 'regulation'
        ? {
            toolTitle:
              regScope === 'retrieve'
                ? '规范检索'
                : regScope === 'qa'
                  ? 'AI规范问答'
                  : '建筑规范检索与合规核查'
          }
        : undefined
    return {
      text:
        content ||
        (annotationsToSend.length > 0
          ? '请按照我附带的图纸/模型批注进行修改与分析。'
          : '请分析我附带的资料与历史上下文。'),
      attachments: filesToSend.length > 0 ? filesToSend : undefined,
      annotations: annotationsToSend.length > 0 ? annotationsToSend : undefined,
      conversationRefs: convRefsToSend.length > 0 ? convRefsToSend : undefined,
      sceneParam,
      regulationScope: composerMode === 'regulation' ? regScope : undefined,
      restore: () => {
        if (overrideText) return
        setInputText(content)
        setAttachments(filesToSend)
        annotationsToSend.forEach(attachAnnotationRef)
        convRefsToSend.forEach(attachConversationRef)
        setActiveScenePreset(activeScenePreset); setSceneParamValues(sceneParamValues)
      }
    }
  }

  const queued = useQueuedSend<AppSendPayload>({
    activeTaskId,
    running,
    sendMessage,
    setSendError
  })
  const { dispatchSend, queuedCount, queuedFor, clearQueued, bumpQueueVersion } = queued
  const queuedSendRef = queued.queuedSendRef
  const queuePausedRef = queued.queuePausedRef

  const handleSend = async (overrideText?: string): Promise<void> => {
    // 发送前先取草稿：下面清空输入框后 store 里已经没有了
    const textBeforeSend = overrideText ?? useWorkspaceStore.getState().composerText
    const payload = buildSendPayload(overrideText)
    const hasQueued = queuedFor(activeTaskId) > 0
    // 空输入也允许按回车：用来恢复暂停的排队消息
    if (!payload && !(hasQueued && !running)) return
    if (payload && !overrideText) {
      setInputText('')
      setAttachments([])
      clearDraftAnnotations()
      clearDraftConversationRefs()
      setActiveScenePreset(null); setSceneParamValues({})
    }
    // 查规范入口：记录问题与入口，供首页「最近查询」快速回填
    if (payload && composerMode === 'regulation' && textBeforeSend.trim()) {
      pushRegulationHistory(textBeforeSend.trim(), regScope)
    }
    // 任务进行中不能并发发送：排到队尾，本轮结束后自动发出，不再静默丢弃。
    // 本任务还有没发完的排队消息时也排到后面，保证先按先发
    if (running || hasQueued) {
      if (payload) queuedSendRef.current.push({ taskId: activeTaskId, payload })
      queuePausedRef.current.delete(activeTaskId)
      bumpQueueVersion()
      return
    }
    if (payload) await dispatchSend(payload)
  }

  const appendSideRequest = async (text: string): Promise<string> => {
    const content = text.trim()
    if (!content) throw new Error('Nothing to add')
    // 主任务运行中：直接并入主对话，不排队。运行中的回合在下一步就会看到这条用户消息；
    // 回合刚好结束则留给下一回合，绝不进发送队列。
    if (running && activeTaskId) {
      const requestId =
        typeof crypto.randomUUID === 'function'
          ? crypto.randomUUID()
          : `steer-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
      const res = await window.designAgent.agent.steer({
        threadId: activeTaskId,
        text: content,
        requestId
      })
      if (!res.ok) throw new Error(res.error || 'Failed to add to the main conversation')
      useWorkspaceStore.getState().appendSteerTurn(activeTaskId, {
        id: `user_${requestId}`,
        role: 'user',
        text: content,
        createdAt: Date.now()
      })
      return 'Added to the main conversation'
    }
    const payload: AppSendPayload = {
      text: content,
      restore: () => {}
    }
    const result = await dispatchSend(payload)
    if (!result.ok) throw new Error(result.error || 'Send failed, please retry')
    return 'Sent to the main conversation'
  }

  return { handleSend, appendSideRequest, dispatchSend, queuedCount, clearQueued }
}
