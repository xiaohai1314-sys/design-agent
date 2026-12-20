import type { WorkspaceState } from '../workspaceState'
import type { StateSliceCreator } from '../sliceTypes'
import type { PersistedTurnItem } from '@shared/ipc'
import type { WriteTodosToolData } from '@shared/protocol'
import type { RuntimeOutbound, TodoItem } from '@shared/protocol'
import { inheritInterruptedTodos, settleCompletedTodos } from '@shared/todoUtils'
import { emptySlice } from '../workspaceHelpers'

// 智能体通信切片：发送、挂起回复、中断与运行时事件归约（handleRuntimeEvent）
// 每个方法体逐行原样外移，行为不变；set/get 仍是完整 WorkspaceState 的句柄。
export const createAgentSlice: StateSliceCreator = (set, get) => ({

  sendMessage: async ({ text, attachments, annotations, conversationRefs, sceneParam, regulationScope, imageChannelId }) => {
    let taskId: string = get().activeTaskId ?? ''
    if (!taskId) {
      const created = await get().createNewTask({ preserveComposerMode: true })
      taskId = created.id
    }

    const activeTask = get().tasks.find((t) => t.id === taskId)
    const enabledMcp = get()
      .mcpConnectors.filter((c) => c.enabled)
      .map((c) => ({ name: c.name, label: c.label }))

    const res = await window.designAgent.agent.send({
      threadId: taskId,
      text,
      rootDir: activeTask?.rootDir,
      projectId: activeTask?.projectId ?? get().activeProjectId,
      attachments,
      annotations,
      conversationRefs,
      pptSelection: get().pptSelection ?? undefined,
      mcp: enabledMcp.length > 0 ? enabledMcp : undefined,
      sceneParam,
      composerMode: get().composerMode,
      regulationScope,
      imageChannelId: imageChannelId ?? get().pendingImageChannelId ?? undefined,
      thinking: get().thinkingEnabled,
      profileId: get().modelSettings?.activeProfileId,
      profile: get().aiSchemeMode ? 'ai-scheme-v1' : 'default'
    })

    if (!res.ok) {
      if (res.error?.includes('API Key')) {
        set({ settingsModalOpen: true })
      }
      return { ok: false, error: res.error }
    }

    const requestId = res.requestId!
    const now = Date.now()

    set((state) => {
      const slice = state.slices[taskId!] ?? emptySlice()
      const inheritedTodos = inheritInterruptedTodos(slice.turns)
      const nextTurns: PersistedTurnItem[] = [
        ...slice.turns,
        {
          id: `user_${requestId}`,
          role: 'user',
          text,
          attachments,
          annotations,
          conversationRefs,
          mcp: enabledMcp.length > 0 ? enabledMcp : undefined,
          sceneParam,
          createdAt: now
        },
        {
          id: `asst_${requestId}`,
          role: 'assistant',
          requestId,
          reasoning: '',
          content: '',
          toolCalls: [],
          todos: inheritedTodos,
          deliverables: [],
          status: 'streaming',
          createdAt: now + 1
        }
      ]
      return {
        // 单次渠道覆盖只作用于这一条消息，发出后清空
        pendingImageChannelId: null,
        slices: {
          ...state.slices,
          [taskId!]: {
            ...slice,
            turns: nextTurns,
            running: true,
            pendingInterrupt: null,
            pendingAskUser: null,
            pendingImageEdit: null,
            pendingPerspectiveCalibration: null,
            pendingPlanReview: null,
            latestTodos: inheritedTodos
          }
        }
      }
    })

    return { ok: true }
  },

  appendSteerTurn: (threadId, turn) => {
    set((state) => {
      const slice = state.slices[threadId] ?? emptySlice()
      return {
        slices: {
          ...state.slices,
          [threadId]: { ...slice, turns: [...slice.turns, turn] }
        }
      }
    })
  },

  resolveInterrupt: async (threadId, decision) => {
    // 「全部允许」只对当前这一轮生效（运行时按轮处理），不改写全局权限设置，
    // 否则徽章会显示「完全访问」而下一轮仍然逐条拦截
    set((state) => {
      const slice = state.slices[threadId]
      if (!slice) return state
      return {
        slices: {
          ...state.slices,
          [threadId]: { ...slice, running: true, pendingInterrupt: null }
        }
      }
    })
    await window.designAgent.agent.resume({ threadId, decision })
  },

  submitUserAnswer: async (threadId, answers) => {
    set((state) => {
      const slice = state.slices[threadId]
      if (!slice) return state
      return {
        slices: {
          ...state.slices,
          [threadId]: { ...slice, running: true, pendingAskUser: null }
        }
      }
    })
    await window.designAgent.agent.userAnswer({ threadId, answers })
  },

  submitImageEditAnswer: async (threadId, id, answer) => {
    set((state) => {
      const slice = state.slices[threadId]
      if (!slice) return state
      return {
        slices: {
          ...state.slices,
          [threadId]: {
            ...slice,
            running: true,
            pendingImageEdit: null,
            pendingPerspectiveCalibration: null
          }
        }
      }
    })
    await window.designAgent.agent.imageEditAnswer({ threadId, id, answer })
  },

  submitPerspectiveCalibrationAnswer: async (threadId, id, answer) => {
    set((state) => {
      const slice = state.slices[threadId]
      if (!slice) return state
      return {
        slices: {
          ...state.slices,
          [threadId]: {
            ...slice,
            running: true,
            pendingPerspectiveCalibration: null
          }
        }
      }
    })
    await window.designAgent.agent.perspectiveCalibrationAnswer({ threadId, id, answer })
  },

  submitPlanReviewAnswer: async (threadId, id, answer) => {
    set((state) => {
      const slice = state.slices[threadId]
      if (!slice) return state
      // 重新识别时保留弹窗与已配好的图层映射：运行时会再发新的 ask_plan_review
      // 刷新审核框；若重提失败，error/done 事件再清弹窗并提示，映射不至于全丢。
      const keepReview = answer.action === 'reextract'
      return {
        slices: {
          ...state.slices,
          [threadId]: { ...slice, running: true, pendingPlanReview: keepReview ? slice.pendingPlanReview : null }
        }
      }
    })
    await window.designAgent.agent.planReviewAnswer({ threadId, id, answer })
  },

  stopTask: async (threadId) => {
    await window.designAgent.agent.stop(threadId)
  },

  handleRuntimeEvent: (event) => {
    if (!('threadId' in event)) return
    const { threadId } = event

    if (event.type === 'newchat') {
      void window.designAgent.tasks.list().then((tasks) => set({ tasks }))
      return
    }

    // 其它窗口把 btw 侧问加入主对话：只补一条用户消息，不新起助手占位（回合仍在进行中）
    if (event.type === 'steer_turn') {
      set((state) => {
        const slice = state.slices[threadId] ?? emptySlice()
        const id = `user_${event.requestId}`
        if (slice.turns.some((t) => t.id === id)) return state
        return {
          slices: {
            ...state.slices,
            [threadId]: {
              ...slice,
              turns: [
                ...slice.turns,
                { id, role: 'user', text: event.text, createdAt: event.createdAt }
              ]
            }
          }
        }
      })
      return
    }

    // 其它窗口发起的新一轮用户消息：本地补上用户轮与空的助手占位，后续 token/tool/done 事件照常落位
    if (event.type === 'user_turn') {
      set((state) => {
        const slice = state.slices[threadId] ?? emptySlice()
        if (slice.turns.some((t) => t.id === `user_${event.requestId}`)) return state
        const inheritedTodos = inheritInterruptedTodos(slice.turns)
        const turns: PersistedTurnItem[] = [
          ...slice.turns,
          {
            id: `user_${event.requestId}`,
            role: 'user',
            text: event.text,
            attachments: event.attachments,
            annotations: event.annotations,
            conversationRefs: event.conversationRefs,
            mcp: event.mcp,
            sceneParam: event.sceneParam,
            createdAt: event.createdAt
          },
          {
            id: `asst_${event.requestId}`,
            role: 'assistant',
            requestId: event.requestId,
            reasoning: '',
            content: '',
            toolCalls: [],
            todos: inheritedTodos,
            deliverables: [],
            status: 'streaming',
            createdAt: event.createdAt + 1
          }
        ]
        return {
          slices: {
            ...state.slices,
            [threadId]: {
              ...slice,
              turns,
              running: true,
              pendingInterrupt: null,
              pendingAskUser: null,
              pendingImageEdit: null,
              pendingPerspectiveCalibration: null,
              pendingPlanReview: null,
              latestTodos: inheritedTodos
            }
          }
        }
      })
      return
    }

    if (event.type === 'ppt_proposal') {
      const key = event.proposal.pptPath.replace(/\\/g, '/').toLowerCase()
      const name = event.proposal.pptPath.split(/[\\/]/).pop() || '演示文稿.pptx'
      set((state) => ({
        pendingPptProposals: { ...state.pendingPptProposals, [key]: event.proposal },
        workbenchOpen: true,
        workbenchTab: 'preview',
        previewTarget: { path: event.proposal.pptPath, title: name }
      }))
      return
    }

    set((state) => {
      const slice = state.slices[threadId] ?? emptySlice()
      const turns = [...slice.turns]
      const findLastAssistantIdx = (): number => {
        for (let i = turns.length - 1; i >= 0; i--) {
          const item = turns[i]
          if (
            item.role === 'assistant' &&
            ('requestId' in event ? item.requestId === event.requestId : true)
          ) {
            return i
          }
        }
        return -1
      }

      const idx = findLastAssistantIdx()
      const asst =
        idx >= 0 ? { ...(turns[idx] as Extract<PersistedTurnItem, { role: 'assistant' }>) } : null
      if (asst && idx >= 0) {
        asst.toolCalls = [...asst.toolCalls]
        turns[idx] = asst
      }

      let nextRunning = slice.running
      let nextInterrupt = slice.pendingInterrupt
      let nextAskUser = slice.pendingAskUser
      let nextImageEdit = slice.pendingImageEdit
      let nextPerspectiveCalibration = slice.pendingPerspectiveCalibration
      let nextPlanReview = slice.pendingPlanReview
      let nextTodos = slice.latestTodos

      switch (event.type) {
        case 'token':
          if (asst) asst.content += event.delta
          break
        case 'reasoning':
          if (asst) asst.reasoning += event.delta
          break
        case 'tool':
          if (asst) {
            const id = event.id ?? `tc_${asst.toolCalls.length}`
            if (!asst.toolCalls.some((t) => t.id === id)) {
              asst.toolCalls.push({
                id,
                name: event.name,
                message: event.message,
                delta: event.delta,
                args: event.args,
                status: 'running',
                subagentEvents: []
              })
            }
          }
          break
        case 'tool-progress':
          // 长任务中间进度（视频轮询）：只更新运行中的工具卡，不改变状态机
          if (asst) {
            const tcIdx = asst.toolCalls.findIndex((t) => t.id === event.id)
            if (tcIdx >= 0) {
              asst.toolCalls[tcIdx] = { ...asst.toolCalls[tcIdx], progress: event.progress }
            }
          }
          break
        case 'tool-result':
          if (asst) {
            const tcIdx = event.id
              ? asst.toolCalls.findIndex((t) => t.id === event.id)
              : asst.toolCalls.findIndex((t) => t.name === event.name && t.status === 'running')
            if (tcIdx >= 0) {
              asst.toolCalls[tcIdx] = {
                ...asst.toolCalls[tcIdx],
                status: event.ok ? 'success' : 'error',
                toolData: event.toolData,
                ...(event.delta ? { delta: event.delta } : {})
              }
            }
            if (
              event.toolData &&
              typeof event.toolData === 'object' &&
              (event.toolData as { kind?: string }).kind === 'write_todos'
            ) {
              const td = event.toolData as WriteTodosToolData
              asst.todos = td.todos
              nextTodos = td.todos
            }
          }
          // review_plan 的 tool-result 而没有后续 ask_plan_review/error/done（如重提失败、断点恢复）时，
          // 全屏弹窗会以 submitting=true 永久死锁：结果落回 toolCalls 展示后必须清掉弹窗。
          // 在线模式 createPlanTools 未接 recordToolData，toolData 恒 null——必须同时看事件 name。
          if (
            event.name === 'review_plan' ||
            (event.toolData &&
              typeof event.toolData === 'object' &&
              (event.toolData as { kind?: string }).kind === 'review_plan')
          ) {
            nextPlanReview = null
          }
          break
        case 'subagent':
          if (asst) {
            const pIdx = asst.toolCalls.findIndex((t) => t.id === event.parentToolCallId)
            if (pIdx >= 0) {
              const prevSub = asst.toolCalls[pIdx].subagentEvents ?? []
              asst.toolCalls[pIdx] = {
                ...asst.toolCalls[pIdx],
                subagentEvents: [...prevSub, event.event]
              }
            }
          }
          break
        case 'interrupt':
          nextInterrupt = {
            requestId: event.requestId,
            actions: event.actions,
            authorization: event.authorization,
            message: event.message,
            delta: event.delta
          }
          // 新的审批/追问挂起说明当前轮已离开审核框挂起（如断点恢复走了别的分支），弹窗必须清掉防死锁
          nextPlanReview = null
          break
        case 'ask_user':
          nextAskUser = {
            requestId: event.requestId,
            id: event.id,
            questions: event.questions,
            interaction: event.interaction
          }
          nextPlanReview = null
          break
        case 'ask_image_edit':
          nextImageEdit = {
            requestId: event.requestId,
            id: event.id,
            hint: event.hint,
            imagePath: event.imagePath
          }
          // 全屏弹窗（审批/追问/图片编辑）只可能同时挂起一个，切换时必须清掉其他弹窗防死锁
          nextPlanReview = null
          break
        case 'ask_perspective_calibration':
          nextPerspectiveCalibration = {
            requestId: event.requestId,
            id: event.id,
            hint: event.hint,
            imagePath: event.imagePath
          }
          // 全屏弹窗互斥：切换时必须清掉其他挂起，防死锁
          nextImageEdit = null
          nextPlanReview = null
          break
        case 'ask_plan_review':
          nextPlanReview = {
            requestId: event.requestId,
            id: event.id,
            hint: event.hint,
            planPath: event.planPath,
            prepPath: event.prepPath
          }
          break
        case 'suggestions':
          if (asst) {
            asst.suggestions = event.items
          }
          break
        case 'usage':
          if (asst) {
            asst.usage = event.usage
          }
          break
        case 'done':
          if (asst) {
            asst.status = 'completed'
            asst.deliverables = event.deliverables
            asst.finishedAt = Date.now()
            if (event.usage) asst.usage = event.usage
            if (asst.todos.length > 0) {
              asst.todos = settleCompletedTodos(asst.todos)
              nextTodos = asst.todos
            } else if (nextTodos.length > 0) {
              nextTodos = settleCompletedTodos(nextTodos)
            }
          }
          void window.designAgent.recentFiles.list().then((rf) => set({ recentFiles: rf }))
          nextRunning = false
          nextInterrupt = null
          nextAskUser = null
          nextImageEdit = null
          nextPlanReview = null
          break
        case 'aborted':
          if (asst) {
            asst.status = 'aborted'
            asst.deliverables = event.deliverables
            asst.finishedAt = Date.now()
            if (event.usage) asst.usage = event.usage
          }
          nextRunning = false
          nextInterrupt = null
          nextAskUser = null
          nextImageEdit = null
          nextPlanReview = null
          break
        case 'error': {
          // 运行时仍有该会话的回合：说明界面状态落后了（典型是渲染层刚重载），
          // 这不是本轮结束——恢复运行态，后续发送回到排队，而不是继续被拒。
          const alreadyRunning =
            event.kind === 'preflight' && event.message === 'Turn already in flight'
          if (asst) {
            asst.status = 'error'
            asst.errorMessage = event.userMessage || event.message
            asst.finishedAt = Date.now()
            if (event.deliverables) asst.deliverables = event.deliverables
            if (event.usage) asst.usage = event.usage
          }
          nextRunning = alreadyRunning
          nextInterrupt = null
          nextAskUser = null
          nextImageEdit = null
          nextPlanReview = null
          break
        }
      }

      // 终态事件：就地更新任务快照缓存（主进程同时落盘 snapshot.json，此处保持 renderer 一致）
      const isTerminal = event.type === 'done' || event.type === 'aborted' || event.type === 'error'
      // 「Turn already in flight」不是本轮结束，而是界面状态落后：保留/补回主进程的 live 标记
      const busyRejection =
        event.type === 'error' && event.kind === 'preflight' && event.message === 'Turn already in flight'
      const nextLiveThreadIds = busyRejection
        ? state.liveThreadIds.includes(threadId)
          ? state.liveThreadIds
          : [...state.liveThreadIds, threadId]
        : isTerminal
          ? state.liveThreadIds.filter((id) => id !== threadId)
          : state.liveThreadIds
      const nextSnapshots = isTerminal && !busyRejection
        ? { ...state.taskSnapshots }
        : state.taskSnapshots
      if (isTerminal && !busyRejection && asst) {
        const task = state.tasks.find((t) => t.id === threadId)
        nextSnapshots[threadId] = {
          version: 1,
          threadId,
          taskTitle: task?.title ?? '',
          projectId: task?.projectId ?? null,
          status: event.type === 'done' ? 'completed' : event.type,
          finishedAt: asst.finishedAt ?? Date.now(),
          turnCount: turns.filter((t) => t.role === 'assistant').length,
          lastTurn: {
            id: asst.id,
            requestId: asst.requestId,
            contentPreview: asst.content.slice(0, 2000),
            todos: asst.todos,
            deliverables: asst.deliverables ?? [],
            suggestions: asst.suggestions ?? [],
            ...(asst.usage ? { usage: asst.usage } : {})
          }
        }
      }

      return {
        ...(isTerminal ? { taskSnapshots: nextSnapshots } : {}),
        liveThreadIds: nextLiveThreadIds,
        slices: {
          ...state.slices,
          [threadId]: {
            turns,
            running: nextRunning,
            pendingInterrupt: nextInterrupt,
            pendingAskUser: nextAskUser,
            pendingImageEdit: nextImageEdit,
            pendingPerspectiveCalibration: nextPerspectiveCalibration,
            pendingPlanReview: nextPlanReview,
            latestTodos: nextTodos
          }
        }
      }
    })
  }
})

