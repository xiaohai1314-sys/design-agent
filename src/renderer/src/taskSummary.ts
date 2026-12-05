import type { PersistedTurnItem } from '@shared/ipc'

/**
 * 任务运行摘要（黑匣子）：从回合数据聚合出「这轮任务到底发生了什么」——
 * 模型与调用次数、Token 用量、耗时、实际命中的出图/视频渠道（含降级链结果）、
 * 工具调用时间线与失败点。纯逻辑、无 DOM 依赖，供运行摘要面板渲染。
 */

export interface RunSummaryToolEntry {
  /** 所属助手回合序号（1 起） */
  turnNo: number
  name: string
  status: 'running' | 'success' | 'error'
  /** 简短结果说明（出图路径末段 / 条文数 / 步骤数等） */
  detail?: string
}

export interface RunSummaryChannelHit {
  channelName: string
  model?: string
  count: number
  /** 该渠道承担过的工具种类（generate_image / edit_image_with_ref / generate_video …） */
  kinds: string[]
}

export interface RunSummaryFailure {
  where: string
  message: string
}

export interface RunSummary {
  turnCount: number
  userTurnCount: number
  assistantTurnCount: number
  /** 已完成回合的累计耗时（毫秒） */
  totalDurationMs: number
  tokens: {
    input: number
    output: number
    cacheRead: number
    cacheCreation: number
    total: number
    modelCalls: number
  }
  tools: { total: number; ok: number; failed: number; running: number }
  /** 实际产生用量的模型名（去重） */
  models: string[]
  channelHits: RunSummaryChannelHit[]
  toolTimeline: RunSummaryToolEntry[]
  failures: RunSummaryFailure[]
}

/** 带渠道归属的工具结果（出图/改图/视频），用于统计实际命中的渠道 */
const CHANNEL_KINDS = new Set([
  'generate_image',
  'edit_image_with_ref',
  'generate_video',
  'render_with_structure'
])

function fileNameOf(p: string): string {
  const norm = p.replace(/\\/g, '/')
  return norm.slice(norm.lastIndexOf('/') + 1)
}

/** 从工具结果数据里取一句简短说明（时间线展示用） */
function toolDetail(toolData: unknown): string | undefined {
  if (!toolData || typeof toolData !== 'object') return undefined
  const d = toolData as Record<string, unknown>
  const kind = typeof d.kind === 'string' ? d.kind : ''
  if (typeof d.imagePath === 'string' && d.imagePath) return fileNameOf(d.imagePath)
  if (typeof d.videoPath === 'string' && d.videoPath) return fileNameOf(d.videoPath)
  if (typeof d.editedPath === 'string' && d.editedPath) return fileNameOf(d.editedPath)
  if (typeof d.total === 'number') return `${d.total} 条`
  if (Array.isArray(d.todos)) return `${d.todos.length} 步`
  if (kind === 'ask_image_edit' && typeof d.result === 'string') return d.result === 'confirmed' ? '已确认' : '已取消'
  return kind || undefined
}

/** 渠道命中信息（渠道名 + 模型） */
function channelOf(toolData: unknown): { channelName: string; model?: string; kind: string } | null {
  if (!toolData || typeof toolData !== 'object') return null
  const d = toolData as Record<string, unknown>
  const kind = typeof d.kind === 'string' ? d.kind : ''
  if (!CHANNEL_KINDS.has(kind)) return null
  const channelName = typeof d.channelName === 'string' && d.channelName ? d.channelName : ''
  if (!channelName) return null
  const model = typeof d.model === 'string' && d.model ? d.model : undefined
  return { channelName, model, kind }
}

export function buildRunSummary(turns: PersistedTurnItem[]): RunSummary {
  const summary: RunSummary = {
    turnCount: turns.length,
    userTurnCount: 0,
    assistantTurnCount: 0,
    totalDurationMs: 0,
    tokens: { input: 0, output: 0, cacheRead: 0, cacheCreation: 0, total: 0, modelCalls: 0 },
    tools: { total: 0, ok: 0, failed: 0, running: 0 },
    models: [],
    channelHits: [],
    toolTimeline: [],
    failures: []
  }
  const models = new Set<string>()
  const channelMap = new Map<string, RunSummaryChannelHit>()
  let assistantNo = 0

  for (const turn of turns) {
    if (turn.role === 'user') {
      summary.userTurnCount += 1
      continue
    }
    assistantNo += 1
    summary.assistantTurnCount += 1

    if (turn.finishedAt && turn.finishedAt > turn.createdAt) {
      summary.totalDurationMs += turn.finishedAt - turn.createdAt
    }
    if (turn.usage) {
      const u = turn.usage
      summary.tokens.input += u.inputTokens ?? 0
      summary.tokens.output += u.outputTokens ?? 0
      summary.tokens.cacheRead += u.cacheReadTokens ?? 0
      summary.tokens.cacheCreation += u.cacheCreationTokens ?? 0
      summary.tokens.total += u.totalTokens ?? 0
      summary.tokens.modelCalls += u.modelCalls ?? 0
      if (u.model?.trim()) models.add(u.model.trim())
    }
    if (turn.status === 'error') {
      summary.failures.push({
        where: `第 ${assistantNo} 轮回答`,
        message: turn.errorMessage?.trim() || '执行出错（无错误详情）'
      })
    }
    if (turn.status === 'aborted') {
      summary.failures.push({ where: `第 ${assistantNo} 轮回答`, message: '本轮被中止' })
    }

    for (const call of turn.toolCalls ?? []) {
      summary.tools.total += 1
      if (call.status === 'success') summary.tools.ok += 1
      else if (call.status === 'error') summary.tools.failed += 1
      else summary.tools.running += 1

      summary.toolTimeline.push({
        turnNo: assistantNo,
        name: call.name,
        status: call.status,
        detail: toolDetail(call.toolData)
      })
      if (call.status === 'error') {
        const msg = call.delta?.trim() || call.message?.trim() || '工具执行失败'
        summary.failures.push({ where: `第 ${assistantNo} 轮 · ${call.name}`, message: msg.slice(0, 200) })
      }
      const hit = channelOf(call.toolData)
      if (hit) {
        const key = `${hit.channelName}|${hit.model ?? ''}`
        const entry = channelMap.get(key)
        if (entry) {
          entry.count += 1
          if (!entry.kinds.includes(hit.kind)) entry.kinds.push(hit.kind)
        } else {
          channelMap.set(key, { channelName: hit.channelName, model: hit.model, count: 1, kinds: [hit.kind] })
        }
      }
    }
  }

  summary.models = [...models]
  summary.channelHits = [...channelMap.values()].sort((a, b) => b.count - a.count)
  return summary
}
