/** 子智能体（同步委派与后台异步）向前端推送的流式事件与工具数据。 */

export type SubagentStreamEvent =
  | { type: 'token'; delta: string }
  | { type: 'reasoning'; delta: string }
  | {
      type: 'status'
      status: 'running' | 'completed' | 'failed' | 'cancelled'
      description?: string
      error?: string
    }
  | {
      type: 'tool'
      id?: string
      name: string
      args?: Record<string, unknown>
      message: string
      delta?: string
    }
  | {
      type: 'tool-result'
      id?: string
      name: string
      ok: boolean
      toolData: unknown
      delta?: string
    }

export interface AsyncSubagentToolData {
  kind: 'async_subagent'
  taskId: string
  description: string
  status: 'running' | 'completed' | 'failed' | 'cancelled'
}
