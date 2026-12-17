import { randomUUID } from 'node:crypto'
import { HumanMessage, type BaseMessage } from '../modelAdapter'
import { DynamicStructuredTool } from '../modelAdapter'
import { z } from 'zod'
import type {
  AsyncSubagentToolData,
  ModelProviderProfile,
  RuntimeOutbound,
  SubagentStreamEvent
} from '@shared/protocol'
import { createChatModel } from '../modelFactory'
import { buildSubagentSystemPrompt, extractSubagentHiddenInstruction } from '../prompts'
import { toolDelta, toolLabel } from '../toolMeta'
import { subagentModelProfile } from './imageTools'
import { resolveToolCallId } from './callId'
import { TOOL_NAMES, type BuiltinToolName } from './toolNames'
// 仅类型引用：编译后擦除，运行期不会形成 index → asyncSubagents 的循环依赖
import type { runAgentLoop } from '../agentLoop'

export interface AsyncSubagentRecord {
  taskId: string
  description: string
  /** 发起该任务的 start_async_task 工具调用 id：前端据此把进度挂到对应工具卡片下 */
  parentToolCallId: string
  status: 'running' | 'completed' | 'failed' | 'cancelled'
  controller: AbortController
  output: string
  error?: string
  toolLogs: string[]
  startedAt: number
  finishedAt?: number
}

export type SubagentRole = 'general' | 'research' | 'cad-analyzer' | 'modeler'

export interface UsageDelta {
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheCreationTokens: number
  totalTokens: number
}

export const ROLE_TOOL_ALLOWLISTS: Record<
  Exclude<SubagentRole, 'general'>,
  ReadonlySet<BuiltinToolName>
> = {
  // 统一引用 TOOL_NAMES 常量，杜绝裸字符串拼错或重命名漂移
  research: new Set<BuiltinToolName>([
    TOOL_NAMES.LS,
    TOOL_NAMES.GLOB,
    TOOL_NAMES.GREP,
    TOOL_NAMES.READ_FILE,
    TOOL_NAMES.RETRIEVE_REGULATION_CHUNKS,
    TOOL_NAMES.FETCH_STANDARD_CLAUSES,
    TOOL_NAMES.SEARCH_DOCUMENTS,
    TOOL_NAMES.SEARCH_INSPIRATION,
    TOOL_NAMES.WEB_SEARCH,
    TOOL_NAMES.WEB_FETCH
  ]),
  'cad-analyzer': new Set<BuiltinToolName>([
    TOOL_NAMES.LS,
    TOOL_NAMES.GLOB,
    TOOL_NAMES.GREP,
    TOOL_NAMES.READ_FILE,
    TOOL_NAMES.EXECUTE,
    TOOL_NAMES.PLAN_EXTRACT,
    TOOL_NAMES.PLAN_BUILDING,
    TOOL_NAMES.PLAN_CATALOG,
    TOOL_NAMES.PLAN_CHECK,
    TOOL_NAMES.PLAN_QUANTITY,
    TOOL_NAMES.PLAN_FURNISH,
    TOOL_NAMES.RETRIEVE_REGULATION_CHUNKS,
    TOOL_NAMES.FETCH_STANDARD_CLAUSES,
    TOOL_NAMES.SEARCH_DOCUMENTS,
    TOOL_NAMES.WEB_SEARCH,
    TOOL_NAMES.WEB_FETCH
  ]),
  modeler: new Set<BuiltinToolName>([
    TOOL_NAMES.LS,
    TOOL_NAMES.GLOB,
    TOOL_NAMES.GREP,
    TOOL_NAMES.READ_FILE,
    TOOL_NAMES.WRITE_FILE,
    TOOL_NAMES.EDIT_FILE,
    TOOL_NAMES.EXECUTE
  ])
}

const ROLE_INSTRUCTIONS: Record<SubagentRole, string> = {
  research: '【角色：只读调研专家】仅可检索工作区文档、查阅建筑规范与联网资料，严禁修改文件或操作外部建模软件。',
  'cad-analyzer': '【角色：CAD/文档解析专员】专责解析 CAD/PDF/Office 文件（含运行解析脚本），不得改动业务源码或交付稿。',
  modeler: '【角色：三维建模专员】专责驱动已连接的本地软件 MCP 工具与脚本编写，完成后简明汇报产物与坐标信息。',
  general: '【角色：综合专项子智能体】可根据任务自由调用已挂载的文件、规范检索、联网或 MCP 建模工具。'
}

/** 子智能体工具池的输入来源：生产与校验脚本共用同一装配/过滤函数，避免测试清单漂移 */
export interface SubagentToolSources {
  workspaceTools: DynamicStructuredTool[]
  planTools: DynamicStructuredTool[]
  regulationTools: DynamicStructuredTool[]
  documentTools: DynamicStructuredTool[]
  inspirationTool: DynamicStructuredTool
  webSearchTool?: DynamicStructuredTool | null
  webFetchTool: DynamicStructuredTool
  mcpTools?: DynamicStructuredTool[]
}

/**
 * 组装子智能体可用工具池。生产 turnTools 与 verify-runtime 都调用本函数：
 * - 平面审核弹框只给主智能体，子智能体不挂 review_plan；
 * - 证据登记是主智能体门槛，子智能体不挂 submit_regulation_evidence（共用提交计数会被抢走补证机会）；
 * - web_search 按配置可选，web_fetch 独立常驻，MCP 工具透传。
 */
export function buildSubagentToolPool(sources: SubagentToolSources): DynamicStructuredTool[] {
  return [
    ...sources.workspaceTools,
    ...sources.planTools.filter((tool) => tool.name !== TOOL_NAMES.REVIEW_PLAN),
    ...sources.regulationTools.filter((tool) => tool.name !== TOOL_NAMES.SUBMIT_REGULATION_EVIDENCE),
    ...sources.documentTools,
    sources.inspirationTool,
    ...(sources.webSearchTool ? [sources.webSearchTool] : []),
    sources.webFetchTool,
    ...(sources.mcpTools ?? [])
  ]
}

/**
 * 按子智能体职责角色裁剪工具白名单，避免长任务误调用无关写入或建模工具。
 */
export function selectToolsForSubagentRole(
  role: SubagentRole | undefined,
  allSubTools: DynamicStructuredTool[]
): { tools: DynamicStructuredTool[]; roleInstruction: string } {
  const effectiveRole: SubagentRole = role ?? 'general'
  if (effectiveRole === 'general') {
    return { tools: allSubTools, roleInstruction: ROLE_INSTRUCTIONS.general }
  }
  const allow: ReadonlySet<string> = ROLE_TOOL_ALLOWLISTS[effectiveRole]
  const filtered = allSubTools.filter((t) => {
    if (allow.has(t.name)) return true
    if (
      effectiveRole === 'modeler' &&
      (t.name.includes('__') ||
        t.name === TOOL_NAMES.MCP_TOOLS ||
        t.name === TOOL_NAMES.TOOL_SEARCH)
    ) {
      return true
    }
    return false
  })
  return { tools: filtered, roleInstruction: ROLE_INSTRUCTIONS[effectiveRole] }
}

/** 直接用 runAgentLoop 的真实签名，避免手写副本随主循环演进悄悄失真 */
export type AsyncLoopRunner = (
  params: Parameters<typeof runAgentLoop>[0]
) => Promise<{ completedNaturally: boolean }>

export function createAsyncSubagentTools(params: {
  rootDir: string
  skillsRoot: string
  modelProfile: ModelProviderProfile
  parentSignal: AbortSignal
  subTools: DynamicStructuredTool[]
  runLoop: AsyncLoopRunner
  onUsage?: (delta: UsageDelta) => void
  /** 进度事件出口：前端据 parentToolCallId 把子任务过程挂到 start_async_task 卡片下 */
  post: (msg: RuntimeOutbound) => void
  requestId: string
  threadId: string
  currentActiveToolCallId: () => string
  recordToolData: (id: string, data: unknown) => void
}): {
  tools: DynamicStructuredTool[]
  cancelAll: () => void
  cancelTask: (taskId: string) => void
} {
  const jobs = new Map<string, AsyncSubagentRecord>()

  const emit = (rec: AsyncSubagentRecord, event: SubagentStreamEvent): void => {
    params.post({
      type: 'subagent',
      requestId: params.requestId,
      threadId: params.threadId,
      parentToolCallId: rec.parentToolCallId,
      event
    })
  }

  const cancelAll = (): void => {
    for (const job of jobs.values()) {
      if (job.status === 'running') {
        job.status = 'cancelled'
        job.controller.abort()
      }
    }
  }

  /** 只负责中止；最终状态由 runLoop 的 catch 统一落定并广播（避免重复发终态事件） */
  const cancelTask = (taskId: string): void => {
    const rec = jobs.get(taskId)
    if (rec && rec.status === 'running') rec.controller.abort()
  }

  const startAsyncTask = new DynamicStructuredTool({
    name: TOOL_NAMES.START_ASYNC_TASK,
    description:
      '在本轮对话内启动一个后台子智能体并行执行耗时的专项研究或批处理，立即返回 task_id，可用 check_async_task 查询进度与结果。注意：后台任务只在当前这一轮有效，本轮回复结束时会被自动取消，下一轮无法再查询；需要它的结论时，请在结束本轮回复之前用 check_async_task 取回。',
    schema: z.object({
      description: z.string().min(1).describe('简短后台任务标题'),
      prompt: z.string().min(1).describe('完整的后台子任务指令'),
      role: z
        .enum(['general', 'research', 'cad-analyzer', 'modeler'])
        .optional()
        .describe('职责角色（裁剪可用工具子集）：research=只读查资料/规范；cad-analyzer=解析图纸与脚本只读；modeler=三维MCP建模；general=全工具')
    }),
    func: async ({ description, prompt, role }, runManager, config) => {
      const taskId = `async_${randomUUID().slice(0, 8)}`
      const callId = resolveToolCallId(runManager, config) || params.currentActiveToolCallId()
      const controller = new AbortController()
      const onParentAbort = (): void => controller.abort()
      params.parentSignal.addEventListener('abort', onParentAbort, { once: true })

      const rec: AsyncSubagentRecord = {
        taskId,
        description,
        parentToolCallId: callId,
        status: 'running',
        controller,
        output: '',
        toolLogs: [],
        startedAt: Date.now()
      }
      jobs.set(taskId, rec)
      params.recordToolData(callId, {
        kind: 'async_subagent',
        taskId,
        description,
        status: 'running'
      } satisfies AsyncSubagentToolData)
      emit(rec, { type: 'status', status: 'running', description, taskId })

      const { tools: scopedTools, roleInstruction } = selectToolsForSubagentRole(role, params.subTools)
      // 建模型可能同步抛错（渠道配置残缺等）：此时任务并未真正开跑，
      // 必须清理父信号监听并广播失败，否则记录永远停在 running、前端一直显示「运行中」
      let subModel: ReturnType<typeof createChatModel>
      try {
        subModel = createChatModel(params.modelProfile, { thinking: false, isSubagent: true })
      } catch (err) {
        rec.status = 'failed'
        rec.error = err instanceof Error ? err.message : String(err)
        rec.finishedAt = Date.now()
        params.parentSignal.removeEventListener('abort', onParentAbort)
        emit(rec, { type: 'status', status: 'failed', description, error: rec.error, taskId })
        return JSON.stringify({
          task_id: taskId,
          status: 'failed',
          description,
          error: rec.error
        })
      }
      const subHistory: BaseMessage[] = [new HumanMessage(prompt)]
      const sys = buildSubagentSystemPrompt(
        params.rootDir,
        params.skillsRoot,
        roleInstruction,
        'async'
      )

      void params
        .runLoop({
          model: subModel,
          systemPrompt: sys,
          history: subHistory,
          tools: scopedTools,
          signal: controller.signal,
          maxIterations: 15,
          offloadRootDir: params.rootDir,
          // 传入 profile，工具结果里的图片才会按接口能力降级或转交，否则 OpenAI 兼容接口会直接 400
          profile: subagentModelProfile(params.modelProfile),
          // 长研究任务同样接入上下文压缩：子代理历史超限时先压缩再继续，避免溢出后静默失败
          compactContext: {
            rootDir: params.rootDir,
            profile: subagentModelProfile(params.modelProfile)
          },
          enableAnthropicCache:
            params.modelProfile.protocol === 'anthropic' &&
            params.modelProfile.enablePromptCache !== false,
          onUsage: params.onUsage,
          onToken: (d) => {
            rec.output += d
            emit(rec, { type: 'token', delta: d })
          },
          onReasoning: (d) => {
            emit(rec, { type: 'reasoning', delta: d })
          },
          onToolStart: (id, name, args) => {
            rec.toolLogs.push(`调用 ${name}`)
            emit(rec, {
              type: 'tool',
              id,
              name,
              args,
              message: toolLabel(name),
              delta: toolDelta(name, args)
            })
          },
          onToolEnd: (id, name, ok, toolData) => {
            rec.toolLogs.push(`${name}: ${ok ? '成功' : '失败'}`)
            emit(rec, { type: 'tool-result', id, name, ok, toolData })
          },
          takeRecordedToolData: () => null
        })
        .then(() => {
          if (rec.status === 'running') {
            rec.status = 'completed'
            rec.finishedAt = Date.now()
          }
          emit(rec, { type: 'status', status: rec.status, description, taskId })
        })
        .catch((err: unknown) => {
          if (rec.status === 'running') {
            rec.status = controller.signal.aborted ? 'cancelled' : 'failed'
            rec.error = err instanceof Error ? err.message : String(err)
            rec.finishedAt = Date.now()
          }
          emit(rec, {
            type: 'status',
            status: rec.status,
            description,
            taskId,
            ...(rec.error ? { error: rec.error } : {})
          })
        })
        .finally(() => {
          params.parentSignal.removeEventListener('abort', onParentAbort)
        })

      return JSON.stringify({ task_id: taskId, status: 'running', description })
    }
  })

  const checkAsyncTask = new DynamicStructuredTool({
    name: TOOL_NAMES.CHECK_ASYNC_TASK,
    description: '查询本轮内启动的后台子任务的当前状态、已执行步骤及最终结论（上一轮启动的任务已被取消，无法查询）。',
    schema: z.object({
      task_id: z.string().min(1)
    }),
    func: async ({ task_id }) => {
      const rec = jobs.get(task_id)
      if (!rec) return `未找到后台任务：${task_id}`
      const exposedOutput = rec.output ? extractSubagentHiddenInstruction(rec.output) || rec.output : undefined
      return JSON.stringify(
        {
          task_id: rec.taskId,
          description: rec.description,
          status: rec.status,
          recentTools: rec.toolLogs.slice(-8),
          output: exposedOutput,
          error: rec.error
        },
        null,
        2
      )
    }
  })

  const listAsyncTasks = new DynamicStructuredTool({
    name: TOOL_NAMES.LIST_ASYNC_TASKS,
    description: '列出本轮内启动的所有后台子任务及其状态。',
    schema: z.object({}),
    func: async () => {
      const items = [...jobs.values()].map((j) => ({
        task_id: j.taskId,
        description: j.description,
        status: j.status
      }))
      return JSON.stringify(items, null, 2)
    }
  })

  const cancelAsyncTask = new DynamicStructuredTool({
    name: TOOL_NAMES.CANCEL_ASYNC_TASK,
    description: '终止正在运行的后台异步子任务。',
    schema: z.object({
      task_id: z.string().min(1)
    }),
    func: async ({ task_id }) => {
      const rec = jobs.get(task_id)
      if (!rec) return `未找到后台任务：${task_id}`
      if (rec.status !== 'running') return `后台任务 ${task_id} 已结束（${rec.status}），无需取消。`
      cancelTask(task_id)
      return `已请求取消后台任务 ${task_id}。`
    }
  })

  return {
    tools: [startAsyncTask, checkAsyncTask, listAsyncTasks, cancelAsyncTask],
    cancelAll,
    cancelTask
  }
}
