import React, { useEffect, useMemo, useRef, useState } from 'react'
import { Search, X } from 'lucide-react'
import clsx from 'clsx'
import type { CanvasNode } from './canvasModel'
import { canvasSearchFieldLabel, searchCanvasNodes } from './canvasSearch'

/**
 * 画布板上搜索浮层（交互范式与历史查询浮层一致）：输入即过滤，↑↓ 选择，
 * 回车/点击定位（平移居中 + 选中 + 闪烁高亮由宿主处理），Esc 关闭。
 */
export const CanvasSearchOverlay: React.FC<{
  nodes: CanvasNode[]
  onClose: () => void
  onLocate: (node: CanvasNode) => void
}> = ({ nodes, onClose, onLocate }) => {
  const [query, setQuery] = useState('')
  const [activeIndex, setActiveIndex] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)

  const matches = useMemo(() => searchCanvasNodes(nodes, query), [nodes, query])

  useEffect(() => {
    inputRef.current?.focus()
  }, [])

  useEffect(() => {
    setActiveIndex((prev) => (prev < matches.length ? prev : 0))
  }, [matches.length])

  useEffect(() => {
    const el = listRef.current?.querySelector<HTMLElement>(`[data-idx="${activeIndex}"]`)
    el?.scrollIntoView({ block: 'nearest' })
  }, [activeIndex])

  const onKeyDown = (event: React.KeyboardEvent): void => {
    if (event.key === 'Escape') {
      event.preventDefault()
      onClose()
      return
    }
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      setActiveIndex((i) => (matches.length === 0 ? 0 : (i + 1) % matches.length))
      return
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault()
      setActiveIndex((i) =>
        matches.length === 0 ? 0 : (i - 1 + matches.length) % matches.length
      )
      return
    }
    if (event.key === 'Enter') {
      event.preventDefault()
      const target = matches[activeIndex]
      if (target) onLocate(target.node)
    }
  }

  return (
    <div className="absolute top-3 left-1/2 -translate-x-1/2 z-40 w-[min(480px,92%)]">
      <div className="rounded-card border border-line bg-surface shadow-modal overflow-hidden">
        <div className="flex items-center gap-2 px-3 py-2 border-b border-line">
          <Search className="w-4 h-4 text-subtle-ink shrink-0" />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={onKeyDown}
            placeholder="搜索节点标题 / 提示词 / 文件名…"
            className="flex-1 bg-transparent outline-none text-sm text-ink placeholder:text-subtle-ink"
          />
          {query.trim() && (
            <span className="text-xs text-subtle-ink shrink-0">{matches.length} 个节点命中</span>
          )}
          <button
            type="button"
            onClick={onClose}
            className="p-0.5 rounded-control text-subtle-ink hover:text-ink hover:bg-surface-hover cursor-pointer"
            title="关闭 (Esc)"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
        {query.trim() && (
          <div ref={listRef} className="max-h-64 overflow-y-auto py-1">
            {matches.length === 0 ? (
              <div className="px-3 py-3 text-xs text-subtle-ink">没有匹配的节点</div>
            ) : (
              matches.map((m, idx) => (
                <button
                  key={m.node.id}
                  type="button"
                  data-idx={idx}
                  onMouseEnter={() => setActiveIndex(idx)}
                  onClick={() => onLocate(m.node)}
                  className={clsx(
                    'w-full px-3 py-1.5 text-left cursor-pointer flex items-baseline gap-2',
                    idx === activeIndex ? 'bg-brand-soft/60' : ''
                  )}
                >
                  <span className="text-xs font-medium text-ink truncate shrink-0 max-w-[40%]">
                    {m.node.title || '未命名节点'}
                  </span>
                  <span className="text-[11px] text-brand-deep shrink-0">
                    {canvasSearchFieldLabel(m.field)}
                  </span>
                  <span className="text-xs text-muted-ink truncate">{m.snippet}</span>
                </button>
              ))
            )}
          </div>
        )}
      </div>
    </div>
  )
}
