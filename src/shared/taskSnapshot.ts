import type { Deliverable, TodoItem, TurnUsageStats } from './protocol'

/**
 * 任务终态快照（对齐知末「终态快照落库、前端可离线重放」）：
 * 任务进入终态（done/aborted/error）时由主进程提取的结构化摘要，独立于 transcript 落盘。
 * 用途：任务列表即时摘要、跨进程重启后免解析大 JSON。仅是加速层，缺失/损坏时回退 transcript。
 */
export interface TaskSnapshot {
  version: 1
  threadId: string
  taskTitle: string
  projectId: string | null
  status: 'completed' | 'aborted' | 'error'
  finishedAt: number
  /** 截至本次终态的 assistant 轮数 */
  turnCount: number
  lastTurn: {
    id: string
    requestId: string
    /** 最终回答预览（截断到 2000 字符） */
    contentPreview: string
    todos: TodoItem[]
    deliverables: Deliverable[]
    suggestions: string[]
    usage?: TurnUsageStats
  }
}
