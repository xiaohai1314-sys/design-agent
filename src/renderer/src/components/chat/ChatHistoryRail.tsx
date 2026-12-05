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

/**
 * 会话历史定位条（布局内固定宽列，与消息流并排，永不压住内容）：
 * - 刻度按“顺序”均匀排布（固定间距），与真实滚动高度脱钩——避免短回合挤团、长回合留空；
 * - 不再画“真实比例视口带”：它与均匀刻度是两套坐标系、同轨并置会误读成“带压住的刻度
 *   就是当前回合”。改为按滚动位置算出当前回合、直接点亮它的刻度；
 * - 默认只画提问刻度，回答刻度由列底开关开启（偏好存 localStorage）；
 * - 刻度过密时相邻刻度聚合为组刻度，热区高度取相邻间距与 7px 的较小值，永不重叠；
 * - 列顶搜索：关键词命中刻度保持醒目、未命中变淡，回车循环跳下一个命中。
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
  const [railHeight, setRailHeight] = useState(0)
  const [showAssistant, setShowAssistant] = useState<boolean>(loadShowAssistant)
  const [searchOpen, setSearchOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [matchCursorId, setMatchCursorId] = useState<string | null>(null)

  const trackRef = useRef<HTMLDivElement | null>(null)
  const inputRef = useRef<HTMLInputElement | null>(null)
  const rafRef = useRef(0)
  const hoverTimerRef = useRef(0)

  // 悬停进/出：离开时延迟清除，给鼠标留出跨过间隙移进预览卡（组内列表可点）的时间
  const enterGroup = useCallback((key: string) => {
    window.clearTimeout(hoverTimerRef.current)
    setHoverKey(key)
  }, [])
  const leaveGroup = useCallback((key: string) => {
    window.clearTimeout(hoverTimerRef.current)
    hoverTimerRef.current = window.setTimeout(() => {
      setHoverKey((v) => (v === key ? null : v))
    }, 180)
  }, [])
  useEffect(() => () => window.clearTimeout(hoverTimerRef.current), [])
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
    const id = computeCurrentTurnId(offsetsRef.current, el.scrollTop)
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
  const hoverGroup = layout.groups.find((g) => g.key === hoverKey) ?? null

  return (
    <div className="relative flex h-full w-[22px] shrink-0 flex-col items-center py-3 group/rail">
      {/* 搜索入口 */}
      <button
        type="button"
        onClick={() => (searchOpen ? closeSearch() : setSearchOpen(true))}
        title="在历史中查询"
        aria-label="在历史中查询"
        className={clsx(
          'mb-1 flex h-[22px] w-[22px] shrink-0 items-center justify-center rounded-full cursor-pointer transition-colors',
          searchOpen ? 'bg-brand-soft text-brand-deep' : 'text-subtle-ink hover:bg-surface-hover hover:text-ink'
        )}
      >
        <Search className="h-3.5 w-3.5" />
      </button>

      {/* 轨道区：坐标以列自身高度为准 */}
      <div ref={trackRef} className="relative w-full flex-1 rounded-full transition-colors group-hover/rail:bg-surface-hover/60">
        {/* 轨道底线：让条阵读作一个整体组件 */}
        <div className="absolute left-1/2 top-0 bottom-0 w-[3px] -translate-x-1/2 rounded-full bg-line/80" />
        {layout.groups.map((group) => {
          const single = group.members.length === 1 ? group.members[0] : null
          const isUser = single?.kind === 'user'
          const hovered = hoverKey === group.key
          const containsCurrent = currentId != null && group.members.some((m) => m.id === currentId)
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
              }}
              aria-label={
                single
                  ? `跳转到${isUser ? '提问' : '回答'}：${single.text.slice(0, 40)}`
                  : `包含 ${group.members.length} 个回合，点击或悬停查看`
              }
              className={clsx(
                'absolute -translate-y-1/2 left-0 right-0 cursor-pointer transition-opacity',
                dimmed && 'opacity-25'
              )}
              style={{ top: `${group.top * 100}%`, height: `${layout.hitHeightPx}px` }}
            >
              {/* 悬停光晕：常态不可见，激活时在刻度周围晕开，制造“跳出来”的反差 */}
              <span
                className={clsx(
                  'absolute top-1/2 -translate-y-1/2 rounded-full bg-brand/25 blur-[3px] transition-opacity duration-150',
                  single && !isUser ? 'right-0' : 'left-0',
                  hovered ? 'opacity-100' : 'opacity-0'
                )}
                style={{ width: single && !isUser ? '42%' : '62%', height: '10px' }}
              />
              {single ? (
                <span
                  className={clsx(
                    'absolute top-1/2 -translate-y-1/2 rounded-full transition-all duration-150',
                    isUser
                      ? containsCurrent
                        ? 'left-0 h-[4px] w-[66%] bg-brand'
                        : hovered
                          ? 'left-0 h-[5px] w-[58%] bg-brand-deep'
                          : 'left-0 h-[2px] w-[46%] bg-ink/45 group-hover/rail:bg-ink/60'
                      : containsCurrent
                        ? 'right-0 h-[3px] w-[44%] bg-brand'
                        : hovered
                          ? 'right-0 h-[3px] w-[38%] bg-brand/75'
                          : 'right-0 h-[2px] w-[28%] bg-ink/18 group-hover/rail:bg-ink/28'
                  )}
                />
              ) : (
                <span
                  className={clsx(
                    'absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 rounded-full transition-all duration-150',
                    containsCurrent
                      ? 'h-[4px] w-[72%] bg-brand'
                      : hovered
                        ? 'h-[4px] w-[72%] bg-brand-deep'
                        : 'h-[3px] w-[64%] bg-ink/50 group-hover/rail:bg-ink/65'
                  )}
                />
              )}
            </button>
          )
        })}

        {/* 悬停预览卡：从列向左浮出（临时浮层） */}
        {hoverGroup && (
          <div
            className="absolute right-full mr-2 -translate-y-1/2 w-[280px] rounded-xl border border-line bg-surface/95 backdrop-blur px-3.5 py-3 shadow-xl z-30"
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
                <div className="text-[10px] text-subtle-ink">
                  这一段有 {hoverGroup.members.length} 个回合（刻度太密已聚合），点任意一行跳转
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
                      <span className="min-w-0 truncate text-[12px] text-ink">{previewLine(m.text)}</span>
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

      {/* 查询浮层：从列向左浮出 */}
      {searchOpen && (
        <div className="absolute right-full top-2 mr-1 z-30 w-[248px] rounded-xl border border-line bg-surface/95 backdrop-blur px-3 py-2.5 shadow-xl">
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
