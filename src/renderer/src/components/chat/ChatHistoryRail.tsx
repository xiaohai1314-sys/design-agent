import React, { useCallback, useEffect, useRef, useState } from 'react'
import clsx from 'clsx'

export interface ChatHistoryMark {
  /** 对应回合元素的 data-turn-id */
  id: string
  /** 用户提问原文（悬停预览用） */
  text: string
}

interface RailBar {
  id: string
  text: string
  /** 在滚动内容中的归一化位置 0~1 */
  top: number
}

/**
 * 会话历史定位条（Codex 风格）：对话区右侧竖排短条，每根 = 一个用户提问。
 * 悬停显示问题预览，点击平滑跳转到该回合，浅色块表示当前视口范围。
 * 位置按「回合元素在滚动内容中的偏移 / 内容总高」计算，随内容增长与窗口缩放重测。
 */
export const ChatHistoryRail: React.FC<{
  containerRef: React.RefObject<HTMLDivElement | null>
  marks: ChatHistoryMark[]
}> = ({ containerRef, marks }) => {
  const [bars, setBars] = useState<RailBar[]>([])
  const [viewport, setViewport] = useState<{ top: number; height: number } | null>(null)
  const [hoverId, setHoverId] = useState<string | null>(null)
  const rafRef = useRef(0)

  const measure = useCallback(() => {
    const el = containerRef.current
    if (!el || el.scrollHeight <= 0) return
    const cRect = el.getBoundingClientRect()
    const next: RailBar[] = []
    for (const mark of marks) {
      const node = el.querySelector<HTMLElement>(`[data-turn-id="${mark.id}"]`)
      if (!node) continue
      const rect = node.getBoundingClientRect()
      const absTop = el.scrollTop + (rect.top - cRect.top)
      next.push({
        id: mark.id,
        text: mark.text,
        top: Math.min(1, Math.max(0, absTop / el.scrollHeight))
      })
    }
    setBars(next)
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

  // 滚动时用 rAF 节流更新视口指示与位置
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
  if (marks.length < 2 || !overflow || bars.length === 0) return null
  const hoverBar = bars.find((b) => b.id === hoverId) ?? null

  return (
    <div className="absolute right-[18px] top-3 bottom-3 w-3 z-10 pointer-events-none">
      <div className="relative h-full pointer-events-auto">
        {viewport && viewport.height < 0.98 && (
          <div
            className="absolute inset-x-0 rounded-full bg-ink/[0.07]"
            style={{ top: `${viewport.top * 100}%`, height: `${Math.max(viewport.height * 100, 3)}%` }}
          />
        )}
        {bars.map((bar) => (
          <button
            key={bar.id}
            type="button"
            onMouseEnter={() => setHoverId(bar.id)}
            onMouseLeave={() => setHoverId((v) => (v === bar.id ? null : v))}
            onClick={() => jumpTo(bar.id)}
            aria-label={`跳转到提问：${bar.text.slice(0, 40)}`}
            className={clsx(
              'absolute -translate-y-1/2 h-[3px] rounded-full transition-all cursor-pointer',
              hoverId === bar.id
                ? 'left-[-2px] right-[-2px] bg-brand'
                : 'left-0 right-0 bg-secondary-ink/35 hover:bg-brand'
            )}
            style={{ top: `${bar.top * 100}%` }}
          />
        ))}
        {hoverBar && (
          <div
            className="absolute right-full mr-3 -translate-y-1/2 w-[240px] rounded-lg border border-line bg-surface px-2.5 py-2 text-[11px] leading-relaxed text-ink shadow-lg pointer-events-none"
            style={{ top: `${hoverBar.top * 100}%` }}
          >
            <div className="line-clamp-3 break-words">
              {hoverBar.text.replace(/\s+/g, ' ').slice(0, 120) || '（空消息）'}
            </div>
            <div className="mt-1 text-[10px] text-subtle-ink">点击跳转</div>
          </div>
        )}
      </div>
    </div>
  )
}
