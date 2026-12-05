import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import clsx from 'clsx'

export interface ChatHistoryMark {
  /** 对应回合元素的 data-turn-id */
  id: string
  kind: 'user' | 'assistant'
  /** 用户提问原文 / 助手回复正文（悬停预览用） */
  text: string
  /** 用户提问序号（1 起），助手沿用所属提问序号 */
  turnNo?: number
}

interface RailBar extends ChatHistoryMark {
  /** 轨道上的归一化位置 0~1（按顺序均匀排布，与真实滚动位置脱钩） */
  top: number
}

/** 刻度上下留白比例，避免首尾贴边导致悬浮卡被裁切 */
const EDGE_PAD = 0.03

/**
 * 会话历史定位条：
 * - 刻度按“顺序”均匀排布（固定间距），不再按内容在文档中的真实高度比例计算——
 *   避免密集的短回合挤成一团、长回合又孤零零留出大片空白，常态下读起来是一条安静、
 *   克制的节奏条；
 * - 半透明视口高亮带仍按真实滚动位置/高度计算，专门承担“当前看到文档哪里”；
 * - 悬停时刻度变亮变粗并出现浅色光晕，因为邻居们足够紧凑、足够一致，这一下变化
 *   在对比下才会明显；点击平滑跳转到对应回合。
 */
export const ChatHistoryRail: React.FC<{
  containerRef: React.RefObject<HTMLDivElement | null>
  marks: ChatHistoryMark[]
}> = ({ containerRef, marks }) => {
  const [foundIds, setFoundIds] = useState<Set<string> | null>(null)
  const [viewport, setViewport] = useState<{ top: number; height: number } | null>(null)
  const [hoverId, setHoverId] = useState<string | null>(null)
  const rafRef = useRef(0)

  // 只测量“视口位置”与“回合元素是否存在”，不再依赖 DOM 几何位置来决定刻度顺序位置
  const measure = useCallback(() => {
    const el = containerRef.current
    if (!el || el.scrollHeight <= 0) return
    const ids = new Set<string>()
    for (const mark of marks) {
      if (el.querySelector(`[data-turn-id="${mark.id}"]`)) ids.add(mark.id)
    }
    setFoundIds(ids)
    setViewport({
      top: el.scrollTop / el.scrollHeight,
      height: Math.min(1, el.clientHeight / el.scrollHeight)
    })
  }, [containerRef, marks])

  // 首次 / 回合变化 / 容器与内容尺寸变化（流式输出、窗口缩放）时重测
  useEffect(() => {
    measure()
    const el = containerRef.current
    if (!el) return
    const ro = new ResizeObserver(() => measure())
    ro.observe(el)
    const content = el.firstElementChild
    if (content) ro.observe(content)
    return () => ro.disconnect()
  }, [measure, containerRef])

  // 滚动时用 rAF 节流更新视口带位置
  useEffect(() => {
    const el = containerRef.current
    if (!el) return
    const onScroll = (): void => {
      cancelAnimationFrame(rafRef.current)
      rafRef.current = requestAnimationFrame(() => measure())
    }
    el.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      el.removeEventListener('scroll', onScroll)
      cancelAnimationFrame(rafRef.current)
    }
  }, [containerRef, measure])

  // 刻度位置：按在 marks 中的顺序均匀排布，与真实滚动高度完全脱钩
  const bars = useMemo<RailBar[]>(() => {
    if (!foundIds) return []
    const present = marks.filter((m) => foundIds.has(m.id))
    const n = present.length
    if (n === 0) return []
    if (n === 1) return [{ ...present[0], top: 0.5 }]
    const span = 1 - EDGE_PAD * 2
    return present.map((m, idx) => ({ ...m, top: EDGE_PAD + (idx * span) / (n - 1) }))
  }, [marks, foundIds])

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

  const el = containerRef.current
  const overflow = el ? el.scrollHeight > el.clientHeight + 8 : false
  const userCount = marks.filter((m) => m.kind === 'user').length
  if (userCount < 2 || !overflow || bars.length === 0) return null
  const hoverBar = bars.find((b) => b.id === hoverId) ?? null

  return (
    <div className="absolute right-2 top-3 bottom-3 w-4 z-10 pointer-events-none group/rail">
      <div className="relative h-full pointer-events-auto rounded-full transition-colors group-hover/rail:bg-surface-hover/60">
        {/* 轨道底线：让条阵读作一个整体组件 */}
        <div className="absolute left-1/2 top-0 bottom-0 w-[3px] -translate-x-1/2 rounded-full bg-line/80" />
        {viewport && viewport.height < 0.98 && (
          <div
            className="absolute inset-x-0 rounded-full bg-brand/[0.08] ring-1 ring-inset ring-brand/15"
            style={{ top: `${viewport.top * 100}%`, height: `${Math.max(viewport.height * 100, 3)}%` }}
          />
        )}
        {bars.map((bar) => {
          const isUser = bar.kind === 'user'
          const active = hoverId === bar.id
          return (
            <button
              key={bar.id}
              type="button"
              onMouseEnter={() => setHoverId(bar.id)}
              onMouseLeave={() => setHoverId((v) => (v === bar.id ? null : v))}
              onClick={() => jumpTo(bar.id)}
              aria-label={`跳转到${isUser ? '提问' : '回答'}：${bar.text.slice(0, 40)}`}
              className="absolute -translate-y-1/2 left-0 right-0 h-[7px] cursor-pointer"
              style={{ top: `${bar.top * 100}%` }}
            >
              {/* 悬停光晕：常态不可见，激活时在刻度周围晕开，制造“跳出来”的反差 */}
              <span
                className={clsx(
                  'absolute top-1/2 -translate-y-1/2 rounded-full bg-brand/25 blur-[3px] transition-opacity duration-150',
                  isUser ? 'left-0' : 'right-0',
                  active ? 'opacity-100' : 'opacity-0'
                )}
                style={{ width: isUser ? '62%' : '42%', height: '10px' }}
              />
              <span
                className={clsx(
                  'absolute top-1/2 -translate-y-1/2 rounded-full transition-all duration-150',
                  isUser
                    ? active
                      ? 'left-0 h-[5px] w-[58%] bg-brand'
                      : 'left-0 h-[2px] w-[46%] bg-ink/45 group-hover/rail:bg-ink/60'
                    : active
                      ? 'right-0 h-[3px] w-[38%] bg-brand/75'
                      : 'right-0 h-[2px] w-[28%] bg-ink/18 group-hover/rail:bg-ink/28'
                )}
              />
            </button>
          )
        })}
        {hoverBar && (
          <div
            className="absolute right-full mr-4 -translate-y-1/2 w-[280px] rounded-xl border border-line bg-surface/95 backdrop-blur px-3.5 py-3 shadow-xl pointer-events-none"
            style={{ top: `${hoverBar.top * 100}%` }}
          >
            <div className="flex items-center gap-2 text-[10px] text-subtle-ink">
              {hoverBar.kind === 'user' ? (
                <>
                  <span className="px-1.5 py-px rounded-full bg-brand-soft text-brand-deep font-semibold">
                    提问 {hoverBar.turnNo ?? ''}
                  </span>
                  <span>共 {userCount} 次提问</span>
                  <span className="ml-auto">点击跳转</span>
                </>
              ) : (
                <span className="px-1.5 py-px rounded-full bg-surface-hover text-muted-ink font-medium">回答</span>
              )}
            </div>
            <div className="mt-2 text-[12.5px] leading-relaxed text-ink line-clamp-3 break-words">
              {hoverBar.text.replace(/\s+/g, ' ').slice(0, 150) || '（空内容）'}
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
