/**
 * 会话历史定位条的纯逻辑：markdown 剥离、关键词匹配、当前回合计算、刻度聚合排布。
 * 与 DOM 测量无关的部分全部收在这里，组件只负责测量与渲染。
 */

export interface RailMarkLike {
  id: string
  kind: 'user' | 'assistant'
  text: string
  turnNo?: number
}

/** 刻度上下留白比例，避免首尾贴边导致悬浮卡被裁切 */
export const RAIL_EDGE_PAD = 0.03
/** 刻度热区高度上限（px） */
export const RAIL_MAX_HIT_PX = 7
/** 触发聚合的最小刻度间距（px）：相邻刻度中心距小于它就把相邻刻度并成组刻度 */
export const RAIL_MIN_GAP_PX = 5

/**
 * 预览文本轻量剥 markdown：去掉代码围栏与行内反引号、** / __ 粗体标记、
 * 行首标题 #、链接 [文字](url) 只留文字、图片 ![..](..) 整段去掉。
 * 只做展示层清理，不追求完整 markdown 语义。
 */
export function stripMarkdownPreview(text: string): string {
  return text
    .replace(/```[a-zA-Z0-9_-]*\n?/g, '') // 代码围栏（含语言标注）
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '') // 图片语法整段去掉
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1') // 链接只留文字
    .replace(/`([^`]*)`/g, '$1') // 行内代码去反引号
    .replace(/\*\*([^*]+)\*\*/g, '$1') // **粗体**
    .replace(/__([^_]+)__/g, '$1') // __粗体__
    .replace(/^[ \t]{0,3}#{1,6}[ \t]+/gm, '') // 行首标题标记
}

/** 折叠空白并截断，供悬停预览卡正文使用 */
export function previewText(text: string, max = 150): string {
  const flat = stripMarkdownPreview(text).replace(/\s+/g, ' ').trim()
  if (!flat) return ''
  return flat.length > max ? `${flat.slice(0, max)}…` : flat
}

/** 取首个非空行（剥 markdown 后、折叠行内空白、截断），供组刻度预览的成员首行 */
export function previewLine(text: string, max = 48): string {
  for (const rawLine of stripMarkdownPreview(text).split('\n')) {
    const line = rawLine.replace(/\s+/g, ' ').trim()
    if (line) return line.length > max ? `${line.slice(0, max)}…` : line
  }
  return '（空内容）'
}

/** 关键词匹配：对原文做不区分大小写的子串匹配；空关键词不命中任何条目 */
export function matchKeyword(text: string, keyword: string): boolean {
  const kw = keyword.trim().toLowerCase()
  if (!kw) return false
  return text.toLowerCase().includes(kw)
}

/** 在有序 marks 中筛出命中关键词的 id（保持原顺序） */
export function findMatchIds<T extends RailMarkLike>(marks: readonly T[], keyword: string): string[] {
  if (!keyword.trim()) return []
  return marks.filter((m) => matchKeyword(m.text, keyword)).map((m) => m.id)
}

/**
 * 下一个命中：从 orderedIds 中 afterId 之后（不含）开始向前循环找第一个命中 id。
 * afterId 为 null（或不在序列中）时从序列头开始找；无命中返回 null。
 * 回车连按即靠 afterId=上次跳到的命中 实现循环前进。
 */
export function nextMatchId(
  orderedIds: readonly string[],
  matchIds: ReadonlySet<string>,
  afterId: string | null
): string | null {
  const n = orderedIds.length
  if (n === 0 || matchIds.size === 0) return null
  const startIdx = afterId ? orderedIds.indexOf(afterId) : -1
  for (let step = 1; step <= n; step++) {
    const id = orderedIds[(startIdx + step) % n]
    if (matchIds.has(id)) return id
  }
  return null
}

/**
 * 当前回合：offsets 为各回合元素顶部在滚动内容坐标系中的位置（与 marks 同序）。
 * 当前回合 = 最后一个 top <= scrollTop + tolerance 的回合；一个都没过线时返回第一个；空序列返回 null。
 */
export function computeCurrentTurnId(
  offsets: readonly { id: string; top: number }[],
  scrollTop: number,
  tolerance = 24
): string | null {
  if (offsets.length === 0) return null
  let current: string | null = null
  for (const o of offsets) {
    if (o.top <= scrollTop + tolerance) current = o.id
    else break
  }
  return current ?? offsets[0].id
}

export interface RailGroup<T extends RailMarkLike = RailMarkLike> {
  /** 渲染 key：单刻度用成员 id，组刻度用首成员 id + 计数 */
  key: string
  /** 轨道上的归一化位置 0~1（均匀排布） */
  top: number
  members: T[]
}

export interface RailLayout<T extends RailMarkLike = RailMarkLike> {
  groups: RailGroup<T>[]
  /** 每根刻度的热区高度（px）：相邻刻度间距与上限取小，永不重叠 */
  hitHeightPx: number
}

/** 刻度目标间距，记录较少时保持紧凑，较多时自动铺满轨道 */
export const RAIL_TARGET_GAP_PX = 10

/** 第 idx 个（共 n 个）刻度的均匀排布位置 */
function uniformTop(idx: number, n: number, railHeightPx: number): number {
  if (n <= 1) return 0.5
  const availableSpan = 1 - RAIL_EDGE_PAD * 2
  const spacing = Math.min(RAIL_TARGET_GAP_PX / railHeightPx, availableSpan / (n - 1))
  const span = spacing * (n - 1)
  return (1 - span) / 2 + idx * spacing
}

/**
 * 刻度排布 + 聚合：
 * - 位置按顺序均匀排布，与真实滚动高度脱钩；记录较少时按 10px 紧凑排列，数量增加后铺满轨道；
 * - 相邻刻度间距（px，按轨道高度换算）>= RAIL_MIN_GAP_PX 时不聚合；
 * - 间距过小时把相邻刻度按 ceil(最小间距 / 实际间距) 个一组并成组刻度，
 *   组位置取组内成员位置的均值；
 * - 热区高度 = 相邻（组）刻度间距 px 与 RAIL_MAX_HIT_PX 的较小值，保证热区永不重叠；
 *   railHeightPx 未知（<=0）时退回不聚合、热区取上限。
 */
export function layoutRailBars<T extends RailMarkLike>(
  marks: readonly T[],
  railHeightPx: number
): RailLayout<T> {
  const n = marks.length
  if (n === 0) return { groups: [], hitHeightPx: RAIL_MAX_HIT_PX }
  if (n === 1 || railHeightPx <= 0) {
    return {
      groups: marks.map((m, i) => ({ key: m.id, top: uniformTop(i, n, railHeightPx), members: [m] })),
      hitHeightPx: RAIL_MAX_HIT_PX
    }
  }
  const spacingPx =
    Math.min(RAIL_TARGET_GAP_PX, ((1 - RAIL_EDGE_PAD * 2) * railHeightPx) / (n - 1))
  if (spacingPx >= RAIL_MIN_GAP_PX) {
    return {
      groups: marks.map((m, i) => ({ key: m.id, top: uniformTop(i, n, railHeightPx), members: [m] })),
      hitHeightPx: Math.min(RAIL_MAX_HIT_PX, spacingPx)
    }
  }
  const groupSize = Math.max(2, Math.ceil(RAIL_MIN_GAP_PX / spacingPx))
  const groups: RailGroup<T>[] = []
  for (let start = 0; start < n; start += groupSize) {
    const members = marks.slice(start, start + groupSize)
    const topSum = members.reduce((acc, _m, j) => acc + uniformTop(start + j, n, railHeightPx), 0)
    groups.push({
      key: `grp:${members[0].id}:${members.length}`,
      top: topSum / members.length,
      members
    })
  }
  const groupSpacingPx =
    groups.length > 1 ? ((groups[1].top - groups[0].top) * railHeightPx) : RAIL_MAX_HIT_PX
  return { groups, hitHeightPx: Math.min(RAIL_MAX_HIT_PX, Math.max(2, groupSpacingPx)) }
}
