import { randomUUID } from 'node:crypto'
import type { ModelProviderProfile } from '@shared/protocol'
import {
  AIMessage,
  BaseMessage,
  DynamicStructuredTool,
  HumanMessage,
  ToolMessage
} from './modelAdapter'
import {
  asAiMessage,
  bindToolsToModel,
  concatAiChunks,
  extractStreamDeltas as extractAdapterStreamDeltas,
  readAiMessageFacts,
  toolInvokeConfig,
  type ToolBoundModel
} from './modelAdapter'
import {
  buildSystemMessage,
  compactHistoryIfNeeded,
  degradeToolImageBlocks,
  offloadLargeToolOutput,
  serializeContent,
  splitToolImageBlocks
} from './checkpoint'
import { DiagnosticRecorder, formatDiagnosticHint } from './diagnostics'
import type { createChatModel } from './modelFactory'
import { shouldNudgeRegulationEvidence } from './regulationGate'
import { ModelingContinuation } from './modelingContinuation'
import { PermissionRejectedError } from './turnInteraction'
import { profileSeesImages } from './tools/imageTools'
import type { UsageDelta } from './tools/asyncSubagents'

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
  const modelingContinuation = new ModelingContinuation(params.offloadRootDir)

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
        // 建模尚未交付时，先等本轮工具结果，避免提前流出“已完成”。
        if (textDelta && !modelingContinuation.active) params.onToken(textDelta)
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

    if (!aggregated && modelingContinuation.active) aggregated = new AIMessage('')
    if (!aggregated) {
      completedNaturally = true
      break
    }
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

    if (modelingContinuation.active && !toolCalls.length && !invalidCalls.length) {
      const modelingNext = modelingContinuation.next()
      if (modelingNext && step + 1 < maxIterations) {
        history.push(new HumanMessage(modelingNext))
        continue
      }
      const incomplete = modelingContinuation.incomplete()
      history.push(new AIMessage(incomplete))
      params.onToken(incomplete)
      completedNaturally = true
      break
    }
    history.push(aggregated)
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
        modelingContinuation.record(callName, callArgs, recorded)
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
        modelingContinuation.failed(callName, callArgs, msg)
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
