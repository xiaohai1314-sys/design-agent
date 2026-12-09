import { randomUUID } from 'node:crypto'
import type { RuntimeInbound } from '@shared/protocol'
import { AIMessage, HumanMessage } from './modelAdapter'
import { searchRegulationChunks } from './tools/regulationTool'
import { TOOL_NAMES } from './tools/toolNames'
import { toolDelta, toolLabel } from './toolMeta'
import type { TurnOutcomeContext } from './turnOutcome'

/**
 * 规范检索入口：只查本地索引并回传条文，不调用模型、不连接 MCP。
 * 与工具共用 searchRegulationChunks，保证两条路径的命中与效力判定完全一致。
 * 返回 true 表示本回合已由该入口处理完毕。
 */
export async function runRegulationRetrieveShortcut(
  msg: RuntimeInbound,
  ctx: Pick<TurnOutcomeContext, 'requestId' | 'threadId' | 'turnId' | 'post' | 'history' | 'signal'>,
  regulationFolder: string | undefined,
  pythonExe: string,
  textEmbedModelDir: string | undefined,
  regSemanticDir: string | undefined,
  setActiveToolCallId: (id: string) => void
): Promise<boolean> {
  if (msg.type !== 'chat' || msg.regulationScope !== 'retrieve') return false
  const { requestId, threadId, turnId, post, history, signal } = ctx
  const callId = `reg_${randomUUID().slice(0, 8)}`
  const args = { query: msg.text }
  setActiveToolCallId(callId)
  try {
    post({
      type: 'tool',
      requestId,
      threadId,
      id: callId,
      name: TOOL_NAMES.RETRIEVE_REGULATION_CHUNKS,
      args,
      message: toolLabel(TOOL_NAMES.RETRIEVE_REGULATION_CHUNKS),
      delta: toolDelta(TOOL_NAMES.RETRIEVE_REGULATION_CHUNKS, args)
    })
    const outcome = await searchRegulationChunks({
      folder: regulationFolder,
      pythonExe,
      textEmbedModelDir,
      regSemanticDir,
      query: msg.text,
      signal
    })
    post({
      type: 'tool-result',
      requestId,
      threadId,
      id: callId,
      name: TOOL_NAMES.RETRIEVE_REGULATION_CHUNKS,
      ok: true,
      toolData: outcome.data
    })
    const count = outcome.chunks.length
    const summary =
      count > 0
        ? `已在本地规范库中检索到 ${count} 条相关条文，按效力与相关度排列如下。`
        : outcome.text
    post({ type: 'token', requestId, threadId, delta: summary })
    history.push(new HumanMessage(msg.text))
    history.push(new AIMessage(summary))
    post({ type: 'done', requestId, threadId, turnId, deliverables: [] })
    return true
  } finally {
    setActiveToolCallId('')
  }
}
