import { HumanMessage, type BaseMessage } from './modelAdapter'
import type {
  ConversationRef,
  InputFile,
  ModelAnnotationRef,
  PptWorkbenchSelection,
  RuntimeInbound,
  RuntimeOutbound,
  SceneParam
} from '@shared/protocol'
import type { SelectedMcpConnector } from '@shared/mcp'
import { buildModelingPresetDirective, matchModelingPreset } from './presets'
import { sanitizeHistoryForResume } from './checkpoint'
import { preferredImageTool, resolveImageTaskRoute } from './imageRouting'
import { canUseAutomaticPlanRoute } from './modelingRoute'

type ChatMsg = Extract<RuntimeInbound, { type: 'chat' }>
type ResumeMsg = Extract<RuntimeInbound, { type: 'resume_suspended_turn' }>

// 直接用真实 bundle 类型（mcpBridge 不依赖 index.ts，无环）
import type { ConnectedMcpBundle } from './tools/mcpBridge'

export interface PrepareTurnContextParams {
  msg: ChatMsg | ResumeMsg
  isResumeTurn: boolean
  pendingSuspension: { toolName?: string; args?: Record<string, unknown> } | undefined
  history: BaseMessage[]
  skillsRoot: string
  availablePresets: unknown
  mcpServers: unknown[] | undefined
  connectMcp: (servers: unknown[], imageDir: string) => Promise<ConnectedMcpBundle | null>
  waitForUserAnswer: (id: string, questions: never, interaction?: 'host-readiness', fallbackPrompt?: string) => Promise<unknown>
  mcpImageDir: string
  post: (msg: RuntimeOutbound) => void
  requestId: string
  threadId: string
}

function describeAnnotations(annotations?: ModelAnnotationRef[]): string {
  if (!annotations?.length) return ''
  const entries: string[] = []
  for (const item of annotations) {
    const body = item.text.replace(/</g, '＜').replace(/>/g, '＞').trim()
    if (!body) continue
    const meta = JSON.stringify({
      title: item.title.trim() || item.path,
      path: item.path,
      count: item.count
    })
      .replace(/</g, '\\u003c')
      .replace(/>/g, '\\u003e')
    entries.push(`<annotation>\n${meta}\n${body}\n</annotation>`)
  }
  return entries.length > 0 ? `<annotations>\n${entries.join('\n')}\n</annotations>` : ''
}

/** 对齐原版 describeConversationRefs 格式：注入引用的历史对话路径供模型按需 read_file */
function describeConversationRefs(refs?: ConversationRef[]): string {
  if (!refs?.length) return ''
  const entries: string[] = []
  for (const item of refs) {
    const p = (item.path ?? '').trim()
    if (!p) continue
    const title = (item.title ?? '').trim() || '未命名对话'
    const meta = JSON.stringify({ title, path: p })
      .replace(/</g, '\\u003c')
      .replace(/>/g, '\\u003e')
    entries.push(
      `<conversation>\n${meta}\n用户附上了一段之前的历史对话记录，供你了解此前的需求、讨论结论与产出，在此基础上继续。\n请按需使用 read_file 或 grep 检索，不必通读；它是只读的历史记录，不要修改。\n</conversation>`
    )
  }
  return entries.length > 0 ? `<conversations>\n${entries.join('\n')}\n</conversations>` : ''
}

/** P9：插进标签属性的值转义尖括号、引号与 & */
function escapeAttr(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

/** 建模类任务按本轮连上的软件追加技能；一个都没连就只用目录声明的基础技能 */
const MODELING_HOST_SKILLS = new Set(['sketchup', 'blender', 'rhino', 'revit', '3dsmax'])

function resolveSceneSkills(scene: SceneParam | undefined, mcp: SelectedMcpConnector[] | undefined): string[] {
  if (!scene) return []
  const out = [...(scene.skills ?? [])]
  const connected = new Set(
    (mcp ?? []).map((connector) => connector.name?.toLowerCase()).filter(Boolean) as string[]
  )
  if (scene.skillsByHost) {
    for (const name of connected) {
      if (MODELING_HOST_SKILLS.has(name) && !out.includes(name)) out.push(name)
    }
  }
  for (const skill of scene.skillsIfConnected ?? []) {
    if (connected.has(skill) && !out.includes(skill)) out.push(skill)
  }
  return out
}

/** 插进标签正文的用户文本：与 annotations 一致，用全角尖括号替换，避免伪造标签 */
function escapeTagBody(value: string): string {
  return value.replace(/</g, '＜').replace(/>/g, '＞')
}

export function formatUserMessageWithContext(params: {
  text: string
  filelist?: InputFile[]
  annotations?: ModelAnnotationRef[]
  conversationRefs?: ConversationRef[]
  pptSelection?: PptWorkbenchSelection
  sceneParam?: SceneParam
  mcp?: SelectedMcpConnector[]
  mcpStatusBlocks?: string[]
  presetDirective?: string
}): string {
  const blocks: string[] = [params.text.trim()]

  const scene = params.sceneParam
  if (scene?.toolTitle || scene?.paramValues || scene?.skills?.length || scene?.templates?.length) {
    const kv = Object.entries(scene?.paramValues ?? {})
      .filter(([, v]) => v && v.trim())
      .map(([k, v]) => `  ${escapeTagBody(k)}: ${escapeTagBody(v)}`)
      .join('\n')
    const skills = resolveSceneSkills(scene, params.mcp)
    const templates = scene?.templates ?? []
    const imageTool = preferredImageTool(
      resolveImageTaskRoute({ featureCode: scene?.featureCode, toolTitle: scene?.toolTitle })
    )
    const attrs = [
      `tool="${escapeAttr(scene?.toolTitle ?? '')}"`,
      imageTool ? `image-tool="${escapeAttr(imageTool)}"` : '',
      skills.length > 0 ? `skills="${escapeAttr(skills.join(', '))}"` : '',
      templates.length > 0 ? `templates="${escapeAttr(templates.join(', '))}"` : ''
    ]
      .filter(Boolean)
      .join(' ')
    blocks.push(kv ? `<scene ${attrs}>\n${kv}\n</scene>` : `<scene ${attrs} />`)
  }

  if (params.presetDirective) {
    blocks.push(params.presetDirective)
  }

  if (params.mcp && params.mcp.length > 0) {
    blocks.push(`<mcp>${escapeTagBody(params.mcp.map((m) => m.name).join(', '))}</mcp>`)
  }

  if (params.mcpStatusBlocks && params.mcpStatusBlocks.length > 0) {
    blocks.push(...params.mcpStatusBlocks)
  }

  const convBlock = describeConversationRefs(params.conversationRefs)
  if (convBlock) blocks.push(convBlock)

  const annBlock = describeAnnotations(params.annotations)
  if (annBlock) blocks.push(annBlock)

  if (params.pptSelection?.documentPath) {
    const selMeta = JSON.stringify({
      documentPath: params.pptSelection.documentPath.replace(/\\/g, '/'),
      currentSlideId: params.pptSelection.currentSlideId,
      references: params.pptSelection.references,
      referenceLabels: params.pptSelection.referenceLabels
    })
      .replace(/</g, '\\u003c')
      .replace(/>/g, '\\u003e')
    blocks.push(
      `<ppt-workbench>\n${selMeta}\n用户当前在右侧 PPT 交互工作台选中了以上页面/元素范围。请优先调用 ppt_workbench(action="read") 查看结构并调用 ppt_workbench(action="suggest") 提交修改建议；禁止直接用 write_file 覆盖该 .pptx。\n</ppt-workbench>`
    )
  }

  if (params.filelist && params.filelist.length > 0) {
    const fileLines = params.filelist
      .filter((f) => f.path)
      .map((f) => {
        const roleTag =
          f.role === 'ppt_template'
            ? ' [role=ppt_template 仅参考版式与视觉语言，切勿照抄模板中示例数据]'
            : ''
        return `- ${escapeTagBody(f.name ?? 'file')} (${f.type ?? 'file'}, ${f.size ?? 0} bytes)${roleTag}: ${f.path!.replace(/\\/g, '/')}`
      })
    if (fileLines.length > 0) {
      blocks.push(`<files>\n用户随本条消息提供的本机文件绝对路径：\n${fileLines.join('\n')}\n</files>`)
    }
  }

  return blocks.filter(Boolean).join('\n\n')
}

/**
 * executeTurn 的上下文准备段（原内联块逐行外移）：
 * 连接 MCP 连接器 → host-readiness 引导（恢复轮重试 / 首轮弹窗）→ 组装用户消息入历史。
 */
export async function prepareTurnContext(
  params: PrepareTurnContextParams
): Promise<{ mcpBundle: ConnectedMcpBundle | null; extraMcpBundle: ConnectedMcpBundle | null }> {
  const { msg, isResumeTurn, pendingSuspension, history, skillsRoot, availablePresets } = params

  let mcpBundle: ConnectedMcpBundle | null = params.mcpServers && params.mcpServers.length > 0
    ? await params.connectMcp(params.mcpServers, params.mcpImageDir)
    : null
  let extraMcpBundle: ConnectedMcpBundle | null = null

  const retryFailedServers = async (): Promise<void> => {
    if (mcpBundle && mcpBundle.failedServers.length > 0) {
      extraMcpBundle = await params.connectMcp(mcpBundle.failedServers, params.mcpImageDir)
      mcpBundle.tools.push(...(extraMcpBundle?.tools ?? []))
      // serverPrompts 装的是整个提示段（<mcp-servers> / <mcp-status>）：
      // 重连成功后必须移除旧的失败提示段，否则同一条消息里既说连不上又说连上了
      const sections = (mcpBundle.serverPrompts ?? []).filter((s) => !s.startsWith('<mcp-status>'))
      sections.push(...(extraMcpBundle?.serverPrompts ?? []))
      mcpBundle.serverPrompts = sections
      mcpBundle.failedServers = extraMcpBundle?.failedServers ?? []
    }
  }

  if (isResumeTurn) {
    const resume = msg as ResumeMsg
    if (
      pendingSuspension?.toolName === '__host_readiness__' &&
      resume.resolution.kind === 'ask_user'
    ) {
      const choice = resume.resolution.answers[0]?.selected?.[0] || resume.resolution.answers[0]?.text || ''
      if (choice.includes('重试')) await retryFailedServers()
      const fallbackPrompt =
        typeof pendingSuspension.args?.fallbackPrompt === 'string'
          ? pendingSuspension.args.fallbackPrompt
          : ''
      if (fallbackPrompt) {
        // serverPrompts 是 string[]，模板插值会逗号拼接成一行；必须显式 join 分段
        const mcpPromptText = mcpBundle?.serverPrompts?.length
          ? mcpBundle.serverPrompts.join('\n\n')
          : ''
        const promptWithMcp = mcpPromptText
          ? `${fallbackPrompt}\n\n${mcpPromptText}`
          : fallbackPrompt
        history.push(new HumanMessage(promptWithMcp))
      }
    }
  } else {
    const { text, filelist, annotations, conversationRefs, pptSelection, sceneParam, mcp } = msg as ChatMsg
    const matchedPreset = matchModelingPreset(availablePresets as never, {
      text,
      sceneParam,
      mcp,
      hasAttachments: (filelist?.length ?? 0) > 0
    })
    const presetDirective = matchedPreset
      ? buildModelingPresetDirective(matchedPreset, { text, sceneParam, skillsRoot })
      : undefined
    const baseUserText = formatUserMessageWithContext({
      text,
      filelist,
      annotations,
      conversationRefs,
      pptSelection,
      sceneParam,
      mcp,
      presetDirective
    })

    // 对齐原版 host-readiness 引导：若已选的连接器尚未打开/握手失败，弹窗引导打开后一键重连
    if (mcpBundle && mcpBundle.failedServers.length > 0 && !canUseAutomaticPlanRoute({
      mode: (msg as ChatMsg).composerMode, text, sceneParam, filelist
    })) {
      const namesList = mcpBundle.failedServers
        .map((s) => s.hostState?.reason || s.label)
        .join('、')
      const answers = (await params.waitForUserAnswer(
        `host_${Date.now()}`,
        [
          {
            question: `以下设计软件连接器尚未就绪（${namesList}），请处理后重试连接或跳过：`,
            type: 'single_select',
            options: ['已打开，重试连接', '跳过连接器，先直接对话']
          }
        ] as never,
        'host-readiness',
        baseUserText
      )) as Array<{ selected?: string[]; text?: string }>
      const choice = answers[0]?.selected?.[0] || answers[0]?.text || ''
      if (choice.includes('重试')) await retryFailedServers()
    }

    const formattedUserText = formatUserMessageWithContext({
      text,
      filelist,
      annotations,
      conversationRefs,
      pptSelection,
      sceneParam,
      mcp,
      mcpStatusBlocks: mcpBundle?.serverPrompts,
      presetDirective
    })
    const cleanBeforePush = sanitizeHistoryForResume(history)
    if (cleanBeforePush.length !== history.length) {
      history.splice(0, history.length, ...cleanBeforePush)
    }
    history.push(new HumanMessage(formattedUserText))
  }

  return { mcpBundle, extraMcpBundle }
}
