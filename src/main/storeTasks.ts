import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, extname, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import type {
  LocalLibraryEntry,
  PersistedTurnItem,
  ProjectSummary,
  TaskSummary
} from '@shared/ipc'
import type {
  AgentAttachment,
  ConversationRef,
  ModelAnnotationRef,
  RuntimeOutbound,
  SceneParam,
  TodoItem,
  WriteTodosToolData
} from '@shared/protocol'
import type { SelectedMcpConnector } from '@shared/mcp'
import type { TaskSnapshot } from '@shared/taskSnapshot'
import { inheritInterruptedTodos, settleCompletedTodos } from '@shared/todoUtils'
import { readJsonSafe, writeJsonAtomic, assertSafeStorageId, isSafeStorageId } from './storeInternals'

/**
 * 任务域（tasks CRUD、branch、transcript 全家、终态快照）从 LocalAppStore 拆出。
 * 只搬家不改行为：方法体与原 store.ts 逐行一致；原实例字段经 this.store 访问。
 */
export class TasksDomain {
  constructor(private store: {
    baseDir: string
    workspacesDir: string
    defaultWorkspaceRoot: string
    transcriptCache: Map<string, PersistedTurnItem[]>
    dirtyTranscripts: Set<string>
    transcriptFlushTimer: NodeJS.Timeout | null
    listProjects: () => ProjectSummary[]
  }) {}

  tasksPath(): string {
    return join(this.store.baseDir, 'tasks.json')
  }

  listTasks(): TaskSummary[] {
    const raw = readJsonSafe<TaskSummary[]>(this.tasksPath(), [])
    return raw
      .filter((t) => isSafeStorageId(t.id) && (t.projectId == null || isSafeStorageId(t.projectId)))
      .map((t) => ({
        ...t,
        transcriptPath: this.transcriptPath(t.id, t.projectId ?? null)
      }))
      .sort((a, b) => b.updatedAt - a.updatedAt)
  }

  getTask(threadId: string): TaskSummary | undefined {
    return this.listTasks().find((t) => t.id === threadId)
  }

  createTask(params: { id?: string; title?: string; projectId?: string | null; rootDir?: string }): TaskSummary {
    const list = readJsonSafe<TaskSummary[]>(this.tasksPath(), [])
    const now = Date.now()
    const id = params.id ?? randomUUID()
    const project = params.projectId ? this.store.listProjects().find((p) => p.id === params.projectId) : undefined
    const taskRootDir =
      params.rootDir?.trim() ||
      project?.folderPath ||
      join(this.store.defaultWorkspaceRoot, id.slice(0, 8))
    mkdirSync(taskRootDir, { recursive: true })

    const tPath = this.transcriptPath(id, params.projectId ?? null)
    const item: TaskSummary = {
      id,
      title: params.title?.trim() || '新建设计对话',
      projectId: params.projectId ?? null,
      rootDir: taskRootDir,
      transcriptPath: tPath,
      createdAt: now,
      updatedAt: now
    }
    const existingIdx = list.findIndex((t) => t.id === item.id)
    if (existingIdx >= 0) {
      list[existingIdx] = item
    } else {
      list.unshift(item)
    }
    writeJsonAtomic(this.tasksPath(), list)
    return item
  }

  updateTaskTitle(threadId: string, title: string): void {
    const list = readJsonSafe<TaskSummary[]>(this.tasksPath(), [])
    const target = list.find((t) => t.id === threadId)
    if (target) {
      target.title = title
      target.updatedAt = Date.now()
      writeJsonAtomic(this.tasksPath(), list)
    }
  }

  /**
   * 追问分支（对齐知末 regulation:branch 的语义，推广到全部任务）：
   * 新建一个任务，并把源任务到 turnId 为止的 transcript 前缀复制过去，
   * 运行时首轮会从该 transcript 恢复完整上下文——「从当前回答分叉继续问」。
   * 返回新任务；源任务不受影响。turnId 对不上时返回 undefined。
   */
  branchTask(sourceTaskId: string, turnId: string, titleSuffix = '（分支）'): TaskSummary | undefined {
    const source = this.listTasks().find((t) => t.id === sourceTaskId)
    if (!source) return undefined
    const sourceTurns = readJsonSafe<PersistedTurnItem[]>(
      this.transcriptPath(source.id, source.projectId ?? null),
      []
    )
    const idx = sourceTurns.findIndex((t) => t.id === turnId)
    if (idx < 0) return undefined
    // 前缀含到该轮为止（含该回答本身），去掉任何未决交互状态
    const prefix = sourceTurns.slice(0, idx + 1)
    const created = this.createTask({
      title: `${source.title}${titleSuffix}`,
      projectId: source.projectId,
      rootDir: source.rootDir
    })
    const dir = join(this.store.workspacesDir, created.projectId ?? '_default', 'conversations', created.id)
    mkdirSync(dir, { recursive: true })
    writeJsonAtomic(join(dir, 'transcript.json'), prefix, false)
    // 断点（runtime-history.json）含完整 tool_calls 与挂起状态：只有分支点就是源任务最后一轮时
    // 才能整份复制，否则会把分支点之后的内容带进新任务；非末轮走 transcript 前缀回退重建
    if (idx === sourceTurns.length - 1) {
      try {
        const srcCheckpoint = join(
          dirname(this.transcriptPath(source.id, source.projectId ?? null)),
          'runtime-history.json'
        )
        if (existsSync(srcCheckpoint)) {
          copyFileSync(srcCheckpoint, join(dir, 'runtime-history.json'))
        }
      } catch {
        // 断点复制失败时运行时自动回退到 transcript 重建
      }
    }
    return created
  }

  touchTask(threadId: string): void {
    const list = readJsonSafe<TaskSummary[]>(this.tasksPath(), [])
    const target = list.find((t) => t.id === threadId)
    if (target) {
      target.updatedAt = Date.now()
      writeJsonAtomic(this.tasksPath(), list)
    }
  }

  deleteTask(threadId: string): void {
    const task = this.getTask(threadId)
    this.store.transcriptCache.delete(threadId)
    this.store.dirtyTranscripts.delete(threadId)
    const list = readJsonSafe<TaskSummary[]>(this.tasksPath(), []).filter((t) => t.id !== threadId)
    writeJsonAtomic(this.tasksPath(), list)
    const tPath = this.transcriptPath(threadId, task?.projectId ?? null)
    try {
      rmSync(dirname(tPath), { recursive: true, force: true })
    } catch {
      // ignore
    }
  }

  getTranscriptPath(threadId: string): string {
    const task = this.getTask(threadId)
    return this.transcriptPath(threadId, task?.projectId ?? null)
  }

  transcriptPath(threadId: string, projectId: string | null): string {
    const bucket = projectId ? assertSafeStorageId(projectId, '项目标识') : '_default'
    const taskId = assertSafeStorageId(threadId, '任务标识')
    return join(this.store.workspacesDir, bucket, 'conversations', taskId, 'transcript.json')
  }

  readTranscript(threadId: string): PersistedTurnItem[] {
    const cached = this.store.transcriptCache.get(threadId)
    if (cached) return cached
    const task = this.getTask(threadId)
    const items = readJsonSafe<PersistedTurnItem[]>(this.transcriptPath(threadId, task?.projectId ?? null), [])
    this.store.transcriptCache.set(threadId, items)
    return items
  }

  /**
   * immediate=false 时只更新内存并在 400ms 后批量落盘（用于 token 等高频事件）；
   * 关键事件（工具结果、审批、完成、出错）立即落盘，保证崩溃时丢失的最多是几百毫秒的流式文字。
   */
  saveTranscript(threadId: string, items: PersistedTurnItem[], immediate = true): void {
    this.store.transcriptCache.set(threadId, items)
    if (immediate) {
      this.store.dirtyTranscripts.delete(threadId)
      this.writeTranscriptNow(threadId, items)
      return
    }
    this.store.dirtyTranscripts.add(threadId)
    if (!this.store.transcriptFlushTimer) {
      this.store.transcriptFlushTimer = setTimeout(() => {
        this.store.transcriptFlushTimer = null
        this.flushTranscripts()
      }, 400)
    }
  }

  writeTranscriptNow(threadId: string, items: PersistedTurnItem[]): void {
    try {
      const task = this.getTask(threadId)
      writeJsonAtomic(this.transcriptPath(threadId, task?.projectId ?? null), items, false)
    } catch (err) {
      console.error(`[store] 保存对话记录失败（${threadId}）：`, err)
    }
  }

  /** 把所有尚未落盘的对话记录写入磁盘（退出前、触发记忆提炼前调用） */
  flushTranscripts(): void {
    if (this.store.transcriptFlushTimer) {
      clearTimeout(this.store.transcriptFlushTimer)
      this.store.transcriptFlushTimer = null
    }
    for (const threadId of [...this.store.dirtyTranscripts]) {
      this.store.dirtyTranscripts.delete(threadId)
      const items = this.store.transcriptCache.get(threadId)
      if (items) this.writeTranscriptNow(threadId, items)
    }
  }

  appendUserTurn(params: {
    threadId: string
    requestId: string
    text: string
    attachments?: AgentAttachment[]
    annotations?: ModelAnnotationRef[]
    conversationRefs?: ConversationRef[]
    mcp?: SelectedMcpConnector[]
    sceneParam?: SceneParam
  }): void {
    const items = this.readTranscript(params.threadId)
    const inheritedTodos = inheritInterruptedTodos(items)
    const now = Date.now()
    items.push({
      id: `user_${params.requestId}`,
      role: 'user',
      text: params.text,
      attachments: params.attachments,
      annotations: params.annotations,
      conversationRefs: params.conversationRefs,
      mcp: params.mcp,
      sceneParam: params.sceneParam,
      createdAt: now
    })
    items.push({
      id: `asst_${params.requestId}`,
      role: 'assistant',
      requestId: params.requestId,
      reasoning: '',
      content: '',
      toolCalls: [],
      todos: inheritedTodos,
      deliverables: [],
      status: 'streaming',
      createdAt: now + 1
    })
    this.saveTranscript(params.threadId, items)
    this.touchTask(params.threadId)
  }

  /**
   * btw 侧问加入主对话：只追加一条用户回合，不造占位的助手回合（不新起回合）。
   * 与 appendUserTurn 的区别：这条消息由运行中的回合在下一步并入历史，或留给下一回合。
   */
  appendSteerUserTurn(params: { threadId: string; requestId: string; text: string }): void {
    const items = this.readTranscript(params.threadId)
    items.push({
      id: `user_${params.requestId}`,
      role: 'user',
      text: params.text,
      createdAt: Date.now()
    })
    this.saveTranscript(params.threadId, items)
    this.touchTask(params.threadId)
  }

  applyRuntimeEventToTranscript(event: RuntimeOutbound): void {
    if (!('threadId' in event)) return
    const { threadId } = event

    if (event.type === 'newchat') {
      this.updateTaskTitle(threadId, event.title)
      return
    }
    // 侧问插话由 AgentSteer 直接写入 transcript，运行时不回传，这里不参与归约
    if (event.type === 'steer_turn') return

    const items = this.readTranscript(threadId)
    if (items.length === 0) return

    const findAssistant = (reqId: string): Extract<PersistedTurnItem, { role: 'assistant' }> | undefined => {
      for (let i = items.length - 1; i >= 0; i--) {
        const it = items[i]
        if (it.role === 'assistant' && it.requestId === reqId) return it
      }
      const last = items[items.length - 1]
      return last?.role === 'assistant' ? last : undefined
    }

    if (!('requestId' in event)) return
    const asst = findAssistant(event.requestId)
    if (!asst) return

    switch (event.type) {
      case 'token':
        asst.content += event.delta
        break
      case 'reasoning':
        asst.reasoning += event.delta
        break
      case 'tool': {
        const id = event.id ?? `tool_${asst.toolCalls.length}`
        const existing = asst.toolCalls.find((tc) => tc.id === id)
        if (!existing) {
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
        break
      }
      case 'tool-result': {
        const target = event.id
          ? asst.toolCalls.find((tc) => tc.id === event.id)
          : [...asst.toolCalls].reverse().find((tc) => tc.name === event.name && tc.status === 'running')
        if (target) {
          target.status = event.ok ? 'success' : 'error'
          target.toolData = event.toolData
          if (event.delta) target.delta = event.delta
        }
        if (
          event.toolData &&
          typeof event.toolData === 'object' &&
          (event.toolData as { kind?: string }).kind === 'write_todos'
        ) {
          const td = event.toolData as WriteTodosToolData
          asst.todos = td.todos as TodoItem[]
        }
        break
      }
      case 'subagent': {
        const parent = asst.toolCalls.find((tc) => tc.id === event.parentToolCallId)
        if (parent) {
          parent.subagentEvents = parent.subagentEvents ?? []
          parent.subagentEvents.push(event.event)
        }
        break
      }
      case 'interrupt':
        asst.pendingInteraction = {
          kind: 'interrupt',
          requestId: event.requestId,
          actions: event.actions,
          authorization: event.authorization,
          message: event.message,
          delta: event.delta
        }
        break
      case 'ask_user':
        asst.pendingInteraction = {
          kind: 'ask_user',
          requestId: event.requestId,
          id: event.id,
          questions: event.questions,
          interaction: event.interaction
        }
        break
      case 'ask_image_edit':
        asst.pendingInteraction = {
          kind: 'ask_image_edit',
          requestId: event.requestId,
          id: event.id,
          hint: event.hint,
          imagePath: event.imagePath
        }
        break
      case 'ask_perspective_calibration':
        asst.pendingInteraction = {
          kind: 'ask_perspective_calibration',
          requestId: event.requestId,
          id: event.id,
          hint: event.hint,
          imagePath: event.imagePath
        }
        break
      case 'ask_plan_review':
        asst.pendingInteraction = {
          kind: 'ask_plan_review',
          requestId: event.requestId,
          id: event.id,
          hint: event.hint,
          planPath: event.planPath,
          prepPath: event.prepPath
        }
        break
      case 'usage':
        asst.usage = event.usage
        break
      case 'done':
        asst.status = 'completed'
        asst.deliverables = event.deliverables
        asst.pendingInteraction = undefined
        asst.finishedAt = Date.now()
        if (event.usage) asst.usage = event.usage
        if (asst.todos.length > 0) {
          asst.todos = settleCompletedTodos(asst.todos)
        }
        break
      case 'aborted':
        asst.status = 'aborted'
        asst.deliverables = event.deliverables
        asst.pendingInteraction = undefined
        asst.finishedAt = Date.now()
        if (event.usage) asst.usage = event.usage
        break
      case 'error':
        asst.status = 'error'
        asst.errorMessage = event.userMessage || event.message
        asst.pendingInteraction = undefined
        asst.finishedAt = Date.now()
        if (event.deliverables) asst.deliverables = event.deliverables
        if (event.usage) asst.usage = event.usage
        break
      case 'suggestions':
        asst.suggestions = event.items
        break
      default:
        return
    }

    const highFrequency =
      event.type === 'token' ||
      event.type === 'reasoning' ||
      event.type === 'usage' ||
      (event.type === 'subagent' && (event.event.type === 'token' || event.event.type === 'reasoning'))
    this.saveTranscript(threadId, items, !highFrequency)

    // 终态即时落快照（done/aborted/error 三种终态都带 finishedAt）
    if (
      (event.type === 'done' || event.type === 'aborted' || event.type === 'error') &&
      asst.finishedAt
    ) {
      this.captureTaskSnapshot(
        threadId,
        event.type === 'done' ? 'completed' : event.type,
        asst.finishedAt
      )
    }
  }

  clearPendingInteraction(threadId: string): void {
    const items = this.readTranscript(threadId)
    let changed = false
    for (const it of items) {
      if (it.role === 'assistant' && it.pendingInteraction) {
        it.pendingInteraction = undefined
        changed = true
      }
    }
    if (changed) this.saveTranscript(threadId, items)
  }

  reconcileTranscriptOnRead(threadId: string, isLive: boolean): PersistedTurnItem[] {
    const items = this.readTranscript(threadId)
    if (isLive || items.length === 0) return items
    let changed = false
    for (const it of items) {
      if (it.role === 'assistant' && it.status === 'streaming' && !it.pendingInteraction) {
        it.status = 'aborted'
        for (const tc of it.toolCalls) {
          if (tc.status === 'running') tc.status = 'error'
        }
        changed = true
      }
    }
    if (changed) this.saveTranscript(threadId, items)
    return items
  }

  // ── 终态快照（对齐知末「终态快照落库、前端可离线重放」）──
  // 任务进入终态时提取一份结构化摘要单独落盘：
  // 1. 任务列表/重开页面的即时摘要不必解析整个 transcript；
  // 2. 跨进程重启后免读大 JSON 就能拿到上一轮结论与待办。
  // 快照只是加速层，损坏/缺失时回退 transcript，不影响正确性。

  taskSnapshotPath(threadId: string): string {
    const task = this.getTask(threadId)
    const bucket = task?.projectId ?? '_default'
    return join(this.store.workspacesDir, bucket, 'conversations', threadId, 'snapshot.json')
  }

  readTaskSnapshot(threadId: string): TaskSnapshot | null {
    return readJsonSafe<TaskSnapshot | null>(this.taskSnapshotPath(threadId), null)
  }

  writeTaskSnapshot(threadId: string, snapshot: TaskSnapshot): void {
    try {
      writeJsonAtomic(this.taskSnapshotPath(threadId), snapshot, false)
    } catch (err) {
      console.warn(`[store] 终态快照写入失败（${threadId}）：`, err)
    }
  }

  /** 终态事件后提取快照；从当前内存 transcript 取最后一轮 assistant 的终态 */
  captureTaskSnapshot(
    threadId: string,
    status: 'completed' | 'aborted' | 'error',
    finishedAt: number
  ): void {
    const items = this.store.transcriptCache.get(threadId)
    if (!items || items.length === 0) return
    const lastAssistant = [...items].reverse().find((t) => t.role === 'assistant')
    if (!lastAssistant || lastAssistant.role !== 'assistant') return
    const task = this.getTask(threadId)
    const snapshot: TaskSnapshot = {
      version: 1,
      threadId,
      taskTitle: task?.title ?? '',
      projectId: task?.projectId ?? null,
      status,
      finishedAt,
      turnCount: items.filter((t) => t.role === 'assistant').length,
      lastTurn: {
        id: lastAssistant.id,
        requestId: lastAssistant.requestId,
        contentPreview: lastAssistant.content.slice(0, 2000),
        todos: lastAssistant.todos,
        deliverables: lastAssistant.deliverables ?? [],
        suggestions: lastAssistant.suggestions ?? [],
        usage: lastAssistant.usage
      }
    }
    this.writeTaskSnapshot(threadId, snapshot)
  }

  /** 任务列表摘要：有快照的任务返回快照，没有的返回 null（renderer 决定回退展示） */
  listTaskSnapshots(): Record<string, TaskSnapshot> {
    const out: Record<string, TaskSnapshot> = {}
    for (const task of this.listTasks()) {
      const snap = this.readTaskSnapshot(task.id)
      if (snap) out[task.id] = snap
    }
    return out
  }
}
