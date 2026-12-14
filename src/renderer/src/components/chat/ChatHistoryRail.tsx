import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import clsx from 'clsx'
import { Search, X } from 'lucide-react'
import {
  computeCurrentTurnId,
  findMatchIds,
  layoutRailBars,
  nextMatchId,
  previewLine,
  previewText,
  type RailMarkLike
} from '../../historyRail'

export interface ChatHistoryMark extends RailMarkLike {
  /** 对应回合元素的 data-turn-id（= RailMarkLike.id） */
  id: string
  kind: 'user' | 'assistant'
  /** 用户提问原文 / 助手回复正文（悬停预览与关键词查询用） */
  text: string
  /** 用户提问序号（1 起），助手沿用所属提问序号 */
  turnNo?: number
  /** 原消息时间，用于在同一天的密集回合中快速区分 */
  createdAt?: number
}

const SHOW_ASSISTANT_KEY = 'design-agent:history-rail-show-assistant:v1'

function loadShowAssistant(): boolean {
  try {
    return localStorage.getItem(SHOW_ASSISTANT_KEY) === '1'
  } catch {
    return false
  }
}

function setsEqual(a: Set<string> | null, b: Set<string>): boolean {
  if (!a || a.size !== b.size) return false
  for (const v of b) if (!a.has(v)) return false
  return true
}

function formatMarkTime(ts?: number): string {
  if (!ts || !Number.isFinite(ts)) return ''
  const date = new Date(ts)
  if (Number.isNaN(date.getTime())) return ''
  return date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })
}

/**
 * 会话历史定位条（布局内固定宽列，与消息流并排，永不压住内容）：
 * - 刻度按“顺序”均匀排布（固定间距），与真实滚动高度脱钩——避免短回合挤团、长回合留空；
 * - 不再画“真实比例视口带”：它与均匀刻度是两套坐标系、同轨并置会误读成“带压住的刻度
 *   就是当前回合”。改为按滚动位置算出当前回合、直接点亮它的刻度；
 * - 默认只画提问刻度，回答刻度由列底开关开启（偏好存 localStorage）；
 * - 刻度过密时相邻刻度聚合为带数量的组刻度，点击展开可滚动回合列表；
 * - 历史查询：列上不设按钮（LI 裁定），唯一触发是 Ctrl+K 打开查询浮层；
 *   关键词命中刻度保持醒目、未命中变淡，回车循环跳下一个命中。
 *
 * 性能分工：元素存在性（foundIds）只在 marks 变化时重算；回合偏移只在 marks 变化与
 * 内容尺寸变化（流式输出/缩放，ResizeObserver + rAF 节流）时重测；滚动回调只拿缓存
 * 偏移算当前回合。所有 setState 都先做相等判断，值未变不触发渲染。
 */
export const ChatHistoryRail: React.FC<{
  containerRef: React.RefObject<HTMLDivElement | null>
  marks: ChatHistoryMark[]
}> = ({ containerRef, marks }) => {
  const [foundIds, setFoundIds] = useState<Set<string> | null>(null)
  const [overflow, setOverflow] = useState(false)
  const [currentId, setCurrentId] = useState<string | null>(null)
  const [hoverKey, setHoverKey] = useState<string | null>(null)
  const [expandedGroupKey, setExpandedGroupKey] = useState<string | null>(null)
  const [railHeight, setRailHeight] = useState(0)
  const [showAssistant, setShowAssistant] = useState<boolean>(loadShowAssistant)
  const [searchOpen, setSearchOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [matchCursorId, setMatchCursorId] = useState<string | null>(null)

  const trackRef = useRef<HTMLDivElement | null>(null)
  const railRootRef = useRef<HTMLDivElement | null>(null)
  const inputRef = useRef<HTMLInputElement | null>(null)
  const rafRef = useRef(0)
  const hoverTimerRef = useRef(0)

  // 悬停进/出：离开时延迟清除，给鼠标留出跨过间隙移进预览卡（组内列表可点）的时间
  const enterGroup = useCallback((key: string) => {
    window.clearTimeout(hoverTimerRef.current)
    setHoverKey(key)
    setExpandedGroupKey((current) => (current === key ? current : null))
  }, [])
  const leaveGroup = useCallback((key: string) => {
    window.clearTimeout(hoverTimerRef.current)
    hoverTimerRef.current = window.setTimeout(() => {
      setHoverKey((v) => (v === key ? null : v))
    }, 180)
  }, [])
  useEffect(() => () => window.clearTimeout(hoverTimerRef.current), [])

  // 点击展开的组保持打开，点击轨道外或按 Escape 收起。
  useEffect(() => {
    const onPointerDown = (event: PointerEvent): void => {
      if (event.target instanceof Node && !railRootRef.current?.contains(event.target)) {
        setExpandedGroupKey(null)
      }
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setExpandedGroupKey(null)
    }
    document.addEventListener('pointerdown', onPointerDown)
    window.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [])
  const offsetsRef = useRef<{ id: string; top: number }[]>([])
  const marksRef = useRef(marks)
  marksRef.current = marks
  const foundIdsRef = useRef<Set<string> | null>(null)

  // ---- 测量：存在性 + 回合偏移 + 是否溢出 ----
  const measureOffsets = useCallback(() => {
    const el = containerRef.current
    const ids = foundIdsRef.current
    if (!el || !ids) return
    const cRect = el.getBoundingClientRect()
    const list: { id: string; top: number }[] = []
    for (const m of marksRef.current) {
      if (!ids.has(m.id)) continue
      const node = el.querySelector<HTMLElement>(`[data-turn-id="${m.id}"]`)
      if (node) list.push({ id: m.id, top: node.getBoundingClientRect().top - cRect.top + el.scrollTop })
    }
    offsetsRef.current = list
  }, [containerRef])

  const updateCurrent = useCallback(() => {
    const el = containerRef.current
    if (!el) return
    // 贴底时直接点亮最后一个回合：长回答的顶部可能早于视口，按偏移算会落在上一条提问上
    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 8
    const id = atBottom
      ? (marksRef.current[marksRef.current.length - 1]?.id ?? null)
      : computeCurrentTurnId(offsetsRef.current, el.scrollTop)
    setCurrentId((prev) => (prev === id ? prev : id))
  }, [containerRef])

  const measureOverflow = useCallback(() => {
    const el = containerRef.current
    if (!el) return
    const next = el.scrollHeight > el.clientHeight + 8
    setOverflow((prev) => (prev === next ? prev : next))
  }, [containerRef])

  // 存在性只在 marks 变化时重算（回合元素与 marks 同源同帧渲染，effect 时已在 DOM 中）
  useEffect(() => {
    const el = containerRef.current
    if (!el) return
    const ids = new Set<string>()
    for (const m of marks) {
      if (el.querySelector(`[data-turn-id="${m.id}"]`)) ids.add(m.id)
    }
    if (!setsEqual(foundIdsRef.current, ids)) {
      foundIdsRef.current = ids
      setFoundIds(ids)
    }
    measureOffsets()
    measureOverflow()
    updateCurrent()
  }, [marks, containerRef, measureOffsets, measureOverflow, updateCurrent])

  // 内容尺寸变化（流式输出、窗口缩放）时重测偏移——rAF 节流，滚动回调不做 DOM 查询
  useEffect(() => {
    const el = containerRef.current
    if (!el) return
    const schedule = (): void => {
      cancelAnimationFrame(rafRef.current)
      rafRef.current = requestAnimationFrame(() => {
        measureOffsets()
        measureOverflow()
        updateCurrent()
      })
    }
    const ro = new ResizeObserver(schedule)
    ro.observe(el)
    const content = el.firstElementChild
    if (content) ro.observe(content)
    return () => {
      ro.disconnect()
      cancelAnimationFrame(rafRef.current)
    }
  }, [containerRef, measureOffsets, measureOverflow, updateCurrent])

  // 滚动时只用缓存偏移算当前回合
  useEffect(() => {
    const el = containerRef.current
    if (!el) return
    const onScroll = (): void => {
      cancelAnimationFrame(rafRef.current)
      rafRef.current = requestAnimationFrame(updateCurrent)
    }
    el.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      el.removeEventListener('scroll', onScroll)
      cancelAnimationFrame(rafRef.current)
    }
  }, [containerRef, updateCurrent])

  // ---- 可见刻度：存在性过滤 + 提问/回答开关 ----
  const visibleMarks = useMemo(() => {
    if (!foundIds) return []
    return marks.filter((m) => foundIds.has(m.id) && (showAssistant || m.kind === 'user'))
  }, [marks, foundIds, showAssistant])

  const layout = useMemo(() => layoutRailBars(visibleMarks, railHeight), [visibleMarks, railHeight])
  const userCount = useMemo(() => marks.filter((m) => m.kind === 'user').length, [marks])
  const currentGroupIndex = useMemo(() => {
    if (!currentId) return -1
    const currentIdx = marks.findIndex((m) => m.id === currentId)
    if (currentIdx < 0) return -1
    // 当前滚动位置可能落在回答上；回答刻度关闭时，回退到最近一条可见提问
    for (let i = currentIdx; i >= 0; i--) {
      const m = marks[i]
      if (!showAssistant && m.kind !== 'user') continue
      const gi = layout.groups.findIndex((g) => g.members.some((x) => x.id === m.id))
      if (gi >= 0) return gi
    }
    return -1
  }, [marks, currentId, showAssistant, layout.groups])
  const visible = userCount >= 2 && overflow && layout.groups.length > 0

  // 轨道高度测量（聚合间距以列自身高度为准）
  useEffect(() => {
    if (!visible) return
    const node = trackRef.current
    if (!node) return
    setRailHeight((prev) => (prev === node.clientHeight ? prev : node.clientHeight))
    const ro = new ResizeObserver(() => {
      const h = node.clientHeight
      setRailHeight((prev) => (prev === h ? prev : h))
    })
    ro.observe(node)
    return () => ro.disconnect()
  }, [visible])

  // ---- 跳转 ----
  const jumpTo = useCallback(
    (id: string) => {
      setExpandedGroupKey(null)
      setHoverKey(null)
      const el = containerRef.current
      if (!el) return
      const node = el.querySelector<HTMLElement>(`[data-turn-id="${id}"]`)
      if (!node) return
      const offset = node.getBoundingClientRect().top - el.getBoundingClientRect().top
      el.scrollTo({ top: Math.max(0, el.scrollTop + offset - 16), behavior: 'smooth' })
    },
    [containerRef]
  )

  // ---- 关键词查询 ----
  const searching = query.trim().length > 0
  const matchIds = useMemo(
    () => (searching ? findMatchIds(visibleMarks, query) : []),
    [visibleMarks, query, searching]
  )
  const matchSet = useMemo(() => new Set(matchIds), [matchIds])
  const matchOrdinal = matchCursorId ? matchIds.indexOf(matchCursorId) + 1 : 0

  const jumpNextMatch = useCallback(() => {
    const target = nextMatchId(
      visibleMarks.map((m) => m.id),
      matchSet,
      matchCursorId ?? currentId
    )
    if (target) {
      setMatchCursorId(target)
      jumpTo(target)
    }
  }, [visibleMarks, matchSet, matchCursorId, currentId, jumpTo])

  useEffect(() => {
    if (searchOpen) inputRef.current?.focus()
  }, [searchOpen])

  // Ctrl+K：历史查询的唯一触发（列上不设按钮、斜杠菜单不列此项）
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setSearchOpen(true)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const closeSearch = useCallback(() => {
    setQuery('')
    setMatchCursorId(null)
    setSearchOpen(false)
  }, [])

  const toggleAssistant = useCallback(() => {
    setShowAssistant((prev) => {
      try {
        localStorage.setItem(SHOW_ASSISTANT_KEY, prev ? '0' : '1')
      } catch {
        /* 隐私模式等场景写不进就只改本次会话 */
      }
      return !prev
    })
  }, [])

  if (!visible) return null
  const hoverGroup = layout.groups.find((g) => g.key === expandedGroupKey) ??
    layout.groups.find((g) => g.key === hoverKey) ?? null

  return (
    <div ref={railRootRef} className="relative flex h-full w-[22px] shrink-0 flex-col items-center py-3 group/rail">
      {/* 轨道区：坐标以列自身高度为准 */}
      <div ref={trackRef} className="relative w-full flex-1 rounded-full transition-colors group-hover/rail:bg-surface-hover/60">
        {layout.groups.map((group, groupIndex) => {
          const single = group.members.length === 1 ? group.members[0] : null
          const isUser = single?.kind === 'user'
          const hovered = hoverKey === group.key
          const expanded = expandedGroupKey === group.key
          const isCurrent = groupIndex === currentGroupIndex
          const barClass = hovered
            ? isCurrent
              ? 'h-[2px] w-[7px] bg-ink'
              : 'h-[2px] w-[7px] bg-brand-deep'
            : isCurrent
              ? 'h-[2px] w-[7px] bg-ink'
              : 'h-[2px] w-[7px] bg-ink/20'
          const groupMatches = searching && group.members.some((m) => matchSet.has(m.id))
          const dimmed = searching && !groupMatches
          return (
            <button
              key={group.key}
              type="button"
              onMouseEnter={() => enterGroup(group.key)}
              onMouseLeave={() => leaveGroup(group.key)}
              onClick={() => {
                if (single) jumpTo(single.id)
                else {
                  setHoverKey(null)
                  setExpandedGroupKey((key) => (key === group.key ? null : group.key))
                }
              }}
              aria-expanded={single ? undefined : expanded}
              aria-label={
                single
                  ? `跳转到${isUser ? '提问' : '回答'}：${single.text.slice(0, 40)}`
                  : `包含 ${group.members.length} 个回合，点击展开列表`
              }
              className={clsx(
                'absolute -translate-y-1/2 left-0 right-0 cursor-pointer transition-opacity',
                dimmed && 'opacity-25'
              )}
              style={{ top: `${group.top * 100}%`, height: `${layout.hitHeightPx}px` }}
            >
              {/* 悬停光晕：常态不可见，激活时在刻度周围晕开 */}
              <span
                className={clsx(
                  'absolute top-1/2 left-[6px] -translate-y-1/2 rounded-full bg-brand/20 blur-[3px] transition-opacity duration-150',
                  hovered ? 'opacity-100' : 'opacity-0'
                )}
                style={{ width: '9px', height: '10px' }}
              />
              {group.members.length > 1 ? (
                <span
                  className={clsx(
                    'absolute top-1/2 left-0 -translate-y-1/2 flex h-[14px] min-w-[18px] max-w-[22px] items-center justify-center rounded-full px-0.5 text-[8px] leading-none tabular-nums transition-colors',
                    isCurrent || expanded
                      ? 'bg-ink text-white'
                      : hovered
                        ? 'bg-brand-soft text-brand-deep'
                        : 'bg-surface-hover text-muted-ink group-hover/rail:bg-line'
                  )}
                >
                  {group.members.length > 99 ? '99+' : group.members.length}
                </span>
              ) : (
                /* 刻度等长靠左排列，当前回合用深色标出 */
                <span
                  className={clsx(
                    'absolute top-1/2 left-[7px] -translate-y-1/2 rounded-full transition-all duration-150',
                    barClass
                  )}
                />
              )}
            </button>
          )
        })}

        {/* 悬停预览卡：从左侧刻度列向消息区浮出（临时浮层） */}
        {hoverGroup && (
          <div
            className="absolute left-full ml-2 -translate-y-1/2 w-[280px] rounded-xl border border-line bg-surface/95 backdrop-blur px-3.5 py-3 shadow-xl z-30"
            style={{ top: `${hoverGroup.top * 100}%` }}
            onMouseEnter={() => enterGroup(hoverGroup.key)}
            onMouseLeave={() => leaveGroup(hoverGroup.key)}
          >
            {hoverGroup.members.length === 1 ? (
              <>
                <div className="flex items-center gap-2 text-[10px] text-subtle-ink">
                  {hoverGroup.members[0].kind === 'user' ? (
                    <>
                      <span className="px-1.5 py-px rounded-full bg-brand-soft text-brand-deep font-semibold">
                        提问 {hoverGroup.members[0].turnNo ?? ''}
                      </span>
                      <span>共 {userCount} 次提问</span>
                      <span className="ml-auto">点击跳转</span>
                    </>
                  ) : (
                    <span className="px-1.5 py-px rounded-full bg-surface-hover text-muted-ink font-medium">回答</span>
                  )}
                </div>
                <div className="mt-2 text-[12.5px] leading-relaxed text-ink line-clamp-3 break-words">
                  {previewText(hoverGroup.members[0].text) || '（空内容）'}
                </div>
              </>
            ) : (
              <>
                <div className="flex items-center justify-between gap-2 text-[10px] text-subtle-ink">
                  <span>这一段有 {hoverGroup.members.length} 个回合，点任意一行跳转</span>
                  {expandedGroupKey === hoverGroup.key && <span className="shrink-0">已展开</span>}
                </div>
                <div className="mt-2 flex max-h-[240px] flex-col gap-1 overflow-y-auto">
                  {hoverGroup.members.map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => jumpTo(m.id)}
                      className="flex items-center gap-2 rounded-lg px-2 py-1.5 text-left hover:bg-surface-hover cursor-pointer"
                    >
                      {m.kind === 'user' ? (
                        <span className="shrink-0 px-1.5 py-px rounded-full bg-brand-soft text-brand-deep text-[10px] font-semibold">
                          提问 {m.turnNo ?? ''}
                        </span>
                      ) : (
                        <span className="shrink-0 px-1.5 py-px rounded-full bg-surface-hover text-muted-ink text-[10px] font-medium">
                          回答
                        </span>
                      )}
                      <span className="min-w-0 flex-1 truncate text-[12px] text-ink">{previewLine(m.text)}</span>
                      <span className="shrink-0 text-[10px] tabular-nums text-subtle-ink">{formatMarkTime(m.createdAt)}</span>
                    </button>
                  ))}
                </div>
              </>
            )}
          </div>
        )}
      </div>

      {/* 回答刻度开关 */}
      <button
        type="button"
        onClick={toggleAssistant}
        title={showAssistant ? '隐藏回答刻度' : '显示回答刻度'}
        aria-pressed={showAssistant}
        className={clsx(
          'mt-1 flex h-[22px] w-[22px] shrink-0 items-center justify-center rounded-full text-[10px] cursor-pointer transition-colors',
          showAssistant ? 'bg-brand-soft text-brand-deep font-semibold' : 'text-subtle-ink hover:bg-surface-hover hover:text-ink'
        )}
      >
        答
      </button>

      {/* 查询浮层：从左侧刻度列向消息区浮出 */}
      {searchOpen && (
        <div className="absolute left-full top-2 ml-1 z-30 w-[248px] rounded-xl border border-line bg-surface/95 backdrop-blur px-3 py-2.5 shadow-xl">
          <div className="flex items-center gap-2">
            <Search className="h-3.5 w-3.5 shrink-0 text-subtle-ink" />
            <input
              ref={inputRef}
              value={query}
              onChange={(e) => {
                setQuery(e.target.value)
                setMatchCursorId(null)
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault()
                  jumpNextMatch()
                } else if (e.key === 'Escape') {
                  e.preventDefault()
                  closeSearch()
                }
              }}
              placeholder="输入关键词查历史"
              className="min-w-0 flex-1 bg-transparent text-[12.5px] text-ink placeholder:text-subtle-ink focus:outline-none"
            />
            <button
              type="button"
              onClick={closeSearch}
              aria-label="关闭查询"
              className="shrink-0 text-subtle-ink hover:text-ink cursor-pointer"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          <div className="mt-1.5 flex items-center justify-between text-[10.5px] text-subtle-ink">
            <span>{searching ? (matchIds.length > 0 ? `${matchOrdinal}/${matchIds.length} 处命中` : '无命中') : '在提问与回答中查找'}</span>
            <span>回车跳下一个 · Esc 关闭</span>
          </div>
        </div>
      )}
    </div>
  )
}
