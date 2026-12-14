import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { AIMessage, BaseMessage, HumanMessage, SystemMessage, ToolMessage } from './modelAdapter'
import { DynamicStructuredTool } from './modelAdapter'
import { z } from 'zod'
import type {
  AgentDecision,
  AskAnswer,
  AskQuestion,
  ConversationRef,
  Deliverable,
  ImageEditAnswer,
  PlanReviewAnswer,
  InputFile,
  ModelAnnotationRef,
  ModelProviderProfile,
  PermissionMode,
  PptProposal,
  PptWorkbenchSelection,
  RuntimeInbound,
  RuntimeOutbound,
  SceneParam,
  TodoItem,
  TurnUsageStats,
  PerspectiveCalibrationAnswer
} from '@shared/protocol'
import type { SelectedMcpConnector } from '@shared/mcp'
import { editedPlanPath } from '@shared/planPaths'
import { installOutboundMonitor } from '@shared/outboundLog'
import { createChatModel } from './modelFactory'
import {
  asAiMessage,
  bindToolsToModel,
  concatAiChunks,
  extractStreamDeltas as extractAdapterStreamDeltas,
  readAiMessageFacts,
  toolInvokeConfig,
  type ToolBoundModel
} from './modelAdapter'
import { buildSkillContractReport, buildSubagentSystemPrompt, buildSupervisorSystemPrompt, discoverSkills, extractSubagentHiddenInstruction } from './prompts'
import {
  buildModelingPresetDirective,
  discoverModelingPresets,
  matchModelingPreset,
  resolvePresetsRoot,
  type ModelingPresetInfo
} from './presets'
import { toolDelta, toolLabel } from './toolMeta'
import { createTurnInteractions, PermissionRejectedError } from './turnInteraction'
import { createTurnTools } from './turnTools'
import { COMPOSER_MODE_LABELS, MODE_DROP_GROUPS } from './toolModePolicy'
import { prepareTurnContext } from './turnContext'
import { runRegulationRetrieveShortcut } from './turnRegulationSearch'
import { abortTurnByStepLimit, cleanupTurn, finishTurnNaturally, reportTurnError, type TurnOutcomeContext } from './turnOutcome'
import { detectExtraRuntimePaths, findPythonExe } from './runtimePaths'
import { createDeliverTool } from './tools/deliver'
import { createAskUserTool, formatAnswersForModel } from './tools/askUser'
import { createWorkspaceTools } from './tools/workspaceTools'
import { createImageTools, hasImageGenCapability, profileSeesImages, resolveVisionProfile, subagentModelProfile } from './tools/imageTools'
import { createLocalRegulationTools } from './tools/regulationTool'
import { createDocumentTools } from './tools/documentTool'
import { createSkillAuthoringTool } from './tools/skillAuthoringTool'
import { createPlanTools } from './tools/planTools'
import { createSearchInspirationTool } from './tools/inspirationTool'
import { createWebSearchTool } from './tools/webSearchTool'
import { createPptWorkbenchTool } from './tools/pptWorkbenchTool'
import { buildVideoResumeHint } from './tools/videoTaskLedger'
import {
  createAsyncSubagentTools,
  selectToolsForSubagentRole,
  type UsageDelta
} from './tools/asyncSubagents'
import {
  checkSingleMcpServer,
  closeAllPooledMcpServers,
  connectMcpServers,
  createDeferredMcpTools,
  getMcpQuarantineSnapshot,
  onMcpQuarantineChange,
  resetMcpQuarantine
} from './tools/mcpBridge'
import { TOOL_NAMES } from './tools/toolNames'
import {
  buildSystemMessage,
  compactHistoryIfNeeded,
  degradeToolImageBlocks,
  loadRuntimeCheckpoint,
  offloadLargeToolOutput,
  sanitizeHistoryForResume,
  saveRuntimeCheckpoint,
  serializeContent,
  splitToolImageBlocks,
  type PendingSuspension
} from './checkpoint'
import { shouldNudgeRegulationEvidence } from './regulationGate'
import { distillProjectMemory } from './distiller'
import { directImageJobs, runDirectImage } from './directImage'
import { DiagnosticRecorder, formatDiagnosticHint } from './diagnostics'
import { resolveToolCallId } from './tools/callId'
import { createProjectProfileTool } from './tools/projectProfileTool'
import { createProjectSchemeTool } from './tools/projectSchemeTool'
import { createImageReviewTool } from './tools/imageReviewTool'
import { createImageDescriber } from './tools/imageDescribe'
import { applyMetaToProfile, emptyProfile, loadProjectProfile, projectProfilePath, summarizeProfile } from './projectProfile'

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

function lastAiText(history: BaseMessage[]): string {
  for (let i = history.length - 1; i >= 0; i--) {
    const m = history[i]
    if (m._getType() !== 'ai') continue
    const c = m.content as unknown
    const text =
      typeof c === 'string'
        ? c
        : Array.isArray(c)
          ? c
              .map((part) =>
                part && typeof part === 'object' && (part as { type?: string }).type === 'text'
                  ? String((part as { text?: unknown }).text ?? '')
                  : ''
              )
              .join('')
          : ''
    if (text.trim()) return text.trim()
  }
  return ''
}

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

interface PendingApproval {
  resolve: (decision: AgentDecision) => void
  reject: (err: Error) => void
}

interface PendingClarification {
  resolve: (answers: AskAnswer[]) => void
  reject: (err: Error) => void
}

interface PendingPerspectiveCalibration {
  id: string
  resolve: (answer: PerspectiveCalibrationAnswer) => void
  reject: (err: Error) => void
}

interface PendingImageEdit {
  id: string
  resolve: (answer: ImageEditAnswer) => void
  reject: (err: Error) => void
}

interface PendingPlanReview {
  id: string
  resolve: (answer: PlanReviewAnswer) => void
  reject: (err: Error) => void
}

interface ActiveTurnState {
  requestId: string
  threadId: string
  abortController: AbortController
  pendingApproval: PendingApproval | null
  pendingClarification: PendingClarification | null
  pendingImageEdit: PendingImageEdit | null
  pendingPerspectiveCalibration: PendingPerspectiveCalibration | null
  pendingPlanReview: PendingPlanReview | null
  deliverables: Deliverable[]
  /** 本轮权限模式：「全部允许」只提升当前这一轮，不影响其他会话 */
  permissionMode: PermissionMode
  /** 终态事件已发出、正在收尾（落盘 / 关 MCP）：此时新消息应等槽位释放，而不是报「已有任务在执行」 */
  finishing: boolean
}

let globalPermissionMode: PermissionMode = 'default'
/** 会话级授权：用户在某会话点过「始终允许」后，该会话后续轮次延续 auto，直到用户显式降回 default。
 *  与 turnState.permissionMode 的区别：那个只提升当前轮，这个跨轮保持（对齐知末 session-permission-grants）。 */
const sessionPermissionGrants = new Set<string>()
const conversationHistories = new Map<string, BaseMessage[]>()
const turnCounters = new Map<string, number>()
const activeTurns = new Map<string, ActiveTurnState>()
/** btw 侧问加入主对话：等回合走到下一步（工具结果已落历史）再并入，避免插进 tool_calls 与 ToolMessage 之间 */
const pendingSteers = new Map<string, string[]>()
/** 每个会话当前轮的后台异步子任务取消器：前端卡片「取消」按 taskId 调用 */
const asyncTaskCancellers = new Map<string, (taskId: string) => void>()
/** 回合收尾（落盘 / 关 MCP）期间到达的新消息：在此等槽位释放，避免误报「已有任务在执行」 */
const turnDoneWaiters = new Map<string, Set<() => void>>()
/** 收尾有 10s 上限（见 turnOutcome.closeWithTimeout），等待留出余量 */
const TURN_SLOT_WAIT_MS = 15_000

function waitForTurnSlot(threadId: string, timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const waiters = turnDoneWaiters.get(threadId) ?? new Set<() => void>()
    const wake = (): void => {
      if (timer) clearTimeout(timer)
      waiters.delete(wake)
      if (waiters.size === 0) turnDoneWaiters.delete(threadId)
      resolve(true)
    }
    waiters.add(wake)
    turnDoneWaiters.set(threadId, waiters)
    timer = setTimeout(() => {
      waiters.delete(wake)
      if (waiters.size === 0) turnDoneWaiters.delete(threadId)
      resolve(false)
    }, timeoutMs)
  })
}

/** 最多缓存多少个会话的上下文；超出后淘汰最久未使用的 threadId */
const MAX_CACHED_THREADS = 20

function rememberThread<T>(map: Map<string, T>, threadId: string, value: T): void {
  map.delete(threadId)
  map.set(threadId, value)
  while (map.size > MAX_CACHED_THREADS) {
    const oldest = map.keys().next().value
    if (oldest === undefined || oldest === threadId) break
    map.delete(oldest)
  }
}

/** 任务被删除时由主进程通知，释放该会话的上下文与轮次计数 */
function forgetThread(threadId: string): void {
  conversationHistories.delete(threadId)
  turnCounters.delete(threadId)
}

/** 主模型能看图、但接口不允许工具结果带图片（OpenAI Chat Completions）时，每步最多补发几张图 */
const MAX_FORWARDED_IMAGES_PER_STEP = 4

export async function runAgentLoop(params: {
  model: ReturnType<typeof createChatModel>
  systemPrompt: string
  history: BaseMessage[]
  tools: DynamicStructuredTool[]
  signal: AbortSignal
  maxIterations?: number
  offloadRootDir?: string
  /** 出错时把诊断写进 <root>/.design-agent/diagnostics/ */
  diagnosticsRoot?: string
  /** 复用调用方的记录器，好让外层 catch 拿到本轮的工具轨迹 */
  diagnosticRecorder?: DiagnosticRecorder
  enableAnthropicCache?: boolean
  /** 用于判断该接口能否接收工具结果里的图片块 */
  profile?: ModelProviderProfile
  compactContext?: {
    rootDir: string
    profile: ModelProviderProfile
    onCompacted?: (summary: string) => void
  }
  onUsage?: (delta: UsageDelta) => void
  onToken: (delta: string) => void
  onReasoning: (delta: string) => void
  onToolStart: (id: string, name: string, args: Record<string, unknown>) => void
  onToolEnd: (id: string, name: string, ok: boolean, toolData: unknown) => void
  takeRecordedToolData: (id: string) => unknown
  /** 严格证据模式：正文引用规范但未登记证据时补一轮 */
  regulationStrict?: boolean
  /** 本轮规范检索/证据登记状态（由工具层写入） */
  regulationEvidence?: { searched: boolean; submitted: boolean }
  /** btw 侧问加入主对话的待并消息：在每步模型调用前并入 history（工具结果已落盘的安全点） */
  steerQueue?: string[]
}): Promise<{ completedNaturally: boolean }> {
  const { model, systemPrompt, history, tools, signal, maxIterations = 80, compactContext } = params
  const toolImagesSupported = params.profile
    ? params.profile.protocol === 'anthropic' || Boolean(params.profile.useResponsesApi)
    : true
  // 接口不收工具结果里的图片时，能看图的主模型改走“用户消息补发图片”
  const forwardToolImages =
    !toolImagesSupported && profileSeesImages(params.profile)
  const toolMap = new Map(tools.map((t) => [t.name, t]))
  const diagnostics = params.diagnosticRecorder ?? new DiagnosticRecorder(params.diagnosticsRoot)
  let lastBoundCount = -1
  let boundModel: ToolBoundModel | null = null
  let completedNaturally = false
  /** 严格证据模式只补一次，避免模型卡在登记步骤反复循环 */
  let regulationEvidenceNudged = false

  for (let step = 0; step < maxIterations; step++) {
    signal.throwIfAborted()

    // btw 侧问加入主对话：上一步的工具结果都已落进 history，此刻并入不会拆散 tool_calls/ToolMessage
    if (params.steerQueue && params.steerQueue.length > 0) {
      for (const text of params.steerQueue.splice(0)) {
        history.push(new HumanMessage(text))
      }
    }

    // 若 tool_search 动态加载了新 MCP 工具，即时重绑工具集
    if (tools.length !== lastBoundCount || !boundModel) {
      for (const t of tools) toolMap.set(t.name, t)
      boundModel = bindToolsToModel(model, tools)
      lastBoundCount = tools.length
    }

    if (compactContext) {
      const res = await compactHistoryIfNeeded({
        rootDir: compactContext.rootDir,
        systemPrompt,
        history,
        profile: compactContext.profile
      })
      if (res.compacted) {
        compactContext.onCompacted?.(res.archivePath ?? '')
      }
    }

    const streamOnce = async (): Promise<AIMessage | null> => {
      // 压缩摘要等 SystemMessage 合并进系统提示词，保证发送给模型的消息里只有开头一条 system
      const extraSystem = history
        .filter((m) => m._getType() === 'system')
        .map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content)))
        .join('\n\n')
      const sysMsg = buildSystemMessage(
        extraSystem ? `${systemPrompt}\n\n${extraSystem}` : systemPrompt,
        Boolean(params.enableAnthropicCache)
      )
      const messages: BaseMessage[] = [sysMsg, ...history.filter((m) => m._getType() !== 'system')]
      const stream = await boundModel!.stream(messages, { signal })
      let agg: AIMessage | null = null
      for await (const chunk of stream) {
        signal.throwIfAborted()
        const aiChunk = asAiMessage(chunk)
        if (!aiChunk) continue
        const { textDelta, reasoningDelta } = extractAdapterStreamDeltas(aiChunk)
        if (reasoningDelta) params.onReasoning(reasoningDelta)
        if (textDelta) params.onToken(textDelta)
        agg = concatAiChunks(agg, aiChunk)
      }
      return agg
    }

    let aggregated: AIMessage | null = null
    try {
      aggregated = await streamOnce()
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      if (
        compactContext &&
        !signal.aborted &&
        // Anthropic 溢出报 "prompt is too long: N tokens > M maximum context"，
        // 此前漏匹配导致 Claude 渠道溢出后不压缩重试、整轮失败
        /(context.*length|maximum context|too many tokens|token limit|prompt is too long)/i.test(msg)
      ) {
        const res = await compactHistoryIfNeeded({
          rootDir: compactContext.rootDir,
          systemPrompt,
          history,
          profile: compactContext.profile,
          force: true
        })
        if (res.compacted) {
          compactContext.onCompacted?.(res.archivePath ?? '')
          aggregated = await streamOnce()
        } else {
          throw err
        }
      } else {
        throw err
      }
    }

    if (!aggregated) {
      completedNaturally = true
      break
    }
    history.push(aggregated)

    const facts = readAiMessageFacts(aggregated)
    if (facts.usage && params.onUsage) {
      const { inputTokens: inp, outputTokens: outp, cacheReadTokens: cacheRead, cacheCreationTokens: cacheCreate, totalTokens: total } = facts.usage
      if (inp > 0 || outp > 0 || total > 0) {
        params.onUsage({
          inputTokens: inp,
          outputTokens: outp,
          cacheReadTokens: cacheRead,
          cacheCreationTokens: cacheCreate,
          totalTokens: total
        })
      }
    }

    const toolCalls = facts.toolCalls
    const invalidCalls = facts.invalidToolCalls

    if (toolCalls.length === 0 && invalidCalls.length === 0) {
      // 严格证据模式（设置项，默认关闭）：正文出现 <source> 引用但本轮从未登记证据时，
      // 补一轮让模型先核实并登记。只补一次；未开启时保持原有软门槛（正文芯片标「未核实」）。
      const finalText = serializeContent(aggregated.content)
      if (
        shouldNudgeRegulationEvidence({
          strict: params.regulationStrict,
          nudged: regulationEvidenceNudged,
          evidence: params.regulationEvidence,
          text: finalText
        })
      ) {
        regulationEvidenceNudged = true
        history.push(
          new HumanMessage(
            '（系统校验）本轮正文包含 <source> 规范引用，但还没有调用 submit_regulation_evidence 登记证据。请先用 retrieve_regulation_chunks 核实，再调用 submit_regulation_evidence 登记；无法核实的条号不要引用。'
          )
        )
        continue
      }
      completedNaturally = true
      break
    }

    for (const inv of invalidCalls) {
      const callId = inv.id || `invalid_${randomUUID().slice(0, 8)}`
      const callName = inv.name || 'unknown_tool'
      params.onToolStart(callId, callName, { raw: inv.args ?? '' })
      params.onToolEnd(callId, callName, false, null)
      diagnostics.note(callName, false, '参数 JSON 解析失败')
      const diag = diagnostics.record({
        kind: 'invalid-args',
        tool: callName,
        message: `工具 "${callName}" 参数 JSON 解析失败（${inv.error ?? '语法不合法'}）`
      })
      history.push(
        new ToolMessage({
          tool_call_id: callId,
          name: callName,
          content: `工具 "${callName}" 参数 JSON 解析失败（${inv.error ?? '语法不合法'}），请修正为合法 JSON 参数后重试。${formatDiagnosticHint(diag)}`,
          status: 'error'
        })
      )
    }

    const forwardedImages: Array<{ name: string; image: unknown }> = []
    for (const tc of toolCalls) {
      signal.throwIfAborted()
      const callId = tc.id || `call_${randomUUID().slice(0, 8)}`
      const callName = tc.name
      const callArgs = tc.args

      params.onToolStart(callId, callName, callArgs)

      const targetTool = toolMap.get(callName)
      if (!targetTool) {
        const errMsg = `未找到工具 "${callName}"，请从已注册工具中选择。`
        params.onToolEnd(callId, callName, false, null)
        diagnostics.note(callName, false, '未找到工具')
        diagnostics.record({ kind: 'unknown-tool', tool: callName, args: callArgs, message: errMsg })
        history.push(
          new ToolMessage({
            tool_call_id: callId,
            name: callName,
            content: errMsg,
            status: 'error'
          })
        )
        continue
      }

      try {
        const rawOutput = await targetTool.invoke(callArgs, toolInvokeConfig(callId, signal))
        const safeOutput = params.offloadRootDir
          ? offloadLargeToolOutput({
              rootDir: params.offloadRootDir,
              toolCallId: callId,
              toolName: callName,
              output: rawOutput
            })
          : rawOutput
        const recorded = params.takeRecordedToolData(callId)
        params.onToolEnd(callId, callName, true, recorded ?? null)
        diagnostics.note(callName, true)
        let toolContent: unknown = safeOutput
        if (forwardToolImages) {
          const split = splitToolImageBlocks(safeOutput)
          toolContent = split.content
          for (const image of split.images) forwardedImages.push({ name: callName, image })
        } else {
          toolContent = degradeToolImageBlocks(safeOutput, toolImagesSupported)
        }
        history.push(
          new ToolMessage({
            tool_call_id: callId,
            name: callName,
            content: toolContent as never
          })
        )
      } catch (err) {
        if (signal.aborted || err instanceof PermissionRejectedError) {
          params.onToolEnd(callId, callName, false, null)
          throw err
        }
        const msg = err instanceof Error ? err.message : String(err)
        params.onToolEnd(callId, callName, false, null)
        diagnostics.note(callName, false, msg)
        const diag = diagnostics.record({
          kind: 'tool-error',
          tool: callName,
          args: callArgs,
          message: msg
        })
        history.push(
          new ToolMessage({
            tool_call_id: callId,
            name: callName,
            content: `工具执行出错：${msg}${formatDiagnosticHint(diag)}`,
            status: 'error'
          })
        )
      }
    }
    // 所有工具结果都写完之后才能插入用户消息（OpenAI 要求 tool 消息紧跟在带 tool_calls 的助手消息后）
    if (forwardedImages.length > 0) {
      const kept = forwardedImages.slice(-MAX_FORWARDED_IMAGES_PER_STEP)
      const dropped = forwardedImages.length - kept.length
      history.push(
        new HumanMessage({
          content: [
            {
              type: 'text',
              text: `[系统转交] 以下是上一步工具（${[...new Set(kept.map((x) => x.name))].join('、')}）读取到的图片，共 ${kept.length} 张${
                dropped > 0 ? `（另有 ${dropped} 张较早的图片未转交，需要时请重新读取）` : ''
              }。这不是用户的新指令，请结合图片继续当前任务。`
            },
            ...kept.map((x) => x.image)
          ] as never
        })
      )
    }
  }
  return { completedNaturally }
}

function isDirectImageGenerationIntent(text: string): boolean {
  const t = text.trim()
  if (!t) return false
  // P2：去掉过宽的“来”“出”，避免“接下来分析这张图片”“读出这张照片上的尺寸”被误判为生图
  const asksImage =
    /(生成|画|渲染|制作|做|改成|改为|换成|出一?[张版套幅个]|来一?[张版套幅个])\S{0,10}(效果图|夜景图|日景图|黄昏图|鸟瞰图|彩平图|透视图|人视图|意向图|概念图|实景图|方案图|图片|照片)|改图|出图|生图|文生图|图生图|垫图出图/i.test(
      t
    )
  if (!asksImage) return false
  // 若用户明确还要纯 CAD 尺寸分析、规范核查、文档生成或三维软件建模，不直接拦截
  const asksOtherDeliverable =
    /(三维建模|建模型|白模|sketchup|blender|rhino|3ds\s*max|ppt|pptx|word|docx|excel|xlsx|pdf|规范|条文|核查|面积表|尺寸表|分析|识别|读取|读出|看看|看一下|标注|尺寸|测量|说明|解释|描述|重命名|文件名)/i.test(
      t
    )
  return !asksOtherDeliverable
}

function buildProjectContext(
  rootDir: string,
  projectId: string | null,
  skillsRoot: string,
  profile: 'ai-scheme-v1' | 'default' | undefined,
  imageGenCapability?: { enabled: boolean; modelName: string },
  presets?: ModelingPresetInfo[],
  visionReview?: boolean
): { projectMemoryFile: string; projectProfileFile: string; systemPrompt: string } {
  const skillsOverlayRoot = process.env.DESIGN_AGENT_SKILLS_OVERLAY_ROOT || ''
  const skills = discoverSkills(skillsRoot, skillsOverlayRoot || undefined)
  // 技能契约校验（A+ 隔离）：契约破坏的技能已从目录剔除，这里把清单打到 stderr（主进程 appLogger 会收进时间线）
  const broken = buildSkillContractReport(skills)
  if (broken.length > 0) {
    console.error(
      `[skills] ${broken.length} 个技能契约校验失败，已从技能目录降级剔除：${broken
        .map((b) => `${b.name}(缺: ${b.missingTools.join(', ')})`)
        .join('；')}`
    )
  }
  const resolvedPresets = presets ?? discoverModelingPresets(undefined, skillsRoot)
  const workspacesBase = process.env.DESIGN_AGENT_WORKSPACES_DIR || join(rootDir, '.design-agent-workspaces')
  const projectMemoryFile = projectId
    ? join(workspacesBase, projectId, 'memory.md')
    : join(rootDir, '.design-agent', 'memory.md')
  const projectDecisionsFile = projectId
    ? join(workspacesBase, projectId, 'project_decisions.md')
    : join(rootDir, '.design-agent', 'project_decisions.md')
  const projectMetaFile = projectId ? join(workspacesBase, projectId, 'project-meta.json') : ''
  const charterFile = join(rootDir, 'DESIGN-AGENT.md')

  const charterParts: string[] = []
  if (existsSync(charterFile)) charterParts.push(readFileSync(charterFile, 'utf8'))
  const projectCharter = charterParts.length > 0 ? charterParts.join('\n\n') : undefined

  const memChunks: string[] = []
  if (existsSync(projectMemoryFile)) memChunks.push(readFileSync(projectMemoryFile, 'utf8'))
  if (existsSync(projectDecisionsFile)) memChunks.push(readFileSync(projectDecisionsFile, 'utf8'))
  const projectMemory = memChunks.length > 0 ? memChunks.join('\n\n') : undefined
  const projectProfileFile = projectProfilePath(projectMemoryFile)
  const profileData = loadProjectProfile(projectProfileFile)
  // 兼容旧版 project-meta.json：尚未迁移的项目把基本档案并入内存里的档案一起注入
  let effectiveProfile = profileData
  if (!effectiveProfile && projectMetaFile && existsSync(projectMetaFile)) {
    try {
      const legacyMeta = JSON.parse(readFileSync(projectMetaFile, 'utf8')) as import('@shared/ipc').ProjectMeta
      effectiveProfile = applyMetaToProfile(emptyProfile(), legacyMeta)
    } catch {
      // ignore
    }
  }
  const projectProfile = effectiveProfile ? summarizeProfile(effectiveProfile) : undefined
  const globalPrefsFile = process.env.DESIGN_AGENT_GLOBAL_PREFS || ''
  const globalPreferences =
    globalPrefsFile && existsSync(globalPrefsFile) ? readFileSync(globalPrefsFile, 'utf8') : undefined

  return {
    projectMemoryFile,
    projectProfileFile,
    systemPrompt: buildSupervisorSystemPrompt({
      rootDir,
      skillsRoot,
      skills,
      presets: resolvedPresets,
      profile,
      projectMemory,
      projectCharter,
      projectProfile,
      globalPreferences,
      imageGenCapability,
      visionReview
    })
  }
}

async function applySuspendedResolution(params: {
  requestId: string
  threadId: string
  rootDir: string
  history: BaseMessage[]
  pendingSuspension: PendingSuspension | undefined
  resolution: Extract<RuntimeInbound, { type: 'resume_suspended_turn' }>['resolution']
  allTools: DynamicStructuredTool[]
  mcpTools: DynamicStructuredTool[] | undefined
  signal: AbortSignal
  setCurrentActiveToolCallId: (id: string) => void
  setApprovedSuspendedCallId: (id: string | null) => void
  takeRecordedToolData: (id: string) => unknown
}): Promise<void> {
  const {
    requestId,
    threadId,
    rootDir,
    history,
    pendingSuspension,
    resolution,
    allTools,
    mcpTools,
    signal,
    setCurrentActiveToolCallId,
    setApprovedSuspendedCallId,
    takeRecordedToolData
  } = params

  if (!pendingSuspension) return

  if (resolution.kind === 'interrupt') {
    const decision = resolution.decision
    if (decision.type === 'reject') {
      const reason = decision.message || '用户拒绝了该操作'
      post({
        type: 'tool-result',
        requestId,
        threadId,
        id: pendingSuspension.toolCallId,
        name: pendingSuspension.toolName,
        ok: false,
        toolData: null
      })
      history.push(
        new ToolMessage({
          tool_call_id: pendingSuspension.toolCallId,
          name: pendingSuspension.toolName,
          content: reason,
          status: 'error'
        })
      )
      throw new PermissionRejectedError(reason)
    }

    let targetTool = allTools.find((t) => t.name === pendingSuspension.toolName)
    if (!targetTool && mcpTools) {
      const deferredMatch = mcpTools.find((t) => t.name === pendingSuspension.toolName)
      if (deferredMatch) {
        allTools.push(deferredMatch)
        targetTool = deferredMatch
      }
    }

    if (!targetTool) {
      post({
        type: 'tool-result',
        requestId,
        threadId,
        id: pendingSuspension.toolCallId,
        name: pendingSuspension.toolName,
        ok: false,
        toolData: null
      })
      history.push(
        new ToolMessage({
          tool_call_id: pendingSuspension.toolCallId,
          name: pendingSuspension.toolName,
          content: `恢复执行失败：未找到工具 "${pendingSuspension.toolName}"。`,
          status: 'error'
        })
      )
      return
    }

    setApprovedSuspendedCallId(pendingSuspension.toolCallId)
    setCurrentActiveToolCallId(pendingSuspension.toolCallId)
    try {
      const rawOutput = await targetTool.invoke(pendingSuspension.args, toolInvokeConfig(pendingSuspension.toolCallId, signal))
      const safeOutput = offloadLargeToolOutput({
        rootDir,
        toolCallId: pendingSuspension.toolCallId,
        toolName: pendingSuspension.toolName,
        output: rawOutput
      })
      const recorded = takeRecordedToolData(pendingSuspension.toolCallId)
      post({
        type: 'tool-result',
        requestId,
        threadId,
        id: pendingSuspension.toolCallId,
        name: pendingSuspension.toolName,
        ok: true,
        toolData: recorded ?? null
      })
      history.push(
        new ToolMessage({
          tool_call_id: pendingSuspension.toolCallId,
          name: pendingSuspension.toolName,
          content: typeof safeOutput === 'string' ? safeOutput : (safeOutput as never)
        })
      )
    } catch (err) {
      if (signal.aborted || err instanceof PermissionRejectedError) {
        post({
          type: 'tool-result',
          requestId,
          threadId,
          id: pendingSuspension.toolCallId,
          name: pendingSuspension.toolName,
          ok: false,
          toolData: null
        })
        throw err
      }
      const errMsg = err instanceof Error ? err.message : String(err)
      post({
        type: 'tool-result',
        requestId,
        threadId,
        id: pendingSuspension.toolCallId,
        name: pendingSuspension.toolName,
        ok: false,
        toolData: null
      })
      history.push(
        new ToolMessage({
          tool_call_id: pendingSuspension.toolCallId,
          name: pendingSuspension.toolName,
          content: `工具执行出错：${errMsg}`,
          status: 'error'
        })
      )
    } finally {
      setCurrentActiveToolCallId('')
      setApprovedSuspendedCallId(null)
    }
    return
  }

  if (resolution.kind === 'ask_user') {
    if (pendingSuspension.toolName === '__host_readiness__') return
    const questions = Array.isArray(pendingSuspension.args?.questions)
      ? (pendingSuspension.args.questions as AskQuestion[])
      : []
    post({
      type: 'tool-result',
      requestId,
      threadId,
      id: pendingSuspension.toolCallId,
      name: pendingSuspension.toolName,
      ok: true,
      toolData: {
        kind: 'ask_user',
        questions,
        answers: resolution.answers
      }
    })
    history.push(
      new ToolMessage({
        tool_call_id: pendingSuspension.toolCallId,
        name: pendingSuspension.toolName,
        content: formatAnswersForModel(resolution.answers)
      })
    )
    return
  }

  if (resolution.kind === 'ask_plan_review') {
    // 审核框挂起时应用被关掉了：工具函数已经不在了，这里只把结果交给模型，由它调 plan_revise / plan_extract 接着做
    const planPath = typeof pendingSuspension.args?.plan_path === 'string' ? pendingSuspension.args.plan_path : ''
    const ans = resolution.answer
    let content: string
    let result: 'confirmed' | 'cancelled' | 'reextract' = 'cancelled'
    if (ans.action === 'confirm' && planPath) {
      const edited = editedPlanPath(planPath)
      writeFileSync(edited, JSON.stringify(ans.plan, null, 1) + '\n', 'utf8')
      result = 'confirmed'
      content = `用户已在审核框里确认修改，编辑后的平面保存在 ${edited.replace(/\\/g, '/')}。请调用 plan_revise（plan=${planPath.replace(/\\/g, '/')}，edited=上述文件）合入修改，再按合入结果继续。`
    } else if (ans.action === 'reextract') {
      result = 'reextract'
      const listing = Object.entries(ans.layers)
        .filter(([, names]) => names.length > 0)
        .map(([role, names]) => `${role}=${names.join(',')}`)
        .join('；')
      content = `用户要求按新的图层用途重新识别：${listing || '（未指定）'}。请用 plan_extract 带上这些图层参数和 force=true 重新提取到同一路径，再调用 review_plan 让用户审核。`
    } else {
      content = '用户取消了平面审核，plan.json 未改动。请询问用户是按自动识别结果继续，还是先修改图纸。'
    }
    post({
      type: 'tool-result',
      requestId,
      threadId,
      id: pendingSuspension.toolCallId,
      name: pendingSuspension.toolName,
      ok: true,
      toolData: { kind: 'review_plan', planPath, result }
    })
    history.push(
      new ToolMessage({
        tool_call_id: pendingSuspension.toolCallId,
        name: pendingSuspension.toolName,
        content
      })
    )
    return
  }

  if (resolution.kind === 'ask_image_edit') {
    const hint = typeof pendingSuspension.args?.hint === 'string' ? pendingSuspension.args.hint : ''
    const rawPath =
      typeof pendingSuspension.args?.image_path === 'string' ? pendingSuspension.args.image_path : ''
    const ans = resolution.answer
    const editedPath = ans.action === 'confirm' ? ans.imagePath : undefined
    const maskPath = ans.action === 'confirm' ? ans.maskPath : undefined
    const confirmed = Boolean(editedPath)
    post({
      type: 'tool-result',
      requestId,
      threadId,
      id: pendingSuspension.toolCallId,
      name: pendingSuspension.toolName,
      ok: true,
      toolData: confirmed
        ? {
            kind: 'ask_image_edit',
            hint,
            sourcePath: rawPath,
            editedPath,
            ...(maskPath ? { maskPath } : {}),
            result: 'confirmed'
          }
        : {
            kind: 'ask_image_edit',
            hint,
            sourcePath: rawPath,
            result: 'cancelled'
          }
    })
    const maskNote = maskPath
      ? `；局部 mask（透明区=待编辑区）保存在：${maskPath.replace(/\\/g, '/')}`
      : ''
    history.push(
      new ToolMessage({
        tool_call_id: pendingSuspension.toolCallId,
        name: pendingSuspension.toolName,
        content: confirmed
          ? `用户已完成图片局部标注，标注预览保存在：${editedPath!.replace(/\\/g, '/')}（原图：${rawPath.replace(/\\/g, '/')}）${maskNote}。请调用 edit_image_with_ref：reference_image_path 用原图${maskPath ? '、mask_image_path 用该 mask' : ''}；可用 read_file 查看标注预览确认选区。`
          : '用户取消了本次图片标注操作，请询问用户是否改为文字描述或终止修改。'
      })
    )
  }

  if (resolution.kind === 'ask_perspective_calibration') {
    const hint = typeof pendingSuspension.args?.hint === 'string' ? pendingSuspension.args.hint : ''
    const rawPath =
      typeof pendingSuspension.args?.image_path === 'string' ? pendingSuspension.args.image_path : ''
    const ans = resolution.answer
    const confirmed = ans.action === 'confirm'
    post({
      type: 'tool-result',
      requestId,
      threadId,
      id: pendingSuspension.toolCallId,
      name: pendingSuspension.toolName,
      ok: true,
      toolData: confirmed
        ? {
            kind: 'ask_perspective_calibration',
            hint,
            imagePath: rawPath,
            result: 'confirmed',
            lines: ans.lines,
            knownMm: ans.knownMm,
            imageWidth: ans.imageWidth,
            imageHeight: ans.imageHeight
          }
        : { kind: 'ask_perspective_calibration', hint, imagePath: rawPath, result: 'cancelled' }
    })
    history.push(
      new ToolMessage({
        tool_call_id: pendingSuspension.toolCallId,
        name: pendingSuspension.toolName,
        content: confirmed
          ? `用户已完成四点透视标定，四条边界线（像素坐标，原图 ${ans.imageWidth}×${ans.imageHeight}）：${JSON.stringify(ans.lines)}。请把该结果交给 calibrate_perspective 换算消失点与比例，不要自行估算。`
          : '用户取消了透视标定，请改为询问关键尺寸或终止建模。'
      })
    )
  }
}

/** 单轮步数上限自动暂停的用户提示（与 aborted 事件一起发出） */
const STEP_LIMIT_NOTICE =
  '\n\n---\n⚠️ 本轮工具调用已达单轮步数上限（80 步）而自动暂停，当前生成的脚本、图片与对话上下文均已保留。请在输入框发送「继续」，接着完成剩余步骤并交付成品。'

async function executeTurn(
  msg:
    | Extract<RuntimeInbound, { type: 'chat' }>
    | Extract<RuntimeInbound, { type: 'resume_suspended_turn' }>
): Promise<void> {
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

  const existingTurn = activeTurns.get(threadId)
  if (existingTurn) {
    // 终态事件已发出、只剩收尾（落盘 / 关 MCP）时，等槽位释放再继续：
    // 用户刚发送「继续」很容易撞上这段窗口，直接拒绝会让人以为任务还卡着。
    // 回合仍在真正执行（finishing=false）则维持原语义：立即拒绝，由界面排队。
    const released = existingTurn.finishing && (await waitForTurnSlot(threadId, TURN_SLOT_WAIT_MS))
    if (!released || activeTurns.has(threadId)) {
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
  }

  if (msg.permissionMode) {
    globalPermissionMode = msg.permissionMode
    // 注意：chat/resume 消息里的 permissionMode 是主进程回填的全局设置回显，不是用户当轮的显式
    // 意图，不能在这里撤销会话级授权（否则全局 default 会把上一轮刚登记的「始终允许」立刻删掉）。
    // 用户显式的降级/升级只走 set_permission_mode 消息，那里负责增删授权。
  }
  let initialPermissionMode: PermissionMode = msg.permissionMode ?? globalPermissionMode
  // 会话级授权压过消息里带的全局设置：该会话点过「始终允许」后，后续轮次延续 auto。
  // （主进程每轮都注入 store.getPermissionMode()，msg.permissionMode 几乎总是存在，
  //   所以这里不能以「消息没带」为前提。）
  if (sessionPermissionGrants.has(threadId)) {
    initialPermissionMode = 'auto'
  }
  // 任务上下文仅 chat 消息携带（恢复轮次无此字段）：提升到此处供生图渠道按任务路由使用
  const turnSceneParam: SceneParam | undefined =
    msg.type === 'chat' ? msg.sceneParam : undefined
  if (
    isResumeTurn &&
    msg.resolution.kind === 'interrupt' &&
    msg.resolution.decision.type === 'approve' &&
    msg.resolution.decision.scope === 'all'
  ) {
    initialPermissionMode = 'auto'
    // 恢复轮次里点「始终允许」同样登记会话级授权
    sessionPermissionGrants.add(threadId)
  }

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
      const fastNotice = [
        `当前所选对话模型（\`${modelProfile.model}\`）本身不具备生图能力，且你尚未配置或开启独立的「效果图 / 图生图 API」，因此无法直接生成图片（已为你跳过耗时的图纸解析与预处理，避免浪费 Token）。`,
        '',
        '你可以按以下任意方式继续：',
        '1. **配置独立生图 API（推荐）**：点击左下角「设置」→ 切换到 **「效果图 / 图生图 API」**，开启并填写支持出图的模型与 API Key（如 FLUX / Kolors / GPT-Image / Gemini 生图），保存后重发即可；这样主对话可以继续用 DeepSeek！',
        '2. **切换支持生图的模型**：在输入框右下角模型菜单切换为支持出图的多模态生图模型后再试。',
        '3. 如果你只是想先让我分析图纸尺寸、房间构成或写汇报方案，告诉我具体分析要求即可。'
      ].join('\n')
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
    const protectedPptPaths = pptSelection?.documentPath ? [pptSelection.documentPath] : []
    const allowedReadPaths = [
      ...('filelist' in msg
        ? (msg.filelist ?? []).flatMap((file) => (file.path ? [file.path] : []))
        : []),
      ...('conversationRefs' in msg
        ? (msg.conversationRefs ?? []).flatMap((reference) =>
            reference.path ? [reference.path] : []
          )
        : [])
    ]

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

/**
 * 手动强制压缩（斜杠菜单「压缩上下文」）：复用回合内同款 compactHistoryIfNeeded（force），
 * 目标 history 取内存中的活历史；内存里没有（任务未在本进程跑过）则从 checkpoint 读入。
 * 任务正在运行中时拒绝——压缩会原地改写 history 数组，与运行中的回合循环并发会互相踩。
 * 压缩后写回 checkpoint，保证后续回合与重启恢复都接着压缩后的历史走。
 */
async function handleForceCompact(
  msg: Extract<RuntimeInbound, { type: 'force_compact' }>
): Promise<void> {
  const { requestId, threadId } = msg
  const done = (r: { ok: boolean; compacted: boolean; archivePath?: string; reason?: string }): void =>
    post({ type: 'force_compact_done', requestId, threadId, ...r })
  if (activeTurns.has(threadId)) {
    done({ ok: false, compacted: false, reason: '该任务正在运行中，等本轮结束后再压缩' })
    return
  }
  let history = conversationHistories.get(threadId)
  let turnCount = turnCounters.get(threadId) ?? 0
  let pendingSuspension: PendingSuspension | undefined
  if (!history && msg.transcriptPath) {
    const restored = loadRuntimeCheckpoint(msg.transcriptPath)
    history = restored.history
    turnCount = restored.turnCount
    pendingSuspension = restored.pendingSuspension
  }
  if (!history || history.length === 0) {
    done({ ok: true, compacted: false, reason: '该任务还没有可压缩的历史' })
    return
  }
  const res = await compactHistoryIfNeeded({
    rootDir: msg.rootDir,
    systemPrompt: '',
    history,
    profile: msg.modelProfile,
    force: true
  })
  if (!res.compacted) {
    done({
      ok: true,
      compacted: false,
      reason: '历史还不够长（压缩至少保留最近 3 轮完整对话），这次没有可压缩的内容'
    })
    return
  }
  rememberThread(conversationHistories, threadId, history)
  saveRuntimeCheckpoint(msg.transcriptPath, threadId, turnCount, history, pendingSuspension)
  done({ ok: true, compacted: true, archivePath: res.archivePath })
}

/**
 * 旁问（斜杠菜单「旁问」）：与主任务有关联的侧支问答。一次性模型调用，不走回合循环、
 * 不调用工具、不写主任务 history 与 turns。上下文由渲染层拼装成只读摘要随请求带来
 * （近期回合 + 待办进度 + 运行状态），让它答得上「为什么这么做」「X 进展如何」；
 * 追加要求是否进主任务由用户在面板点按钮决定，这里绝不代劳。
 */
async function handleSideQuestion(
  msg: Extract<RuntimeInbound, { type: 'side_question' }>
): Promise<void> {
  const { requestId, threadId } = msg
  try {
    const model = createChatModel(msg.modelProfile, { thinking: false, isSubagent: true })
    const messages: BaseMessage[] = [
      new SystemMessage(
        '你是一个建筑设计智能体工作台的「旁问」助手。用户在主任务进行期间（或间隙）向你提一个侧支问题。' +
          '下面会给出主会话的只读上下文摘要（近期回合、待办进度、运行状态）：请结合它简洁、直接地回答，' +
          '尤其是「为什么这么做」「某件事进展如何」这类问题，要落到摘要里的具体事实上；摘要里没有的就明说不清楚，不要编造。' +
          '你不能调用任何工具，也不要声称已经替用户执行了操作；用户若提出想追加给主任务的要求，只与他讨论清楚，是否追加由他在面板上点按钮决定。'
      )
    ]
    if (msg.contextDigest) {
      messages.push(new SystemMessage(`主会话只读上下文摘要：\n${msg.contextDigest}`))
    }
    for (const h of msg.history) {
      messages.push(h.role === 'user' ? new HumanMessage(h.text) : new AIMessage(h.text))
    }
    messages.push(new HumanMessage(msg.question))
    const res = await Promise.race([
      model.invoke(messages),
      new Promise<never>((_, rej) => setTimeout(() => rej(new Error('旁问超时（30 秒）')), 30000))
    ])
    post({ type: 'side_answer', requestId, threadId, ok: true, text: serializeContent(res.content).trim() })
  } catch (err) {
    post({
      type: 'side_answer',
      requestId,
      threadId,
      ok: false,
      error: err instanceof Error ? err.message : String(err)
    })
  }
}

onInbound((msg) => {
  switch (msg.type) {
    case 'chat':
    case 'resume_suspended_turn':
      executeTurn(msg).catch((err: unknown) => {
        const message = err instanceof Error ? err.message : String(err)
        console.error('[runtime] executeTurn failed before start:', err)
        new DiagnosticRecorder(msg.rootDir).record({ kind: 'turn-error', message })
        post({
          type: 'error',
          requestId: msg.requestId,
          threadId: msg.threadId,
          kind: 'execution-failed',
          message,
          userMessage: `任务启动失败：${message}`
        })
      })
      break
    case 'resume': {
      const turn = activeTurns.get(msg.threadId)
      if (turn?.pendingApproval) {
        turn.pendingApproval.resolve(msg.decision)
      }
      break
    }
    case 'user_answer': {
      const turn = activeTurns.get(msg.threadId)
      if (turn?.pendingClarification) {
        turn.pendingClarification.resolve(msg.answers)
      }
      break
    }
    case 'image_edit_answer': {
      const turn = activeTurns.get(msg.threadId)
      if (turn?.pendingImageEdit) {
        turn.pendingImageEdit.resolve(msg.answer)
      }
      break
    }
    case 'perspective_calibration_answer': {
      const turn = activeTurns.get(msg.threadId)
      if (turn?.pendingPerspectiveCalibration) {
        turn.pendingPerspectiveCalibration.resolve(msg.answer)
      }
      break
    }
    case 'plan_review_answer': {
      const turn = activeTurns.get(msg.threadId)
      // 重新识别会连着弹好几轮审核框：对不上 id 的回复是上一轮迟到的，丢掉，别解掉这一轮的等待
      if (turn?.pendingPlanReview && turn.pendingPlanReview.id === msg.id) {
        turn.pendingPlanReview.resolve(msg.answer)
      }
      break
    }
    case 'set_permission_mode':
      globalPermissionMode = msg.permissionMode
      // 全局降回 default 时撤销所有会话级授权；升 auto 走全局模式，各会话授权由其「始终允许」自行登记
      if (msg.permissionMode === 'default') sessionPermissionGrants.clear()
      for (const turn of activeTurns.values()) turn.permissionMode = msg.permissionMode
      break
    case 'forget_thread':
      forgetThread(msg.threadId)
      break
    case 'cancel_async_task': {
      asyncTaskCancellers.get(msg.threadId)?.(msg.taskId)
      break
    }
    case 'steer': {
      const text = msg.text.trim()
      if (!text) break
      // 加个来源标记，让模型知道这条用户消息来自 btw 侧问、由用户主动加入主对话
      const marked = `【btw 侧问 · 用户已加入主对话】${text}`
      const history = conversationHistories.get(msg.threadId)
      if (activeTurns.has(msg.threadId) && history) {
        // 回合进行中：先排队，等循环走到下一步、工具结果都落进 history 后再并入
        const queue = pendingSteers.get(msg.threadId) ?? []
        queue.push(marked)
        pendingSteers.set(msg.threadId, queue)
      } else if (history) {
        history.push(new HumanMessage(marked))
      } else {
        rememberThread(conversationHistories, msg.threadId, [new HumanMessage(marked)])
      }
      break
    }
    case 'abort': {
      const turn = activeTurns.get(msg.threadId)
      if (turn) {
        turn.abortController.abort()
        turn.pendingApproval?.reject(new Error('Aborted'))
        turn.pendingClarification?.reject(new Error('Aborted'))
        turn.pendingImageEdit?.reject(new Error('Aborted'))
        turn.pendingPerspectiveCalibration?.reject(new Error('Aborted'))
        turn.pendingPlanReview?.reject(new Error('Aborted'))
      }
      break
    }
    case 'shutdown':
      // 主进程退出前先通知这里：关闭池化的 MCP 子进程再退出（Windows 上 kill 不会触发 SIGTERM）
      shutdownMcpPool(true)
      break
    case 'mcp_check':
      void checkSingleMcpServer(msg.server)
        .then((res) => post({ type: 'mcp_check_done', requestId: msg.requestId, ...res }))
        .catch((err: unknown) =>
          post({
            type: 'mcp_check_done',
            requestId: msg.requestId,
            ok: false,
            reason: err instanceof Error ? err.message : String(err)
          })
        )
      break
    case 'mcp_quarantine_get':
      post({ type: 'mcp_quarantine', requestId: msg.requestId, entries: getMcpQuarantineSnapshot() })
      break
    case 'mcp_quarantine_reset':
      resetMcpQuarantine(msg.name)
      post({ type: 'mcp_quarantine', requestId: msg.requestId, entries: getMcpQuarantineSnapshot() })
      break
    case 'direct_image': {
      const ctrl = new AbortController()
      directImageJobs.set(msg.requestId, ctrl)
      void runDirectImage(msg, ctrl.signal)
        .then((res) => post({ type: 'direct_image_done', requestId: msg.requestId, ok: true, ...res }))
        .catch((err: unknown) =>
          post({
            type: 'direct_image_done',
            requestId: msg.requestId,
            ok: false,
            error: ctrl.signal.aborted ? '已取消' : err instanceof Error ? err.message : String(err)
          })
        )
        .finally(() => directImageJobs.delete(msg.requestId))
      break
    }
    case 'direct_image_cancel':
      directImageJobs.get(msg.requestId)?.abort()
      break
    case 'force_compact':
      void handleForceCompact(msg).catch((err: unknown) => {
        post({
          type: 'force_compact_done',
          requestId: msg.requestId,
          threadId: msg.threadId,
          ok: false,
          compacted: false,
          reason: err instanceof Error ? err.message : String(err)
        })
      })
      break
    case 'side_question':
      void handleSideQuestion(msg)
      break
    case 'distill_project':
      void distillProjectMemory({
        workspacesBase: process.env.DESIGN_AGENT_WORKSPACES_DIR || join(process.cwd(), '.design-agent-workspaces'),
        projectId: msg.projectId,
        conversationId: msg.conversationId,
        transcriptPath: msg.transcriptPath,
        modelProfile: msg.modelProfile
      })
        .then((updated) =>
          post({
            type: 'distill_done',
            requestId: msg.requestId,
            projectId: msg.projectId,
            ok: true,
            updated
          })
        )
        .catch((err: unknown) => {
          console.error('[runtime] distill failed:', err)
          post({
            type: 'distill_done',
            requestId: msg.requestId,
            projectId: msg.projectId,
            ok: false,
            updated: false
          })
        })
      break
  }
})

let shuttingDownMcpPool = false
function shutdownMcpPool(exitAfter: boolean): void {
  if (shuttingDownMcpPool) return
  shuttingDownMcpPool = true
  void closeAllPooledMcpServers().finally(() => {
    if (exitAfter) process.exit(0)
  })
}

process.once('SIGTERM', () => shutdownMcpPool(true))
process.once('SIGINT', () => shutdownMcpPool(true))
process.once('beforeExit', () => shutdownMcpPool(false))

post({ type: 'ready' })
