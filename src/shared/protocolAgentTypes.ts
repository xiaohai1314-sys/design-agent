import type { FileCategory } from './fileCategory'

/** 智能体交互/附件/场景等基础共享类型（原 protocol.ts 拆分，由 protocol.ts 统一转出）。 */
export interface AgentToolAction {
  name: string
  args: Record<string, unknown>
  description?: string
  toolCallId?: string
}

export interface AuthorizationRequestContext {
  authRequestId: string
  toolCallId?: string
  messageId: string
  turnNum: number
}

export type AgentDecision =
  | { type: 'approve'; scope?: 'once' | 'all' }
  | { type: 'reject'; message?: string }

export type PermissionMode = 'default' | 'auto'

export type AttachmentRole = 'project_material' | 'ppt_template'

export interface AgentAttachment {
  role?: AttachmentRole
  path: string
  name: string
  kind: 'image' | 'file'
  size?: number
}

export interface InputFile {
  role?: AttachmentRole
  path?: string
  type?: string
  name?: string
  size?: number
}

export interface SceneParam {
  toolTitle?: string
  /** 任务目录 featureCode（如 B4.4）；目录提交时由 compose 写入，供生图渠道按任务路由使用 */
  featureCode?: string
  paramValues?: Record<string, string>
  /** 目录声明的推荐技能，运行时拼进 <scene> 让模型优先加载，不必从全部技能里盲选 */
  skills?: string[]
  /** 推荐先读的子模板（相对技能根），命中时省掉一次技能内部再路由 */
  templates?: string[]
  /** 按本轮已连接的建模 MCP 追加对应技能：B3.5–B3.12 这类"看用户装了什么"的任务用 */
  skillsByHost?: boolean
  /** 只有对应 MCP 连接器真的连上时才追加的技能（如 photoshop），没连就不提，免得模型白读一遍 */
  skillsIfConnected?: string[]
}

export interface ModelAnnotationRef {
  title: string
  path: string
  count: number
  text: string
}

/** 对齐原版 conversationRef.ts：用户消息引用的历史对话胶囊 */
export interface ConversationRef {
  title: string
  path: string
}

export type DeliverableKind = FileCategory

export interface Deliverable {
  path: string
  title: string
  kind: DeliverableKind
  size?: number
}

export interface AskQuestion {
  question: string
  type: 'single_select' | 'multi_select'
  options: string[]
}

export interface AskAnswer {
  question: string
  selected: string[]
  text?: string
}

export interface AskUserToolData {
  kind: 'ask_user'
  questions: AskQuestion[]
  answers: AskAnswer[]
}

export interface AskImageEditToolData {
  kind: 'ask_image_edit'
  hint: string
  sourcePath: string
  editedPath?: string
  /** 原分辨率独立透明 mask（透明区=待编辑区），供 edit_image_with_ref 的 mask_image_path 使用 */
  maskPath?: string
  result: 'confirmed' | 'cancelled'
}
