import { app, ipcMain } from 'electron'
import { existsSync, statSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { resolve } from 'node:path'
import type { AgentDecision, AskAnswer, ImageEditAnswer, PlanReviewAnswer, PermissionMode, RuntimeInbound, RuntimeMcpServerSpec, RuntimeOutbound, UpdateState,
  PerspectiveCalibrationAnswer
} from '@shared/protocol'
import { IPC_CHANNELS, type DirectImagePayload, type SendMessagePayload, type SideAskPayload } from '@shared/ipc'
import type { MainIpcDeps } from './types'
import { sanitizePlanReviewAnswer } from '../planReviewAnswer'
import { isPathWithinRoot, samePath } from '@shared/workspacePaths'
import { resolveTextEmbedModelDir } from '../textEmbedModelService'
import { regSemanticPaths } from '../regSemanticIndex'
import {
  appendReviewFeedback,
  getReviewFeedbackStats,
  reviewFeedbackPath
} from '../reviewFeedback'
import { sanitizeReviewFeedbackPayload } from '@shared/reviewFeedback'
import { clearOutboundRecords, listOutboundRecords } from '../outboundLog'
import { broadcastAgentEvent, broadcastDirectImageProgress } from '../windowBroadcast'
import {
  clampBlendOpacity,
  clampChannelStrength,
  clampStoryboardShots,
  hasStyleTransferInput,
  modeMinRefs,
  normalizeAngles,
  normalizeBlendMode,
  normalizeChannelMode,
  normalizeGenerateMode,
  normalizePlanPalette,
  stylePresetById
} from '@shared/imageTaskPresets'

/** 智能体通信域：发送/恢复/中断 + 权限模式 + 更新服务 */
export function registerSystemIpc(deps: MainIpcDeps): void {
  const { store, runtimeHost, mcpManager, guards, requireKnownTask, assertAuthorizedReadPath } = deps

  /** 语义模型与侧车索引目录：随请求下发，运行时查询时无需再猜用户数据路径 */
  const semanticDirs = (): { textEmbedModelDir: string; regSemanticDir?: string } => {
    const userData = app.getPath('userData')
    const folder = store.resolveRegulationFolder()
    return {
      textEmbedModelDir: resolveTextEmbedModelDir(userData),
      ...(folder ? { regSemanticDir: regSemanticPaths(userData, folder).dir } : {})
    }
  }

  // updateService 在 whenReady 里先于本函数创建，这里只是防御
  const updateFallback = (): UpdateState => ({ status: 'disabled', currentVersion: app.getVersion() })
  ipcMain.handle(IPC_CHANNELS.UpdatesGetState, () => deps.updateService?.getState() ?? updateFallback())
  ipcMain.handle(IPC_CHANNELS.UpdatesCheck, () => deps.updateService?.check() ?? updateFallback())
  ipcMain.handle(IPC_CHANNELS.UpdatesDownload, () => deps.updateService?.download() ?? updateFallback())
  ipcMain.handle(IPC_CHANNELS.UpdatesCancelDownload, () => deps.updateService?.cancelDownload() ?? updateFallback())
  ipcMain.handle(IPC_CHANNELS.UpdatesInstall, (_e, options?: { force?: boolean }) => {
    return deps.updateService?.install(options) ?? { ok: false, reason: 'disabled' }
  })

  ipcMain.handle(IPC_CHANNELS.ReviewsSubmitFeedback, (_e, raw: unknown) => {
    const payload = sanitizeReviewFeedbackPayload(raw)
    if (!payload) return { ok: false }
    appendReviewFeedback(reviewFeedbackPath(app.getPath('userData')), payload)
    return { ok: true }
  })
  ipcMain.handle(IPC_CHANNELS.ReviewsFeedbackStats, () =>
    getReviewFeedbackStats(reviewFeedbackPath(app.getPath('userData')))
  )

  ipcMain.handle(IPC_CHANNELS.NetListOutbound, () => listOutboundRecords())
  ipcMain.handle(IPC_CHANNELS.NetClearOutbound, () => {
    clearOutboundRecords()
    return { ok: true }
  })

  ipcMain.handle(IPC_CHANNELS.AgentGetPermissionMode, () => store.getPermissionMode())
  // 渲染层重载（HMR / 刷新）会丢掉内存里的 running 标记，但主进程仍知道哪些会话在跑：
  // 初始化时回读一次，避免界面误判空闲、发送后被运行时以「已有任务正在执行」拒绝。
  ipcMain.handle(IPC_CHANNELS.AgentLiveThreads, () => [...deps.liveRuntimeThreads])
  ipcMain.handle(IPC_CHANNELS.AgentSetPermissionMode, (_e, mode: PermissionMode) => {
    const saved = store.setPermissionMode(mode)
    runtimeHost.send({ type: 'set_permission_mode', permissionMode: saved })
    return saved
  })

  ipcMain.handle(IPC_CHANNELS.AgentSend, async (event, payload: SendMessagePayload) => {
    const modelSettings = store.getModelSettings()
    const targetProfileId = payload.profileId || modelSettings.activeProfileId
    const resolvedProfile =
      modelSettings.profiles.find((p) => p.id === targetProfileId) ?? modelSettings.profiles[0]
    // 规范检索只查本地索引、不调用模型：没有任何模型配置时用占位 profile 也能跑
    const modelProfile =
      resolvedProfile ??
      (payload.regulationScope === 'retrieve'
        ? {
            id: 'local-regulation-retrieve',
            label: '本地规范检索',
            protocol: 'openai' as const,
            baseUrl: '',
            apiKey: '',
            model: 'local-regulation-retrieve'
          }
        : undefined)

    if (!modelProfile) {
      return {
        ok: false,
        error: '尚未配置模型，请在右下角「请配置模型」中选择已识别的配置，或打开设置填入 API Key。'
      }
    }
    // 规范检索只查本地索引、不调用模型，未配 Key 也应可用
    if (!modelProfile.apiKey.trim() && payload.regulationScope !== 'retrieve') {
      return {
        ok: false,
        error: '尚未配置模型 API Key，请在右下角「请配置模型」中选择已识别的配置，或打开设置填入 API Key。'
      }
    }

    let task = store.getTask(payload.threadId)
    if (!task) {
      if (!/^[a-zA-Z0-9_-]{1,128}$/.test(payload.threadId)) {
        return { ok: false, error: '任务标识不合法，无法创建本地对话文件' }
      }
      try {
        const rootDir = payload.rootDir ? guards().assertWorkspaceRoot(payload.rootDir) : undefined
        task = store.createTask({
          id: payload.threadId,
          title: payload.text.slice(0, 28),
          projectId: guards().assertKnownProjectId(payload.projectId) ?? null,
          rootDir
        })
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : '任务创建失败' }
      }
    }
    guards().assertWorkspaceRoot(task.rootDir)

    let attachments: import('@shared/protocol').AgentAttachment[] | undefined
    let conversationRefs = payload.conversationRefs
    try {
      attachments = payload.attachments?.map((attachment) => {
        const path = assertAuthorizedReadPath(attachment.path)
        if (!existsSync(path) || !statSync(path).isFile()) {
          throw new Error(`附件不存在或不是普通文件：${path}`)
        }
        return { ...attachment, path }
      })
      conversationRefs = payload.conversationRefs?.map((reference) => {
        const candidate = resolve(reference.path)
        const transcriptPath = store
          .listTasks()
          .map((knownTask) => store.getTranscriptPath(knownTask.id))
          .find((knownPath) => samePath(knownPath, candidate))
        if (
          !transcriptPath ||
          !isPathWithinRoot(store.getWorkspacesDir(), transcriptPath) ||
          !existsSync(transcriptPath) ||
          !statSync(transcriptPath).isFile()
        ) {
          throw new Error(`历史对话引用未通过授权校验：${candidate}`)
        }
        return { ...reference, path: transcriptPath }
      })
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : '附件路径未通过访问校验'
      }
    }

    let enabledMcpSpecs: RuntimeMcpServerSpec[] = []
    try {
      enabledMcpSpecs = await mcpManager.getEnabledSpecsWithHostState()
    } catch {
      // 连接器配置读取失败不应阻断发送，按「本轮无连接器」继续
    }
    if (attachments && attachments.length > 0) {
      store.addRecentFiles(
        attachments.map((a) => ({
          path: a.path,
          name: a.name,
          kind: a.kind,
          size: a.size
        }))
      )
    }
    const selectedMcpList =
      payload.mcp && payload.mcp.length > 0
        ? payload.mcp
        : enabledMcpSpecs.map((s) => ({ name: s.name, label: s.label }))

    const requestId = randomUUID()
    store.appendUserTurn({
      threadId: task.id,
      requestId,
      text: payload.text,
      attachments,
      annotations: payload.annotations,
      conversationRefs,
      mcp: selectedMcpList,
      sceneParam: payload.sceneParam
    })
    // 多窗口同步：把本轮用户消息广播给其它窗口（发起窗口本地已乐观追加，跳过它防重复）
    broadcastAgentEvent(
      {
        type: 'user_turn',
        requestId,
        threadId: task.id,
        text: payload.text,
        attachments,
        annotations: payload.annotations,
        conversationRefs,
        mcp: selectedMcpList,
        sceneParam: payload.sceneParam,
        createdAt: Date.now()
      },
      event.sender.id
    )

    deps.liveRuntimeThreads.add(task.id)
    deps.liveRequestIds.set(task.id, requestId)
    deps.threadModelChoice.set(task.id, { profileId: modelProfile.id, thinking: payload.thinking })
    runtimeHost.send({
      type: 'chat',
      requestId,
      threadId: task.id,
      text: payload.text,
      rootDir: task.rootDir,
      projectId: task.projectId,
      filelist: attachments?.map((a) => ({
        path: a.path,
        name: a.name,
        type: a.kind,
        size: a.size,
        role: a.role
      })),
      annotations: payload.annotations,
      conversationRefs,
      pptSelection: payload.pptSelection,
      transcriptPath: store.getTranscriptPath(task.id),
      sceneParam: payload.sceneParam,
      composerMode: payload.composerMode,
      regulationScope: payload.regulationScope,
      imageChannelId: payload.imageChannelId,
      mcp: selectedMcpList,
      mcpServers: enabledMcpSpecs,
      thinking: payload.thinking,
      permissionMode: store.getPermissionMode(),
      modelProfile,
      imageGenConfig: modelSettings.imageGen,
      visionConfig: modelSettings.vision,
      regulationFolder: store.resolveRegulationFolder(),
      // 综合入口固定走证据门槛；AI问答入口不强制补证；其余入口沿用设置
      regulationStrict:
        payload.regulationScope === 'comprehensive'
          ? true
          : payload.regulationScope === 'qa'
            ? false
            : modelSettings.regulation?.strictEvidence === true,
      ...semanticDirs(),
      documentFolder: modelSettings.documents?.folderPath,
      inspirationFolder: modelSettings.inspiration?.folderPath,
      clipModelDir: modelSettings.inspiration?.clipModelDir,
      webSearchConfig: modelSettings.webSearch,
      profile: payload.profile ?? 'ai-scheme-v1'
    })

    return { ok: true, requestId }
  })

  // 手动压缩上下文：组装运行时既有压缩机制的强制触发请求（modelProfile 口径与发送一致），
  // 不经任务发送链——不追加用户回合、不产生新回合，压缩结果由运行时直接回执。
  ipcMain.handle(IPC_CHANNELS.AgentForceCompact, async (_e, threadId: string) => {
    const task = store.getTask(threadId)
    if (!task) return { ok: false, compacted: false, reason: '任务不存在' }
    const modelSettings = store.getModelSettings()
    const modelProfile =
      modelSettings.profiles.find((p) => p.id === modelSettings.activeProfileId) ??
      modelSettings.profiles[0]
    if (!modelProfile || !modelProfile.apiKey.trim()) {
      return { ok: false, compacted: false, reason: '尚未配置模型 API Key，无法生成压缩摘要' }
    }
    return runtimeHost.forceCompact({
      threadId,
      rootDir: task.rootDir,
      transcriptPath: store.getTranscriptPath(threadId),
      modelProfile
    })
  })

  // 旁问：一次性模型调用。主进程只按当前激活渠道组装请求，不经任务发送链：
  // 问答只留在旁问面板，不写入主任务 turns、不改变主任务执行。
  ipcMain.handle(IPC_CHANNELS.AgentSideAsk, async (_e, payload: SideAskPayload) => {
    const modelSettings = store.getModelSettings()
    const modelProfile =
      modelSettings.profiles.find((p) => p.id === modelSettings.activeProfileId) ??
      modelSettings.profiles[0]
    if (!modelProfile || !modelProfile.apiKey.trim()) {
      return { ok: false, error: '尚未配置模型 API Key，请先在设置里配置模型渠道' }
    }
    const question = (payload?.question ?? '').trim()
    if (!question) return { ok: false, error: '问题为空' }
    return runtimeHost.sideAsk({
      threadId: payload.threadId ?? '',
      question,
      history: (payload.history ?? []).slice(-12),
      contextDigest: payload.contextDigest,
      modelProfile
    })
  })

  // btw 侧问加入主对话：写一条用户回合并让运行中的回合在下一步并入，不新起回合、不排队。
  // 与发送链的区别：不造占位助手回合、不触发队列；回合已结束时这条消息留给下一回合。
  ipcMain.handle(
    IPC_CHANNELS.AgentSteer,
    async (event, payload: { threadId: string; text: string; requestId: string }) => {
      const threadId = (payload?.threadId ?? '').trim()
      const text = (payload?.text ?? '').trim()
      if (!threadId || !store.getTask(threadId)) return { ok: false, error: 'Task not found' }
      if (!text) return { ok: false, error: 'Nothing to add' }
      const requestId = payload.requestId || randomUUID()
      store.appendSteerUserTurn({ threadId, requestId, text })
      // 多窗口同步：其它窗口（含任务独立窗口）补上这条用户消息（发起窗口已本地追加，跳过它）
      broadcastAgentEvent(
        { type: 'steer_turn', requestId, threadId, text, createdAt: Date.now() },
        event.sender.id
      )
      runtimeHost.send({ type: 'steer', requestId, threadId, text })
      return { ok: true }
    }
  )

  // 画布 AI 节点直连出图：不经自然语言 Agent。默认权限模式下需渲染端先取得用户确认。
  ipcMain.handle(IPC_CHANNELS.AgentDirectImage, async (_e, payload: DirectImagePayload) => {
    const mode = normalizeGenerateMode(payload?.mode)
    const prompt = (payload?.prompt ?? '').trim()
    if (mode === 'image' && !prompt) return { ok: false, error: '提示词为空' }
    if (mode === 'storyboard' && !prompt) return { ok: false, error: '请填写分镜故事或分镜描述' }
    const minRefs = modeMinRefs(mode)
    if (minRefs > 0 && (payload?.refPaths?.length ?? 0) < minRefs) {
      return {
        ok: false,
        error:
          minRefs >= 2
            ? `该生成类型需要至少连入 ${minRefs} 张参考图`
            : '该生成类型需要先连入一张参考图（底图）'
      }
    }
    const task = payload.threadId ? store.getTask(payload.threadId) : undefined
    if (!task?.rootDir) return { ok: false, error: '未找到任务工作区' }
    if (store.getPermissionMode() !== 'auto' && !payload.approved) {
      return { ok: false, needsApproval: true, error: '需要用户确认后才能出图' }
    }
    // 参考图：只放行已授权读路径中的图片文件，未授权/不存在/非图片一律丢弃（不阻断整体出图）
    const refPaths: string[] = []
    for (const raw of (payload.refPaths ?? []).slice(0, 32)) {
      if (refPaths.length >= 8) break
      try {
        const target = assertAuthorizedReadPath(raw)
        if (!existsSync(target) || !statSync(target).isFile()) continue
        if (!/\.(png|jpe?g|webp|gif|bmp)$/i.test(target)) continue
        refPaths.push(target)
      } catch {
        // 未授权路径直接跳过，避免把任意本地文件读进生图请求
      }
    }
    // 节点带参考图但全部不可读（或不足最少张数）：明确报错，避免静默退化成文生图（用户预期是图生图）
    const rawRefCount = payload.refPaths?.length ?? 0
    if ((rawRefCount > 0 && refPaths.length === 0) || (minRefs > 0 && refPaths.length < minRefs)) {
      return {
        ok: false,
        error:
          refPaths.length === 0
            ? '参考图不可读或不在授权范围内，已取消本次出图'
            : `参考图不可读或不在授权范围内（需要 ${minRefs} 张，可用 ${refPaths.length} 张），已取消本次出图`
      }
    }
    // 风格迁移：单图需预设或提示词；连入两张已授权参考图（底图 + 风格参考图）时可直接做风格复刻
    if (
      mode === 'styleTransfer' &&
      !hasStyleTransferInput({
        prompt,
        stylePreset: payload?.stylePreset,
        refCount: refPaths.length
      })
    ) {
      return {
        ok: false,
        error: '请选择灯光/风格预设或填写提示词；也可连入两张图（底图 + 风格参考图）做风格复刻'
      }
    }
    const modelSettings = store.getModelSettings()
    const modelProfile =
      modelSettings.profiles.find((p) => p.id === modelSettings.activeProfileId) ??
      modelSettings.profiles[0]
    return runtimeHost.directImage({
      rootDir: task.rootDir,
      prompt,
      refPaths: refPaths.length > 0 ? refPaths : undefined,
      imageName: payload.imageName,
      size: payload.size,
      batch: payload.batch,
      seed: payload.seed,
      negativePrompt: payload.negativePrompt,
      preferredImageChannelId: payload.imageChannelId,
      imageGenConfig: modelSettings.imageGen,
      modelProfile,
      mode,
      upscaleFactor: mode === 'upscale' ? (payload.upscaleFactor === 4 ? 4 : 2) : undefined,
      upscaleSharpen: mode === 'upscale' ? payload.upscaleSharpen !== false : undefined,
      stylePreset:
        (mode === 'styleTransfer' || mode === 'quickRender') && stylePresetById(payload.stylePreset)
          ? payload.stylePreset
          : undefined,
      angles: mode === 'multiAngle' ? normalizeAngles(payload.angles) : undefined,
      storyboardShots: mode === 'storyboard' ? clampStoryboardShots(payload.storyboardShots) : undefined,
      storyboardCollage: mode === 'storyboard' ? payload.storyboardCollage !== false : undefined,
      blendMode: mode === 'blend' ? normalizeBlendMode(payload.blendMode) : undefined,
      blendOpacity: mode === 'blend' ? clampBlendOpacity(payload.blendOpacity) : undefined,
      channelMode: mode === 'channelTransfer' ? normalizeChannelMode(payload.channelMode) : undefined,
      channelStrength:
        mode === 'channelTransfer' ? clampChannelStrength(payload.channelStrength) : undefined,
      planPalette: mode === 'planColorize' ? normalizePlanPalette(payload.planPalette) : undefined,
      threeViewConsistent:
        mode === 'furnitureThreeView' ? payload.threeViewConsistent === true : undefined
    }, payload.threadId, (progress) => {
      broadcastDirectImageProgress({ threadId: payload.threadId, progress })
    })
  })

  // 画布直连出图「停止」：按 threadId 找到在飞请求并下发取消
  ipcMain.handle(IPC_CHANNELS.AgentCancelDirectImage, (_e, payload: { threadId?: string }) => {
    if (payload?.threadId) runtimeHost.cancelDirectImage(payload.threadId)
  })

  const dispatchSuspendedResume = async (
    threadId: string,
    resolution: Extract<RuntimeInbound, { type: 'resume_suspended_turn' }>['resolution']
  ): Promise<void> => {
    const task = store.getTask(threadId)
    if (!task) return
    const transcript = store.readTranscript(threadId)
    const lastAssistant = [...transcript].reverse().find((t) => t.role === 'assistant')
    const requestId = lastAssistant?.requestId || randomUUID()

    const modelSettings = store.getModelSettings()
    const previousChoice = deps.threadModelChoice.get(threadId)
    const modelProfile =
      (previousChoice && modelSettings.profiles.find((p) => p.id === previousChoice.profileId)) ??
      modelSettings.profiles.find((p) => p.id === modelSettings.activeProfileId) ??
      modelSettings.profiles[0]

    if (!modelProfile || !modelProfile.apiKey.trim()) {
      const errEvent: RuntimeOutbound = {
        type: 'error',
        requestId,
        threadId,
        kind: 'preflight',
        message: 'Missing API Key on resume',
        userMessage: '尚未配置大模型 API Key，请先点击左下角「设置」填入 Key 后重试。'
      }
      store.applyRuntimeEventToTranscript(errEvent)
      broadcastAgentEvent(errEvent)
      return
    }

    let enabledMcpSpecs: RuntimeMcpServerSpec[] = []
    try {
      enabledMcpSpecs = await mcpManager.getEnabledSpecsWithHostState()
    } catch {
      // 连接器配置读取失败不应阻断发送，按「本轮无连接器」继续
    }
    store.clearPendingInteraction(threadId)
    deps.liveRuntimeThreads.add(threadId)
    deps.liveRequestIds.set(threadId, requestId)
    runtimeHost.send({
      type: 'resume_suspended_turn',
      requestId,
      threadId: task.id,
      rootDir: task.rootDir,
      projectId: task.projectId,
      transcriptPath: store.getTranscriptPath(task.id),
      mcpServers: enabledMcpSpecs,
      thinking: previousChoice?.thinking ?? true,
      permissionMode: store.getPermissionMode(),
      modelProfile,
      imageGenConfig: modelSettings.imageGen,
      visionConfig: modelSettings.vision,
      regulationFolder: store.resolveRegulationFolder(),
      regulationStrict: modelSettings.regulation?.strictEvidence === true,
      ...semanticDirs(),
      documentFolder: modelSettings.documents?.folderPath,
      inspirationFolder: modelSettings.inspiration?.folderPath,
      clipModelDir: modelSettings.inspiration?.clipModelDir,
      webSearchConfig: modelSettings.webSearch,
      profile: 'ai-scheme-v1',
      resolution
    })
  }

  ipcMain.handle(
    IPC_CHANNELS.AgentResume,
    (_e, payload: { threadId: string; decision: AgentDecision }) => {
      const task = requireKnownTask(payload.threadId)
      guards().assertWorkspaceRoot(task.rootDir)
      // R10：「全部允许」只对当前这一轮生效（由 runtime 按轮处理），不再改写全局权限设置
      if (!deps.liveRuntimeThreads.has(payload.threadId)) {
        void dispatchSuspendedResume(payload.threadId, { kind: 'interrupt', decision: payload.decision })
        return
      }
      store.clearPendingInteraction(payload.threadId)
      runtimeHost.send({
        type: 'resume',
        requestId: randomUUID(),
        threadId: payload.threadId,
        decision: payload.decision
      })
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.AgentUserAnswer,
    (_e, payload: { threadId: string; answers: AskAnswer[] }) => {
      const task = requireKnownTask(payload.threadId)
      guards().assertWorkspaceRoot(task.rootDir)
      if (!deps.liveRuntimeThreads.has(payload.threadId)) {
        void dispatchSuspendedResume(payload.threadId, { kind: 'ask_user', answers: payload.answers })
        return
      }
      store.clearPendingInteraction(payload.threadId)
      runtimeHost.send({
        type: 'user_answer',
        requestId: randomUUID(),
        threadId: payload.threadId,
        answers: payload.answers
      })
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.AgentImageEditAnswer,
    (_e, payload: { threadId: string; id: string; answer: ImageEditAnswer }) => {
      const task = requireKnownTask(payload.threadId)
      guards().assertWorkspaceRoot(task.rootDir)
      const answer: ImageEditAnswer = payload.answer.action === 'confirm'
        ? {
            ...payload.answer,
            imagePath: guards().assertWorkspacePath(payload.answer.imagePath, task.rootDir),
            ...(payload.answer.maskPath
              ? { maskPath: guards().assertWorkspacePath(payload.answer.maskPath, task.rootDir) }
              : {})
          }
        : payload.answer
      if (!deps.liveRuntimeThreads.has(payload.threadId)) {
        void dispatchSuspendedResume(payload.threadId, {
          kind: 'ask_image_edit',
          id: payload.id,
          answer
        })
        return
      }
      store.clearPendingInteraction(payload.threadId)
      runtimeHost.send({
        type: 'image_edit_answer',
        requestId: randomUUID(),
        threadId: payload.threadId,
        id: payload.id,
        answer
      })
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.AgentPerspectiveCalibrationAnswer,
    (_e, payload: { threadId: string; id: string; answer: PerspectiveCalibrationAnswer }) => {
      const task = requireKnownTask(payload.threadId)
      guards().assertWorkspaceRoot(task.rootDir)
      if (!deps.liveRuntimeThreads.has(payload.threadId)) {
        void dispatchSuspendedResume(payload.threadId, {
          kind: 'ask_perspective_calibration',
          id: payload.id,
          answer: payload.answer
        })
        return
      }
      store.clearPendingInteraction(payload.threadId)
      runtimeHost.send({
        type: 'perspective_calibration_answer',
        requestId: randomUUID(),
        threadId: payload.threadId,
        id: payload.id,
        answer: payload.answer
      })
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.AgentPlanReviewAnswer,
    (_e, payload: { threadId: string; id: string; answer: PlanReviewAnswer }) => {
      const task = requireKnownTask(payload.threadId)
      guards().assertWorkspaceRoot(task.rootDir)
      const answer = sanitizePlanReviewAnswer(payload.answer)
      if (!deps.liveRuntimeThreads.has(payload.threadId)) {
        void dispatchSuspendedResume(payload.threadId, {
          kind: 'ask_plan_review',
          id: payload.id,
          answer
        })
        return
      }
      store.clearPendingInteraction(payload.threadId)
      runtimeHost.send({
        type: 'plan_review_answer',
        requestId: randomUUID(),
        threadId: payload.threadId,
        id: payload.id,
        answer
      })
    }
  )

  ipcMain.handle(IPC_CHANNELS.AgentAbort, (_e, threadId: string) => {
    const task = requireKnownTask(threadId)
    guards().assertWorkspaceRoot(task.rootDir)
    store.clearPendingInteraction(threadId)
    if (!deps.liveRuntimeThreads.has(threadId)) {
      store.reconcileTranscriptOnRead(threadId, false)
      const transcript = store.readTranscript(threadId)
      const lastAssistant = [...transcript].reverse().find((t) => t.role === 'assistant')
      if (lastAssistant) {
        broadcastAgentEvent({
          type: 'aborted',
          requestId: lastAssistant.requestId,
          threadId,
          deliverables: (lastAssistant.role === 'assistant' ? lastAssistant.deliverables : undefined) ?? []
        } satisfies RuntimeOutbound)
      }
      return
    }
    runtimeHost.send({
      type: 'abort',
      requestId: randomUUID(),
      threadId
    })
  })

  // 取消本轮内某个后台异步子任务：任务只在本轮有效，轮次结束后运行时已统一取消
  ipcMain.handle(
    IPC_CHANNELS.AgentCancelAsyncTask,
    (_e, payload: { threadId: string; taskId: string }) => {
      const task = requireKnownTask(payload.threadId)
      guards().assertWorkspaceRoot(task.rootDir)
      if (!deps.liveRuntimeThreads.has(payload.threadId)) return
      runtimeHost.send({
        type: 'cancel_async_task',
        threadId: payload.threadId,
        taskId: payload.taskId
      })
    }
  )
}
