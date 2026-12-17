import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { z } from 'zod'
import { DynamicStructuredTool } from './modelAdapter'
import { HumanMessage, type BaseMessage } from './modelAdapter'
import type {
  ComposerMode,
  ImageGenConfig,
  ModelProviderProfile,
  RuntimeOutbound,
  SceneParam,
  TodoItem,
  WebSearchConfig
} from '@shared/protocol'
import { createChatModel } from './modelFactory'
import { buildSubagentSystemPrompt, extractSubagentHiddenInstruction } from './prompts'
import { resolvePresetsRoot } from './presets'
import { toolDelta, toolLabel } from './toolMeta'
import { resolveToolCallId } from './tools/callId'
import {
  buildSubagentToolPool,
  createAsyncSubagentTools,
  selectToolsForSubagentRole,
  type AsyncLoopRunner
} from './tools/asyncSubagents'
import { createDeliverTool } from './tools/deliver'
import { createAskUserTool } from './tools/askUser'
import { createWorkspaceTools } from './tools/workspaceTools'
import { createImageTools, profileSeesImages, subagentModelProfile } from './tools/imageTools'
import {
  createVideoTools,
  VIDEO_FRAME_QC_INSTRUCTION,
  VIDEO_FRAME_QC_SYSTEM
} from './tools/videoTools'
import { createModelingTools } from './tools/modelingTools'
import { createModelingGateTool } from './tools/modelingGateTool'
import { createAutomaticModelingTool } from './tools/automaticModelingTool'
import { createModelDeliveryValidator } from './tools/modelingDelivery'
import { createModelingPrecisionTools } from './tools/modelingPrecisionTools'
import { createImageDescriber } from './tools/imageDescribe'
import { createLocalRegulationTools, type RegulationEvidenceTracker } from './tools/regulationTool'
import { createDocumentTools } from './tools/documentTool'
import { createSkillAuthoringTool } from './tools/skillAuthoringTool'
import { createWebSearchTool } from './tools/webSearchTool'
import { createWebFetchTool } from './tools/webFetchTool'
import { createSearchInspirationTool } from './tools/inspirationTool'
import { createPptWorkbenchTool } from './tools/pptWorkbenchTool'
import { createProjectProfileTool } from './tools/projectProfileTool'
import { createProjectSchemeTool } from './tools/projectSchemeTool'
import { createProjectChangeTool } from './tools/projectChangeTool'
import { createProjectRulesTool } from './tools/projectRulesTool'
import { createProjectDeliveryTool } from './tools/projectDeliveryTool'
import { createP1PlanTools } from './tools/p1PlanTools'
import { createPlanTools } from './tools/planTools'
import { createImageReviewTool } from './tools/imageReviewTool'
import { droppedToolNames, type ToolGroupKey } from './toolModePolicy'
import { TOOL_NAMES } from './tools/toolNames'

export { detectExtraRuntimePaths, findPythonExe } from './runtimePaths'

/** executeTurn 的工具装配段（原内联块逐行外移）：主工具集 + 子智能体工具集 + 延迟 MCP 装配入口。 */
export interface TurnToolsParams {
  rootDir: string
  skillsRoot: string
  modelProfile: ModelProviderProfile
  imageGenConfig?: ImageGenConfig
  webSearchConfig?: WebSearchConfig
  regulationFolder?: string
  /** 语义模型目录与侧车索引目录：两者齐备时规范检索走关键词 + 向量混合 */
  textEmbedModelDir?: string
  regSemanticDir?: string
  documentFolder?: string
  inspirationFolder?: string
  clipModelDir?: string
  turnSceneParam: SceneParam | undefined
  /** 输入区模式：按模式裁剪主智能体工具集（缺省 general 不裁剪） */
  composerMode?: ComposerMode
  /** 单次生图渠道覆盖：本轮出图优先走该渠道，不改全局主渠道 */
  preferredImageChannelId?: string
  pptSelection: unknown
  filelistPaths: string[]
  conversationRefPaths: string[]
  projectMemoryFile: string
  projectProfileFile: string
  visionProfile: ModelProviderProfile | null
  imageDescriber: ReturnType<typeof createImageDescriber> | undefined
  mainSeesImages: boolean
  signal: AbortSignal
  requireApproval: (toolName: string, args: Record<string, unknown>, id: string) => Promise<void>
  waitForUserAnswer: (id: string, questions: never, interaction?: 'host-readiness', fallbackPrompt?: string) => Promise<unknown>
  waitForImageEdit: (id: string, imagePath: string, hint: string) => Promise<unknown>
  /** 透视标定中断：返回 4 线 + 已知长度 + 图尺寸（未注入则不注册该工具） */
  waitForPerspectiveCalibration?: (
    id: string,
    imagePath: string,
    hint: string
  ) => Promise<import('@shared/protocol').PerspectiveCalibrationAnswer>
  waitForPlanReview: (id: string, planPath: string, prepPath: string, hint: string) => Promise<unknown>
  recordToolData: (id: string, data: unknown) => void
  currentActiveToolCallId: () => string
  extraEnvPaths: string[]
  pythonExe: string
  mcpTools: DynamicStructuredTool[]
  /** 规范严格证据模式（设置项）：正文引用但未登记证据时由主循环补一轮 */
  regulationStrict?: boolean
  addUsage: (delta: never, opts?: { subagent?: boolean }) => void
  post: (msg: RuntimeOutbound) => void
  requestId: string
  threadId: string
  onDeliver: (items: Array<Record<string, unknown>>) => void
  onAsyncCancelRegistered: (cancel: () => void) => void
  runLoop: AsyncLoopRunner
}

export function createTurnTools(params: TurnToolsParams): {
  allTools: DynamicStructuredTool[]
  cancelAsyncTask: (taskId: string) => void
  /** 严格证据模式的状态探针（本轮是否检索过 / 登记过证据） */
  regulationEvidence: RegulationEvidenceTracker
} {
  const { rootDir, skillsRoot, modelProfile, signal, post, requestId, threadId } = params
  const regulationEvidence: RegulationEvidenceTracker = { searched: false, submitted: false }

  const protectedPptPaths: string[] = (
    params.pptSelection as { documentPath?: string } | undefined
  )?.documentPath
    ? [(params.pptSelection as { documentPath: string }).documentPath]
    : []
  const allowedReadPaths = [...params.filelistPaths, ...params.conversationRefPaths]
  const automaticModelParams = {
    rootDir, skillsRoot, pythonExe: params.pythonExe, signal, allowedReadPaths,
    recordToolData: params.recordToolData
  }
  const automaticModelTool = createAutomaticModelingTool(automaticModelParams)
  const modelingGateTool = createModelingGateTool({ rootDir, recordToolData: params.recordToolData as never })
  // 灵感库目录必须可读：AI 搜出灵感图后要能 read_file 看图 / 垫图，
  // 否则 search_inspiration 命中的路径全部被路径鉴权拦截（闭环断裂）。
  // 规范库与文档知识库目录同理：检索工具只读，但引用条文原文/文档片段需要 read_file 放行。
  const inspirationRoot = params.inspirationFolder?.trim()
  const regulationRoot = params.regulationFolder?.trim()
  const documentRoot = params.documentFolder?.trim()
  const readOnlyRoots = [
    skillsRoot,
    resolvePresetsRoot(undefined, skillsRoot),
    inspirationRoot,
    regulationRoot,
    documentRoot
  ].filter((p): p is string => Boolean(p))

  const baseTools = createWorkspaceTools({
    rootDir,
    readOnlyRoots,
    projectMemoryPath: params.projectMemoryFile,
    extraEnvPaths: params.extraEnvPaths,
    protectedPptPaths,
    allowedReadPaths,
    signal,
    requireApproval: params.requireApproval,
    recordToolData: params.recordToolData,
    modelSeesImages: params.mainSeesImages,
    describeImage: params.imageDescriber,
    onTodosChange: (_todos: TodoItem[]) => {}
  })

  const askUserTool = createAskUserTool({
    waitForUserAnswer: params.waitForUserAnswer as never,
    recordToolData: params.recordToolData
  })

  // 本轮审图裁决：deliver 用它做硬闸门（未通过的图片禁止交付，显式严格模式还要求已审）。
  // Windows 盘符与路径大小写不敏感，统一规范化 key；覆盖写入同名文件时清掉旧裁决。
  const reviewKey = (p: string): string => {
    const norm = p.replace(/\\/g, '/')
    return process.platform === 'win32' ? norm.toLowerCase() : norm
  }
  const reviewVerdicts = new Map<string, { pass: boolean; issues: string[]; sha256: string }>()

  const imageTools = createImageTools({
    rootDir,
    allowedReadPaths,
    readOnlyRoots,
    modelProfile,
    imageGenConfig: params.imageGenConfig,
    preferredImageChannelId: params.preferredImageChannelId,
    sceneParam: params.turnSceneParam,
    signal,
    requireApproval: params.requireApproval,
    waitForImageEdit: params.waitForImageEdit as never,
    recordToolData: params.recordToolData,
    onImageWritten: (path) => reviewVerdicts.delete(reviewKey(path))
  })

  // 视频工具（功能三）：仅当有渠道显式启用视频协议时才注册（createVideoTools 内部判定）
  const videoTools = createVideoTools({
    rootDir,
    allowedReadPaths,
    imageGenConfig: params.imageGenConfig,
    signal,
    requireApproval: params.requireApproval,
    recordToolData: params.recordToolData,
    // 出片视觉质检默认关闭；开启且配了视觉模型时，把首/中/尾三帧交给视觉模型判黑屏/畸变
    ...(params.imageGenConfig?.videoQc && params.visionProfile
      ? {
          describeFrame: createImageDescriber({
            modelProfile: params.visionProfile,
            signal,
            systemPrompt: VIDEO_FRAME_QC_SYSTEM,
            instruction: VIDEO_FRAME_QC_INSTRUCTION
          })
        }
      : {}),
    // 轮询进度推给前端运行中的工具卡（不落 transcript）
    onProgress: (callId, ev) => {
      params.post({
        type: 'tool-progress',
        requestId: params.requestId,
        threadId: params.threadId,
        id: callId,
        progress: {
          kind: 'video',
          taskId: ev.taskId,
          phase: ev.phase,
          status: ev.status,
          pollCount: ev.pollCount
        }
      })
    }
  })

  // 建模真实度工具组（第 1 项验收闭环叠图比对；第 3 项深度估计等渠道工具在 createModelingTools 内判定）
  const modelingTools = createModelingTools({
    rootDir,
    imageGenConfig: params.imageGenConfig,
    signal,
    allowedReadPaths,
    requireApproval: params.requireApproval,
    recordToolData: params.recordToolData as never
  })

  // P1 精度闭环：透视定标与尺寸修正计划（纯函数已就位，这里接成正式工具）
  const precisionTools = createModelingPrecisionTools({
    rootDir,
    allowedReadPaths,
    recordToolData: params.recordToolData,
    waitForPerspectiveCalibration: params.waitForPerspectiveCalibration
  })

  const regulationTools = createLocalRegulationTools({
    rootDir,
    regulationFolder: params.regulationFolder,
    pythonExe: params.pythonExe,
    textEmbedModelDir: params.textEmbedModelDir,
    regSemanticDir: params.regSemanticDir,
    recordToolData: params.recordToolData,
    tracker: regulationEvidence
  })

  const documentTools = createDocumentTools({
    documentFolder: params.documentFolder,
    pythonExe: params.pythonExe,
    // 文档索引重建等运行时长任务：经 job-event 上报主进程账本（JobDock 展示）
    onJob: (ev) => params.post(ev)
  })

  const skillAuthoringTools = createSkillAuthoringTool({
    overlayRoot: process.env.DESIGN_AGENT_SKILLS_OVERLAY_ROOT,
    bundledSkillsRoot: skillsRoot
  })

  const webSearchTool = createWebSearchTool({
    config: params.webSearchConfig,
    signal,
    recordToolData: params.recordToolData
  })

  // 网页正文抓取：检索摘要只有 ~360 字，规范原文/参数表常被截断；独立注册（不依赖搜索通道配置）
  const webFetchTool = createWebFetchTool({ signal })

  const inspirationTool = createSearchInspirationTool({
    inspirationFolder: params.inspirationFolder,
    clipModelDir: params.clipModelDir,
    webSearchConfig: params.webSearchConfig,
    pythonExe: params.pythonExe,
    signal,
    recordToolData: params.recordToolData
  })

  const pptWorkbenchTool = createPptWorkbenchTool({
    rootDir,
    pptSelection: params.pptSelection as never,
    recordToolData: params.recordToolData,
    onEmitProposal: (proposal) => {
      post({ type: 'ppt_proposal', requestId, threadId, proposal })
    }
  })

  const projectProfileTool = createProjectProfileTool({ profilePath: params.projectProfileFile, rootDir })
  const projectSchemeTool = createProjectSchemeTool({ profilePath: params.projectProfileFile, rootDir })
  const projectChangeTool = createProjectChangeTool({
    rootDir,
    profilePath: params.projectProfileFile,
    skillsRoot,
    pythonExe: params.pythonExe,
    signal
  })
  const projectRulesTool = createProjectRulesTool({ profilePath: params.projectProfileFile })
  const projectDeliveryTool = createProjectDeliveryTool({
    rootDir,
    skillsRoot,
    pythonExe: params.pythonExe,
    projectProfileFile: params.projectProfileFile,
    signal
  })
  const p1PlanTools = createP1PlanTools({
    rootDir,
    skillsRoot,
    pythonExe: params.pythonExe,
    projectProfileFile: params.projectProfileFile,
    allowedReadPaths,
    signal
  })
  const planTools = createPlanTools({
    projectProfileFile: params.projectProfileFile,
    rootDir,
    pythonExe: params.pythonExe,
    skillsRoot,
    signal,
    allowedReadPaths,
    waitForPlanReview: params.waitForPlanReview as never
  })
  const imageReviewTool = params.visionProfile
    ? createImageReviewTool({
        rootDir,
        modelProfile: params.visionProfile,
        profilePath: params.projectProfileFile,
        allowedReadPaths,
        readOnlyRoots,
        signal,
        recordToolData: params.recordToolData,
        onReviewed: (path, verdict, sha256) => reviewVerdicts.set(reviewKey(path), { ...verdict, sha256 })
      })
    : null

  const deliverTool = createDeliverTool({
    rootDir,
    onDeliver: params.onDeliver as never,
    getReviewVerdict: (path) => {
      const verdict = reviewVerdicts.get(reviewKey(path))
      return verdict && createHash('sha256').update(readFileSync(path)).digest('hex') === verdict.sha256
        ? verdict : undefined
    },
    reviewGate: params.imageGenConfig?.reviewGate,
    validateModel: createModelDeliveryValidator(automaticModelParams)
  })

  // 子智能体可能换了模型（subagentModel），能不能看图要按它自己的模型判断，不能沿用主模型的结论。
  // 子智能体看不了图时，图片交给视觉模型转述；没配独立视觉模型但主模型能看图时，visionProfile 就是主模型。
  const subProfile = subagentModelProfile(modelProfile)
  const subSeesImages = profileSeesImages(subProfile)
  const subImageDescriber = subSeesImages
    ? undefined
    : (params.imageDescriber ??
      (params.visionProfile ? createImageDescriber({ modelProfile: params.visionProfile, signal }) : undefined))
  const subWorkspaceTools = createWorkspaceTools({
    rootDir,
    readOnlyRoots,
    projectMemoryPath: params.projectMemoryFile,
    extraEnvPaths: params.extraEnvPaths,
    protectedPptPaths,
    allowedReadPaths,
    signal,
    requireApproval: params.requireApproval,
    recordToolData: () => {},
    modelSeesImages: subSeesImages,
    describeImage: subImageDescriber,
    onTodosChange: () => {}
  })

  // 子智能体能力对齐原版 SubagentMcpScope + SubagentSkills：透传 MCP 工具、规范检索与联网检索
  const subagentAllTools = buildSubagentToolPool({
    workspaceTools: subWorkspaceTools,
    planTools,
    regulationTools,
    documentTools,
    inspirationTool,
    webSearchTool,
    webFetchTool,
    mcpTools: params.mcpTools
  })

  const asyncSub = createAsyncSubagentTools({
    rootDir,
    skillsRoot,
    modelProfile,
    parentSignal: signal,
    subTools: subagentAllTools,
    runLoop: params.runLoop,
    // 子智能体用量计入累计，但不能覆写主会话的上下文用量（lastInputTokens）
    onUsage: (delta) => params.addUsage(delta as never, { subagent: true }),
    post: params.post,
    requestId: params.requestId,
    threadId: params.threadId,
    currentActiveToolCallId: params.currentActiveToolCallId,
    recordToolData: params.recordToolData
  })
  params.onAsyncCancelRegistered(asyncSub.cancelAll)

  const taskSubagentTool = new DynamicStructuredTool({
    name: TOOL_NAMES.TASK,
    description:
      '委派一个独立子智能体执行专项子任务（例如：深度扫描大型图纸/文档、驱动已连接的 MCP 三维软件工具、或独立查规范并编写生成脚本），返回精炼结果摘要以节省主上下文。',
    schema: z.object({
      description: z.string().min(1).describe('子任务简短标题（5~15字，展示在胶囊卡片上）'),
      prompt: z.string().min(1).describe('给子智能体的完整、自包含任务指令与文件路径'),
      role: z
        .enum(['general', 'research', 'cad-analyzer', 'modeler'])
        .optional()
        .describe('子智能体角色（用于裁剪可用工具子集）：research=只读调研/查规范；cad-analyzer=图纸与文档解析；modeler=三维MCP建模；general=全工具')
    }),
    func: async ({ prompt: subPrompt, role }, runManager, config) => {
      const parentToolCallId = resolveToolCallId(runManager, config) || params.currentActiveToolCallId()
      const { tools: scopedSubTools, roleInstruction } = selectToolsForSubagentRole(
        role,
        subagentAllTools
      )
      const subModel = createChatModel(modelProfile, { thinking: false, isSubagent: true })
      const subHistory: BaseMessage[] = [new HumanMessage(subPrompt)]
      let subFinalText = ''

      await params.runLoop({
        model: subModel,
        systemPrompt: buildSubagentSystemPrompt(rootDir, skillsRoot, roleInstruction),
        history: subHistory,
        tools: scopedSubTools,
        signal,
        maxIterations: 15,
        offloadRootDir: rootDir,
        diagnosticsRoot: rootDir,
        enableAnthropicCache:
          modelProfile.protocol === 'anthropic' && modelProfile.enablePromptCache !== false,
        profile: subProfile,
        // 子任务同样接入上下文压缩，避免长研究任务溢出后静默失败
        compactContext: { rootDir, profile: subProfile },
        onUsage: (delta) => params.addUsage(delta as never, { subagent: true }),
        onToken: (delta) => {
          subFinalText += delta
          post({
            type: 'subagent',
            requestId,
            threadId,
            parentToolCallId,
            event: { type: 'token', delta }
          })
        },
        onReasoning: (delta) => {
          post({
            type: 'subagent',
            requestId,
            threadId,
            parentToolCallId,
            event: { type: 'reasoning', delta }
          })
        },
        onToolStart: (id, name, args) => {
          post({
            type: 'subagent',
            requestId,
            threadId,
            parentToolCallId,
            event: { type: 'tool', id, name, args, message: toolLabel(name), delta: toolDelta(name, args) }
          })
        },
        onToolEnd: (id, name, ok, toolData) => {
          post({
            type: 'subagent',
            requestId,
            threadId,
            parentToolCallId,
            event: { type: 'tool-result', id, name, ok, toolData }
          })
        },
        takeRecordedToolData: () => null
      })

      // 只把子智能体的最终结论交回主上下文，中间过程不再整段回灌。
      // [INSTRUCTION_TO_MAIN_AGENT] 隐藏通道：子智能体在等待用户确认时给主智能体的续跑指令，
      // 转成工具结果内的提示（用户永远看不到工具原始结果），正文中的该块内容不再重复展示。
      const finalText = lastAiTextOf(subHistory) || subFinalText.trim().slice(-4000)
      return extractSubagentHiddenInstruction(finalText) || finalText || '子任务已执行完毕。'
    }
  })

  const allTools: DynamicStructuredTool[] = [
    ...baseTools,
    askUserTool,
    ...imageTools,
    ...videoTools,
    ...modelingTools,
    ...precisionTools,
    modelingGateTool,
    automaticModelTool,
    ...regulationTools,
    ...documentTools,
    ...skillAuthoringTools,
    inspirationTool,
    ...(webSearchTool ? [webSearchTool] : []),
    webFetchTool,
    ...(pptWorkbenchTool ? [pptWorkbenchTool] : []),
    deliverTool,
    projectProfileTool,
    projectSchemeTool,
    projectChangeTool,
    projectRulesTool,
    projectDeliveryTool,
    ...planTools,
    ...p1PlanTools,
    ...(imageReviewTool ? [imageReviewTool] : []),
    taskSubagentTool,
    ...asyncSub.tools
  ]

  // 按输入区模式裁剪：只去掉与当前意图无关的重型工具组；
  // 文件读写/交付/检索/子任务/项目记忆等核心工具在所有模式下都保留。
  const groups: Record<ToolGroupKey, DynamicStructuredTool[]> = {
    image: imageTools,
    video: videoTools,
    modeling: [...modelingTools, modelingGateTool, automaticModelTool],
    precision: precisionTools,
    plan: planTools,
    ppt: pptWorkbenchTool ? [pptWorkbenchTool] : [],
    review: imageReviewTool ? [imageReviewTool] : []
  }
  const dropNames = droppedToolNames(params.composerMode, groups)
  const finalTools = dropNames.size > 0 ? allTools.filter((t) => !dropNames.has(t.name)) : allTools

  return {
    allTools: finalTools,
    cancelAsyncTask: asyncSub.cancelTask,
    regulationEvidence
  }
}

function lastAiTextOf(history: BaseMessage[]): string {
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
