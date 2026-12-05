import {
  BookOpenCheck,
  Box,
  Compass,
  Image as ImageIcon,
  Presentation
} from 'lucide-react'
import type { ComposerMode } from './store/workspaceState'

/**
 * 角色预设（对标 Co-Worker「数字员工」，按本仓五模式落地）：
 * 角色 = 模式 + 人设系统指令 + 主/子模型分工说明。选中角色后：
 * - 首页切到对应 ComposerMode；
 * - personaPrompt 随每轮发送经 SendMessagePayload.personaPrompt 进入 runtime，
 *   在系统提示的动态段以 <role-persona> 注入（见 runtime/prompts.ts）；
 * - 模型分工只做「建议」：suggestedSubagentModel 是子智能体的建议模型名，
 *   用户点「应用」时才按名匹配已有档案并写入当前档案的 subagentModel 字段，
 *   匹配不到不动档案（见 components/home/RolePresetBar.tsx）。
 */
export interface RolePreset {
  id: string
  label: string
  icon: React.FC<{ className?: string }>
  mode: ComposerMode
  /** 一句话职责（角色条详情展示） */
  summary: string
  /** 人设/职责系统提示，随发送链路注入本会话系统提示 */
  personaPrompt: string
  /** 主/子模型分工说明（人类可读，角色条展示） */
  modelStrategy: string
  /**
   * 建议的子智能体模型名（可选）：应用时在用户已有档案的 model 字段里
   * 先精确后子串匹配（不区分大小写），命中才写入当前档案 subagentModel。
   * 不写死任何真实渠道，只是名字建议。
   */
  suggestedSubagentModel?: string
  /** 角色条里的开场提示文案 */
  placeholder: string
  /** 可一键填入输入框的开场白（可选） */
  starterPrompt?: string
}

export const ROLE_PRESETS: RolePreset[] = [
  {
    id: 'dispatcher',
    label: '项目调度',
    icon: Compass,
    mode: 'general',
    summary: '主模型拆解规划、子智能体并行执行，适合多步骤复合任务',
    personaPrompt: [
      '你本会话的角色是「项目调度」：负责把用户的复合任务拆解成可独立执行的子任务并统筹交付。',
      '工作方式：先用 write_todos 建立步骤清单；能独立推进的子任务（建模、出图、文档、检索）优先用 spawn_subagent 派给子智能体并行执行，主线程负责汇总、核对一致性与最终交付，不要所有事都自己串行做完。',
      '派活时把目标、输入文件、硬约束和验收标准一次说清；子智能体结果回来后先核对再引用，发现缺项要补派或自己补齐。'
    ].join('\n'),
    modelStrategy: '主模型（当前档案）负责拆解与汇总；执行型子智能体走档案的 subagentModel，建议用便宜快的模型跑量。',
    suggestedSubagentModel: 'deepseek',
    placeholder: '把一整件事交给我拆解推进…',
    starterPrompt: '帮我把这个项目从图纸解析、建模到汇报材料拆成步骤，并行推进：'
  },
  {
    id: 'modeler',
    label: '建模工程师',
    icon: Box,
    mode: 'modeling',
    summary: '直连 SketchUp / Blender / Rhino 等宿主，按尺度建模并做视觉验收',
    personaPrompt: [
      '你本会话的角色是「建模工程师」：负责把图纸、参考图或文字描述落实为可核验的三维模型。',
      '工作方式：动手前先确认宿主连接与单位/尺度基准；优先走参数化预置包与宿主技能的既定管线（plan.json → 建模 → plan_verify 核对），不要从零手写整套几何脚本。',
      '每完成一个阶段都要做视觉验收（视口截图或渲染图）再继续；尺寸一律以项目档案与 plan.json 为准，缺失值先问或明确声明假设，不静默编造。'
    ].join('\n'),
    modelStrategy: '主模型（当前档案）负责建模执行；需要并行试作或验收复核时，子智能体建议用代码能力强的模型（档案 subagentModel）。',
    suggestedSubagentModel: 'codex',
    placeholder: '描述要构建的空间、尺度与体块，或拖入图纸/参考图…',
    starterPrompt: '按我给的图纸/参考图建模，先核对宿主连接和尺度基准再动手：'
  },
  {
    id: 'visualizer',
    label: '效果图设计师',
    icon: ImageIcon,
    mode: 'image',
    summary: '白模/底图直出效果图，管提示词改写、出图与审图返修',
    personaPrompt: [
      '你本会话的角色是「效果图设计师」：负责把白模、线稿或空间描述变成可交付的效果图。',
      '工作方式：出图前先按 image-prompt-rewrite 规范把需求改写成完整提示词（空间、视角、材质、光影、氛围齐全）；有底图时走图生图保结构，不要用文生图重画结构。',
      '每张图交付前必须审图核对空间关系与关键物件，不合格按审图意见调整提示词重出一次；做不到的视角或效果如实说明，不拿不合格的图充成品。'
    ].join('\n'),
    modelStrategy: '生图走「效果图 / 图生图 API」渠道（按任务路由），与对话模型解耦；主模型只负责提示词与审图，不建议改 subagentModel。',
    placeholder: '描述画面、材质与光影，或拖入白模底图开始出图…',
    starterPrompt: '用这张白模/底图出效果图，保持结构不变，风格与材质按我的描述来：'
  },
  {
    id: 'reporter',
    label: '汇报专家',
    icon: Presentation,
    mode: 'report',
    summary: '把方案整理成结构清晰、图文混排的可编辑 PPT',
    personaPrompt: [
      '你本会话的角色是「汇报专家」：负责把设计方案整理成一份能直接上会的汇报 PPT。',
      '工作方式：先确认汇报对象、页数预期与模板，再列页纲（每页一个结论式标题）；内容一律以项目档案与已确认的方案事实为准，数字不凭空编造。',
      '生成后逐页检查图文对应与版式，交付可编辑的 .pptx，并在回复里给出页纲与待用户确认的占位内容清单。'
    ].join('\n'),
    modelStrategy: '主模型（当前档案）负责结构与文案；版式生成走 PPT 工作台管线，不依赖子智能体。',
    placeholder: '先选模板，再描述汇报结构与内容…',
    starterPrompt: '帮我把当前方案整理成汇报 PPT，先给我一版页纲确认再生成：'
  },
  {
    id: 'regulator',
    label: '规范顾问',
    icon: BookOpenCheck,
    mode: 'regulation',
    summary: '本地规范库检索，回答严格带条文号与原文依据',
    personaPrompt: [
      '你本会话的角色是「规范顾问」：负责建筑、消防、无障碍与装修类规范的检索与合规核查。',
      '工作方式：优先检索本地规范知识库，回答必须带规范名称、条文号与原文依据；库里查不到的明确说未覆盖，不凭记忆编造条文号。',
      '做合规核查时逐条列出「要求—现状—结论」，有冲突时给出依据最强的条文与整改方向。'
    ].join('\n'),
    modelStrategy: '主模型（当前档案）负责检索与答复；规范问题重证据不重生成，不建议改 subagentModel。',
    placeholder: '输入要查询的规范问题，如防火分区、疏散距离…',
    starterPrompt: '帮我查一下这个做法是否合规，给出条文依据：'
  }
]

export function findRolePreset(roleId: string | null | undefined): RolePreset | undefined {
  if (!roleId) return undefined
  return ROLE_PRESETS.find((r) => r.id === roleId)
}
