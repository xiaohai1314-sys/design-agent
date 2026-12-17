import { join } from 'node:path'
import { AIMessage, HumanMessage } from './modelAdapter'
import type {
  PermissionMode,
  RuntimeInbound,
  RuntimeOutbound,
  SceneParam,
  TurnUsageStats
} from '@shared/protocol'
import { installOutboundMonitor } from '@shared/outboundLog'
import { createChatModel } from './modelFactory'
import { extractSubagentHiddenInstruction } from './prompts'
import { discoverModelingPresets } from './presets'
import { toolDelta, toolLabel } from './toolMeta'
import { createTurnInteractions } from './turnInteraction'
import { createTurnTools } from './turnTools'
import { COMPOSER_MODE_LABELS, MODE_DROP_GROUPS } from './toolModePolicy'
import { prepareTurnContext } from './turnContext'
import { runRegulationRetrieveShortcut } from './turnRegulationSearch'
import { buildDirectImageUnavailableNotice } from './turnDirectImageNotice'
import { abortTurnByStepLimit, cleanupTurn, finishTurnNaturally, reportTurnError, type TurnOutcomeContext } from './turnOutcome'
import { detectExtraRuntimePaths, findPythonExe } from './runtimePaths'
import { hasImageGenCapability, profileSeesImages, resolveVisionProfile } from './tools/imageTools'
import { buildVideoResumeHint } from './tools/videoTaskLedger'
import type { UsageDelta } from './tools/asyncSubagents'
import {
  closeAllPooledMcpServers,
  connectMcpServers,
  createDeferredMcpTools,
  onMcpQuarantineChange
} from './tools/mcpBridge'
import {
  loadRuntimeCheckpoint,
  sanitizeHistoryForResume,
  saveRuntimeCheckpoint,
  type PendingSuspension
} from './checkpoint'
import { DiagnosticRecorder } from './diagnostics'
import { createImageDescriber } from './tools/imageDescribe'
import { registerInboundHandlers } from './inboundRouter'
import { handleSideQuestion } from './turnSideQuestion'
import { handleForceCompact } from './turnForceCompact'
import { runAgentLoop } from './agentLoop'
import { applySuspendedResolution } from './turnSuspendedResolution'
import { buildProjectContext, isDirectImageGenerationIntent } from './turnProjectContext'
import {
  activeTurns,
  asyncTaskCancellers,
  canStartTurnInSlot,
  conversationHistories,
  forgetThread,
  pendingSteers,
  rememberThread,
  sessionPermissionGrants,
  turnCounters,
  turnDoneWaiters,
  type ActiveTurnState
} from './runtimeState'

const parentPort = (
  process as unknown as {
    parentPort?: {
      on: (ev: string, fn: (e: { data: RuntimeInbound }) => void) => void
      postMessage: (msg: RuntimeOutbound) => void
    }
  }
).parentPort

process.on('unhandledRejection', (reason) => {
  console.error('[runtime] unhandledRejection:', reason)
})
process.on('uncaughtException', (err) => {
  console.error('[runtime] uncaughtException:', err)
})

// extractSubagentHiddenInstruction is imported from prompts.ts above (not defined
// here) so asyncSubagents.ts can reuse it without a runtime circular dependency
// with this file. Re-exported here only to keep the existing import path for tests.
export { extractSubagentHiddenInstruction }

function post(msg: RuntimeOutbound): void {
  if (parentPort) {
    parentPort.postMessage(msg)
  } else if (typeof process.send === 'function') {
    process.send(msg)
  }
}

// 运行时所有 fetch（模型 / 生图 / 搜索 / 网页抓取）统一上报主进程，供设置页展示
installOutboundMonitor((url, method) => post({ type: 'outbound_request', url, method }))

// MCP 熔断状态变化实时推给主进程 → 渲染进程（连接器面板展示「已暂停」与恢复入口）
onMcpQuarantineChange((entries) => post({ type: 'mcp_quarantine', entries }))

function onInbound(handler: (msg: RuntimeInbound) => void): void {
  if (parentPort) {
    parentPort.on('message', (e) => handler(e.data))
  } else {
    process.on('message', (msg: unknown) => {
      if (msg && typeof msg === 'object' && 'type' in msg) {
        handler(msg as RuntimeInbound)
      }
    })
  }
}

let globalPermissionMode: PermissionMode = 'default'

/** 单轮步数上限自动暂停的用户提示（与 aborted 事件一起发出） */
const STEP_LIMIT_NOTICE =
  '\n\n---\n⚠️ 本轮工具调用已达单轮步数上限（80 步）而自动暂停，当前生成的脚本、图片与对话上下文均已保留。请在输入框发送「继续」，接着完成剩余步骤并交付成品。'

type TurnRequestMessage =
  | Extract<RuntimeInbound, { type: 'chat' }>
  | Extract<RuntimeInbound, { type: 'resume_suspended_turn' }>

/** 本轮起始权限：消息里的全局回声不撤销会话级授权；恢复轮次点「始终允许」登记会话级授权 */
function resolveTurnInitialPermissionMode(
  msg: TurnRequestMessage,
  isResumeTurn: boolean
): PermissionMode {
  if (msg.permissionMode) {
    globalPermissionMode = msg.permissionMode
    // 注意：chat/resume 消息里的 permissionMode 是主进程回填的全局设置回显，不是用户当轮的显式
    // 意图，不能在这里撤销会话级授权（否则全局 default 会把上一轮刚登记的「始终允许」立刻删掉）。
    // 用户显式的降级/升级只走 set_permission_mode 消息，那里负责增删授权。
  }
  let mode: PermissionMode = msg.permissionMode ?? globalPermissionMode
  // 会话级授权压过消息里带的全局设置：该会话点过「始终允许」后，后续轮次延续 auto。
  // （主进程每轮都注入 store.getPermissionMode()，msg.permissionMode 几乎总是存在，
  //   所以这里不能以「消息没带」为前提。）
  if (sessionPermissionGrants.has(msg.threadId)) {
    mode = 'auto'
  }
  if (
    isResumeTurn &&
    msg.type === 'resume_suspended_turn' &&
    msg.resolution.kind === 'interrupt' &&
    msg.resolution.decision.type === 'approve' &&
    msg.resolution.decision.scope === 'all'
  ) {
    mode = 'auto'
    // 恢复轮次里点「始终允许」同样登记会话级授权
    sessionPermissionGrants.add(msg.threadId)
  }
  return mode
}

async function executeTurn(msg: TurnRequestMessage): Promise<void> {
  const isResumeTurn = msg.type === 'resume_suspended_turn'
  const {
    requestId,
    threadId,
    rootDir,
    projectId,
    transcriptPath,
    mcpServers,
    thinking,
    modelProfile,
    imageGenConfig,
    visionConfig,
    regulationFolder,
    regulationStrict,
    textEmbedModelDir, regSemanticDir,
    documentFolder, inspirationFolder,
    clipModelDir,
    webSearchConfig,
    profile
  } = msg
  const turnDiagnostics = new DiagnosticRecorder(rootDir)

  if (!(await canStartTurnInSlot(threadId))) {
    post({
      type: 'error',
      requestId,
      threadId,
      kind: 'preflight',
      message: 'Turn already in flight',
      userMessage: '当前会话已有任务正在执行，请等待完成或先点击停止。'
    })
    return
  }

  const initialPermissionMode = resolveTurnInitialPermissionMode(msg, isResumeTurn)
  // 任务上下文仅 chat 消息携带（恢复轮次无此字段）：提升到此处供生图渠道按任务路由使用
  const turnSceneParam: SceneParam | undefined =
    msg.type === 'chat' ? msg.sceneParam : undefined

  const abortController = new AbortController()
  const turnState: ActiveTurnState = {
    requestId,
    threadId,
    abortController,
    pendingApproval: null,
    pendingClarification: null,
    pendingImageEdit: null,
    pendingPerspectiveCalibration: null,
    pendingPlanReview: null,
    deliverables: [],
    permissionMode: initialPermissionMode,
    finishing: false
  }

  // 跨软件重启恢复同一 threadId 的完整 LLM 上下文（Checkpoint）
  let pendingSuspension: PendingSuspension | undefined
  if (!conversationHistories.has(threadId) && transcriptPath) {
    const restored = loadRuntimeCheckpoint(transcriptPath)
    pendingSuspension = restored.pendingSuspension
    if (restored.history.length > 0) {
      const initialHistory = isResumeTurn
        ? restored.history
        : sanitizeHistoryForResume(restored.history)
      rememberThread(conversationHistories, threadId, initialHistory)
      rememberThread(turnCounters, threadId, restored.turnCount)
    }
  }

  const prevTurns = turnCounters.get(threadId) ?? 0
  const turnNum = isResumeTurn
    ? (pendingSuspension?.turnNum ?? Math.max(1, prevTurns))
    : prevTurns + 1
  rememberThread(turnCounters, threadId, turnNum)
  const turnId = `${threadId}:turn:${turnNum}`

  const isFirstTurn = !conversationHistories.has(threadId)
  const history = conversationHistories.get(threadId) ?? []
  if (isFirstTurn) {
    rememberThread(conversationHistories, threadId, history)
    if (!isResumeTurn) {
      const rawTitle = msg.text.replace(/\s+/g, ' ').trim().slice(0, 28) || '新建设计任务'
      post({ type: 'newchat', requestId, threadId, title: rawTitle })
    }
  }

  const toolDataStore = new Map<string, unknown>()
  let currentActiveToolCallId = ''
  let approvedSuspendedCallId: string | null = null

  const recordToolData = (_id: string, data: unknown): void => {
    const key = _id || currentActiveToolCallId
    toolDataStore.set(key, data)
  }
  // 主循环发起的工具调用 ID（只有这些调用的挂起状态可以跨重启恢复；子智能体内部的调用不写入断点）
  const mainLoopCallIds = new Set<string>()
  // R1：同一轮内的人工交互（审批 / 追问 / 图片标注）串行排队，避免并发子任务互相覆盖挂起位
  let interactionChain: Promise<void> = Promise.resolve()
  const runExclusive = <T>(fn: () => Promise<T>): Promise<T> => {
    const next = interactionChain.then(fn, fn)
    interactionChain = next.then(
      () => undefined,
      () => undefined
    )
    return next
  }
  const takeRecordedToolData = (id: string): unknown => {
    const val = toolDataStore.get(id)
    toolDataStore.delete(id)
    return val ?? null
  }

  // 需要审批的工具统一由 toolNames 常量定义，避免改名后审批静默失效
  // 人工交互编排（审批/追问/图片标注/平面审核）外移至 turnInteraction.ts，此处只接线
  const interactions = createTurnInteractions({
    requestId,
    threadId,
    turnId,
    turnNum,
    transcriptPath,
    history,
    signal: abortController.signal,
    permissionMode: () => turnState.permissionMode,
    setPermissionMode: (mode) => {
      turnState.permissionMode = mode
    },
    grantSessionPermission: () => {
      sessionPermissionGrants.add(threadId)
    },
    takeApprovedSuspendedCallId: (callId) => {
      if (approvedSuspendedCallId && callId === approvedSuspendedCallId) {
        approvedSuspendedCallId = null
        return true
      }
      return false
    },
    isMainLoopCallId: (callId) => mainLoopCallIds.has(callId),
    getCurrentToolCallId: () => currentActiveToolCallId,
    post,
    pending: {
      setApproval: (p) => {
        turnState.pendingApproval = p
      },
      setClarification: (p) => {
        turnState.pendingClarification = p
      },
      setImageEdit: (p) => {
        turnState.pendingImageEdit = p
      },
      setPerspectiveCalibration: (p) => {
        turnState.pendingPerspectiveCalibration = p
      },
      setPlanReview: (p) => {
        turnState.pendingPlanReview = p
      }
    },
    runExclusive
  })
  const {
    requireApproval,
    waitForUserAnswer,
    waitForImageEdit,
    waitForPerspectiveCalibration,
    waitForPlanReview
  } = interactions

  const skillsRoot = process.env.DESIGN_AGENT_SKILLS_ROOT || ''
  const availablePresets = discoverModelingPresets(undefined, skillsRoot)
  let mcpBundle: Awaited<ReturnType<typeof connectMcpServers>> | null = null
  let extraMcpBundle: Awaited<ReturnType<typeof connectMcpServers>> | null = null
  let cancelAsyncJobs: (() => void) | null = null
  const turnUsage: TurnUsageStats = {
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheCreationTokens: 0,
    totalTokens: 0,
    modelCalls: 0,
    model: modelProfile.model
  }
  const addUsage = (delta: UsageDelta, opts?: { subagent?: boolean }): void => {
    turnUsage.inputTokens += delta.inputTokens
    turnUsage.outputTokens += delta.outputTokens
    turnUsage.cacheReadTokens += delta.cacheReadTokens
    turnUsage.cacheCreationTokens += delta.cacheCreationTokens
    turnUsage.totalTokens += delta.totalTokens
    turnUsage.modelCalls += 1
    // 子智能体用的是小 Prompt：不能覆写主会话的 lastInputTokens（上下文用量条），
    // 0 值也不覆盖（避免用量条被清空）
    if (!opts?.subagent && delta.inputTokens > 0) {
      turnUsage.lastInputTokens = delta.inputTokens
    }
    post({ type: 'usage', requestId, threadId, usage: { ...turnUsage } })
  }

  const mcpImageDir = join(rootDir, '.design-agent', 'mcp-images')
  activeTurns.set(threadId, turnState)
  // 收尾编排（终态事件/建议旁路/断点落盘/清理）外移至 turnOutcome.ts，此处只接线
  const outcomeCtx: TurnOutcomeContext = {
    requestId,
    threadId,
    turnId,
    rootDir,
    transcriptPath,
    turnNum,
    history: history as never,
    deliverables: turnState.deliverables as never,
    post,
    modelProfile,
    turnDiagnostics,
    getUsage: () => turnUsage,
    hasModelCalls: () => turnUsage.modelCalls > 0,
    signal: abortController.signal,
    cancelAsyncJobs: () => {
      cancelAsyncJobs?.()
    },
    closeMcp: async () => {
      await mcpBundle?.closeAll()
      await extraMcpBundle?.closeAll()
    }
  }
  try {
    if (await runRegulationRetrieveShortcut(msg, outcomeCtx, regulationFolder, findPythonExe(detectExtraRuntimePaths()), textEmbedModelDir, regSemanticDir, (id) => { currentActiveToolCallId = id })) return
    // MCP 连接 + host-readiness 引导 + 用户消息组装外移至 turnContext.ts（原内联块逐行等价）
    const prepared = await prepareTurnContext({
      msg,
      isResumeTurn,
      pendingSuspension,
      history,
      skillsRoot,
      availablePresets,
      mcpServers,
      connectMcp: (servers, imageDir) =>
        connectMcpServers(servers as never, requireApproval, { imageDir }),
      waitForUserAnswer,
      mcpImageDir,
      post,
      requestId,
      threadId
    })
    mcpBundle = prepared.mcpBundle
    extraMcpBundle = prepared.extraMcpBundle

    const imageCapable = hasImageGenCapability({ modelProfile, imageGenConfig })
    // 审图用的是「能不能看图」，与上面的「能不能生图」无关
    const visionProfile = resolveVisionProfile({ modelProfile, visionConfig })
    // 主模型是纯文本时，read_file 读到的图片先由独立视觉模型转述成文字
    const mainSeesImages = profileSeesImages(modelProfile)
    const imageDescriber =
      !mainSeesImages && visionProfile
        ? createImageDescriber({ modelProfile: visionProfile, signal: abortController.signal })
        : undefined
    if (!isResumeTurn && !imageCapable && isDirectImageGenerationIntent(msg.text)) {
      const fastNotice = buildDirectImageUnavailableNotice(modelProfile.model)
      post({ type: 'token', requestId, threadId, delta: fastNotice })
      history.push(new AIMessage(fastNotice))
      post({
        type: 'done',
        requestId,
        threadId,
        turnId,
        deliverables: []
      })
      return
    }

    const { projectMemoryFile, projectProfileFile, systemPrompt } = buildProjectContext(
      rootDir,
      projectId,
      skillsRoot,
      profile,
      { enabled: imageCapable, modelName: modelProfile.model },
      availablePresets,
      Boolean(visionProfile)
    )

    const extraEnvPaths = detectExtraRuntimePaths()
    const pythonExe = findPythonExe(extraEnvPaths)
    const mainModel = createChatModel(modelProfile, { thinking })

    const pptSelection = isResumeTurn ? undefined : msg.pptSelection

    // 工具装配段外移至 turnTools.ts（原内联块逐行等价）：主工具集 + 子智能体 + 延迟 MCP
    const composerMode = 'composerMode' in msg ? msg.composerMode : undefined
    const { allTools, cancelAsyncTask, regulationEvidence } = createTurnTools({
      rootDir,
      skillsRoot,
      modelProfile,
      imageGenConfig,
      webSearchConfig,
      regulationFolder,
      regulationStrict,
      textEmbedModelDir, regSemanticDir,
      documentFolder,
      inspirationFolder,
      clipModelDir,
      turnSceneParam,
      composerMode,
      preferredImageChannelId: 'imageChannelId' in msg ? msg.imageChannelId : undefined,
      pptSelection,
      filelistPaths: 'filelist' in msg
        ? (msg.filelist ?? []).flatMap((file) => (file.path ? [file.path] : []))
        : [],
      conversationRefPaths: 'conversationRefs' in msg
        ? (msg.conversationRefs ?? []).flatMap((reference) => (reference.path ? [reference.path] : []))
        : [],
      projectMemoryFile,
      projectProfileFile,
      visionProfile,
      imageDescriber,
      mainSeesImages,
      signal: abortController.signal,
      requireApproval,
      waitForUserAnswer,
      waitForImageEdit,
      waitForPerspectiveCalibration,
      waitForPlanReview,
      recordToolData,
      currentActiveToolCallId: () => currentActiveToolCallId,
      extraEnvPaths,
      pythonExe,
      mcpTools: mcpBundle?.tools ?? [],
      addUsage,
      post,
      requestId,
      threadId,
      onDeliver: (items: Array<Record<string, unknown>>) => {
        for (const item of items) {
          const path = (item as { path?: string }).path ?? ''
          const idx = turnState.deliverables.findIndex((d) => d.path === path)
          if (idx >= 0) turnState.deliverables[idx] = item as never
          else turnState.deliverables.push(item as never)
        }
      },
      onAsyncCancelRegistered: (cancel: () => void) => {
        cancelAsyncJobs = cancel as (() => void)
      },
      runLoop: runAgentLoop
    })
    asyncTaskCancellers.set(threadId, cancelAsyncTask)
    const deferredMcp = createDeferredMcpTools(mcpBundle?.tools ?? [], allTools)
    allTools.push(...deferredMcp.initialTools)
    // 工具集按输入模式裁剪后，提示词要如实说明，避免模型去调用本轮没挂载的工具
    const modeNote =
      composerMode && composerMode !== 'general'
        ? `\n\n# 本轮工具集已按输入模式裁剪\n当前输入模式为「${COMPOSER_MODE_LABELS[composerMode]}」，本轮只挂载了与该模式相关的工具。若任务确实需要其他模式的能力（例如切到三维建模、平面提取、PPT 或视频），请如实告诉用户先切换到对应模式再重试，严禁假装调用未挂载的工具。`
        : ''
    // 未完成视频任务的续查提醒：只在视频工具组未被模式裁剪时注入，
    // 避免提示模型调用本轮根本不存在的 resume_video_tasks
    const videoResumeHint = MODE_DROP_GROUPS[composerMode ?? 'general'].includes('video')
      ? ''
      : buildVideoResumeHint(rootDir, imageGenConfig)
    const finalSystemPrompt =
      (deferredMcp.summaryHint
        ? `${systemPrompt}
${deferredMcp.summaryHint}`
        : systemPrompt) + modeNote + videoResumeHint

    if (isResumeTurn) {
      await applySuspendedResolution({
        post,
        requestId,
        threadId,
        rootDir,
        history,
        pendingSuspension,
        resolution: msg.resolution,
        allTools,
        mcpTools: mcpBundle?.tools,
        signal: abortController.signal,
        setCurrentActiveToolCallId: (id) => {
          currentActiveToolCallId = id
        },
        setApprovedSuspendedCallId: (id) => {
          approvedSuspendedCallId = id
        },
        takeRecordedToolData
      })
      const cleanAfterResume = sanitizeHistoryForResume(history)
      history.splice(0, history.length, ...cleanAfterResume)
      saveRuntimeCheckpoint(transcriptPath, threadId, turnNum, history)
    }

    const steerQueue = pendingSteers.get(threadId) ?? []
    pendingSteers.set(threadId, steerQueue)
    const loopRes = await runAgentLoop({
      model: mainModel,
      systemPrompt: finalSystemPrompt,
      history,
      tools: allTools,
      steerQueue,
      signal: abortController.signal,
      offloadRootDir: rootDir,
      diagnosticsRoot: rootDir,
      diagnosticRecorder: turnDiagnostics,
      enableAnthropicCache:
        modelProfile.protocol === 'anthropic' && modelProfile.enablePromptCache !== false,
      profile: modelProfile,
      regulationStrict,
      regulationEvidence,
      onUsage: addUsage,
      compactContext: {
        rootDir,
        profile: modelProfile,
        onCompacted: () => {
          post({
            type: 'reasoning',
            requestId,
            threadId,
            delta: '\n[系统：早期长对话上下文已自动压缩并归档至 .design-agent/history-archive/]\n'
          })
        }
      },
      onToken: (delta) => {
        post({ type: 'token', requestId, threadId, delta })
      },
      onReasoning: (delta) => {
        post({ type: 'reasoning', requestId, threadId, delta })
      },
      onToolStart: (id, name, args) => {
        currentActiveToolCallId = id
        mainLoopCallIds.add(id)
        post({
          type: 'tool',
          requestId,
          threadId,
          id,
          name,
          args,
          message: toolLabel(name),
          delta: toolDelta(name, args)
        })
      },
      onToolEnd: (id, name, ok, toolData) => {
        currentActiveToolCallId = ''
        post({
          type: 'tool-result',
          requestId,
          threadId,
          id,
          name,
          ok,
          toolData
        })
      },
      takeRecordedToolData
    })

    if (!loopRes.completedNaturally) {
      abortTurnByStepLimit(outcomeCtx, STEP_LIMIT_NOTICE)
      return
    }
    await finishTurnNaturally(outcomeCtx)
  } catch (err) {
    reportTurnError(outcomeCtx, err)
  } finally {
    // 先标记收尾：此后到达的新消息会等槽位释放，而不是被误判成并发任务
    turnState.finishing = true
    await cleanupTurn(outcomeCtx)
    activeTurns.delete(threadId)
    const waiters = turnDoneWaiters.get(threadId)
    if (waiters) {
      for (const wake of [...waiters]) wake()
      turnDoneWaiters.delete(threadId)
    }
    // 回合收尾后才到的 btw 消息：接在历史末尾留给下一回合，并补写一次断点，不能丢
    const leftoverSteers = pendingSteers.get(threadId)
    if (leftoverSteers && leftoverSteers.length > 0) {
      for (const text of leftoverSteers.splice(0)) history.push(new HumanMessage(text))
      if (transcriptPath) saveRuntimeCheckpoint(transcriptPath, threadId, turnNum, history)
    }
    pendingSteers.delete(threadId)
    asyncTaskCancellers.delete(threadId)
  }
}

let shuttingDownMcpPool = false
function shutdownMcpPool(exitAfter: boolean): void {
  if (shuttingDownMcpPool) return
  shuttingDownMcpPool = true
  void closeAllPooledMcpServers().finally(() => {
    if (exitAfter) process.exit(0)
  })
}

registerInboundHandlers({
  onInbound,
  post,
  runTurn: executeTurn,
  runForceCompact: (msg) =>
    handleForceCompact(msg, {
      post,
      isTurnActive: (threadId) => activeTurns.has(threadId),
      getHistory: (threadId) => conversationHistories.get(threadId),
      getTurnCount: (threadId) => turnCounters.get(threadId),
      rememberHistory: (threadId, history) => rememberThread(conversationHistories, threadId, history)
    }),
  runSideQuestion: (msg) => handleSideQuestion(msg, post),
  shutdownMcpPool: () => shutdownMcpPool(true),
  activeTurns,
  conversationHistories,
  pendingSteers,
  asyncTaskCancellers,
  rememberThread,
  forgetThread,
  sessionPermissionGrants,
  setGlobalPermissionMode: (mode) => {
    globalPermissionMode = mode
  }
})

process.once('SIGTERM', () => shutdownMcpPool(true))
process.once('SIGINT', () => shutdownMcpPool(true))
process.once('beforeExit', () => shutdownMcpPool(false))

post({ type: 'ready' })
