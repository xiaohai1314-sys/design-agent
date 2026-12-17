/**
 * 斜杠菜单纯逻辑：触发解析、菜单项注册表组装、过滤与键盘导航。
 * 组件（components/chat/SlashMenu.tsx）只负责渲染与执行动作，规则都在这里以便单测。
 *
 * 菜单范围（LI 2026-12-05 裁定）：只装智能体特性——压缩上下文、旁问、上下文用量、
 * 换模型、从上一轮回答分叉。任务卡片/生图配方/模式切换/技能/灵感案例五类项目入口
 * 不进菜单；历史查询也不进菜单（只保留 Ctrl+K 快捷键，见 ChatHistoryRail）。
 */

export type SlashDrill = 'models'

export type SlashAction =
  | 'side-ask'
  | 'compact-context'
  | 'branch-fork'
  | 'switch-model'

export interface SlashItem {
  id: string
  /** 分组标题（根级菜单用） */
  group: string
  label: string
  /** Claude Code 式命令名：菜单行显示为 /btw、/compact…（模型子列表没有） */
  command?: string
  /** 右侧/次行说明（如当前模型名） */
  hint?: string
  /** 过滤匹配池：标题、别名、编号等都放进来 */
  keywords: string
  /** 信息行右侧的实测数据文本（仅 kind='info'） */
  detail?: string
  /** 置灰原因；有值即不可选，菜单里如实显示 */
  disabledReason?: string
  kind: 'action' | 'drill' | 'info'
  action?: SlashAction
  drill?: SlashDrill
  /** 动作载荷：模型 profile id */
  payload?: string
  /** 当前选中态标记（当前模型） */
  current?: boolean
}

/** 输入以「/」开头且其后没有空格/换行时，斜杠菜单处于激活态；返回过滤词（不含 /） */
export function parseSlashQuery(text: string): string | null {
  if (!text.startsWith('/')) return null
  const rest = text.slice(1)
  if (/[\s\n]/.test(rest)) return null
  return rest
}

/** 不区分大小写的子串过滤：label + hint + keywords 任一命中即可 */
export function filterSlashItems(items: SlashItem[], query: string): SlashItem[] {
  const q = query.trim().toLowerCase()
  if (!q) return items
  return items.filter((it) =>
    `${it.command ?? ''} ${it.label} ${it.hint ?? ''} ${it.keywords}`.toLowerCase().includes(q)
  )
}

/** 键盘导航：在可选（未置灰、非信息行）条目间循环移动，返回新的选中下标（基于全量列表） */
export function moveSlashSelection(items: SlashItem[], current: number, delta: number): number {
  const selectable: number[] = []
  items.forEach((it, idx) => {
    if (it.kind !== 'info' && !it.disabledReason) selectable.push(idx)
  })
  if (selectable.length === 0) return -1
  const pos = selectable.indexOf(current)
  if (pos < 0) return delta >= 0 ? selectable[0] : selectable[selectable.length - 1]
  const next = (pos + delta + selectable.length) % selectable.length
  return selectable[next]
}

/** 列表变化（过滤词/层级变化）后把选中项重置到第一个可选条目 */
export function firstSelectableIndex(items: SlashItem[]): number {
  return items.findIndex((it) => it.kind !== 'info' && !it.disabledReason)
}

// ---------------- 注册表组装 ----------------

export interface SlashRootData {
  /** 是否已有至少一条助手回答（分叉依据） */
  hasAssistantTurn: boolean
  /** 是否已配置可用模型（旁问/压缩的可用性依据） */
  hasApiKey: boolean
  /** 当前任务是否有回合正在运行（压缩需避开运行中回合） */
  running: boolean
  /** 是否有活动任务 */
  hasActiveTask: boolean
  /** 当前模型名（切换模型项的 detail） */
  currentModelLabel?: string
  /** 已配置模型渠道数 */
  profileCount: number
  /** 上下文用量信息行文本（无实测数据时为 null → 整行不出现） */
  contextUsageText: string | null
}

const AGENT = 'Commands'

export function buildRootItems(d: SlashRootData): SlashItem[] {
  const items: SlashItem[] = [
    {
      id: 'side-ask',
      group: AGENT,
      label: 'btw',
      command: 'btw',
      hint: 'Ask a side question without interrupting the main task; add it to the main conversation when ready',
      keywords: 'btw side ask 旁问 侧支 侧边 提问 顺便问',
      kind: 'action',
      action: 'side-ask',
      disabledReason: d.hasApiKey ? undefined : 'Configure an available model first'
    },
    {
      id: 'compact-context',
      group: AGENT,
      label: 'Compact context',
      command: 'compact',
      hint: 'Archive and summarize early conversation to free context',
      keywords: 'compact context 压缩 上下文 摘要 归档',
      kind: 'action',
      action: 'compact-context',
      disabledReason: !d.hasActiveTask
        ? 'No conversation is open'
        : d.running
          ? 'A turn is running; compact after it finishes'
          : !d.hasApiKey
            ? 'Configure an available model first'
            : undefined
    }
  ]
  if (d.contextUsageText) {
    items.push({
      id: 'context-usage',
      group: AGENT,
      label: 'Context usage',
      command: 'context',
      hint: 'Input tokens actually consumed by the most recent model call',
      keywords: 'context usage token 上下文 用量 占用',
      kind: 'info',
      detail: d.contextUsageText
    })
  }
  items.push(
    {
      id: 'branch-fork',
      group: AGENT,
      label: 'Fork from last answer',
      command: 'fork',
      hint: 'Copy history up to the last answer into a new conversation',
      keywords: 'fork branch 分叉 分支 新会话',
      kind: 'action',
      action: 'branch-fork',
      disabledReason: !d.hasActiveTask
        ? 'No conversation is open'
        : !d.hasAssistantTurn
          ? 'No answer to fork from yet'
          : undefined
    },
    {
      id: 'switch-model',
      group: AGENT,
      label: 'Switch model',
      command: 'model',
      hint: 'Switch the active model channel',
      keywords: 'model profile switch 模型 渠道 切换',
      kind: 'drill',
      drill: 'models',
      detail: d.currentModelLabel,
      disabledReason: d.profileCount === 0 ? 'No model channel configured' : undefined
    }
  )
  return items
}

export interface SlashProfileLike {
  id: string
  model: string
  label: string
}

export function buildModelItems(profiles: SlashProfileLike[], activeId?: string): SlashItem[] {
  return profiles.map((p) => ({
    id: `model:${p.id}`,
    group: 'Switch model',
    label: p.model || p.label,
    hint: p.label,
    keywords: `${p.model} ${p.label}`,
    kind: 'action' as const,
    action: 'switch-model' as const,
    payload: p.id,
    current: p.id === activeId
  }))
}

/**
 * 上下文用量信息行：最近一轮助手回合的实测 inputTokens（供应商 usage 事件回填，
 * 即最近一次模型调用实际吃进去的上下文量）÷ 模型上下文窗口。
 * 窗口未在渠道里声明时用运行时压缩模块的同款缺省 64000，并如实标注。
 */
export function formatContextUsage(
  lastInputTokens: number | undefined,
  contextWindowTokens: number | undefined
): string | null {
  if (!lastInputTokens || lastInputTokens <= 0) return null
  const win = contextWindowTokens && contextWindowTokens > 0 ? contextWindowTokens : 64000
  const pct = Math.min(100, Math.round((lastInputTokens / win) * 100))
  const fmt = (n: number): string => n.toLocaleString('en-US')
  return `${fmt(lastInputTokens)} / ${fmt(win)} (${pct}%)`
}
