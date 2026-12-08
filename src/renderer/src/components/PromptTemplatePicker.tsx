import React, { useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { LayoutTemplate, Search, X } from 'lucide-react'
import {
  filterTemplates,
  loadPromptTemplates,
  matchImageChannel,
  templateCategories,
  templateSummary,
  type PromptTemplate
} from '../promptTemplates'
import { imageChannelsOf } from '@shared/imageChannels'
import { useWorkspaceStore } from '../store/useWorkspaceStore'

/**
 * 模版建议模型 → 生图渠道切换（两个宿主共用）：
 * 已配置渠道里有同名模型时只设「当次生成」的渠道覆盖（pendingImageChannelId），
 * 不改全局主渠道；没有时只回报提示文案，不改配置。返回给宿主展示的提示语。
 */
export function useTemplateChannelBinding(): (t: PromptTemplate) => Promise<string> {
  const modelSettings = useWorkspaceStore((s) => s.modelSettings)
  const setPendingImageChannelId = useWorkspaceStore((s) => s.setPendingImageChannelId)
  return async (t: PromptTemplate): Promise<string> => {
    if (!t.model?.trim()) return `已填入模版「${t.name}」的提示词`
    if (!modelSettings) return `模版建议模型「${t.model}」，当前无模型配置，未切换渠道`
    const imageGen = modelSettings.imageGen
    if (!imageGen?.enabled) {
      return `模版建议模型「${t.model}」，生图未启用，未切换渠道`
    }
    const channels = imageChannelsOf(imageGen).filter((c) => c.enabled)
    const matched = matchImageChannel(channels, t.model)
    if (!matched) {
      return `模版建议模型「${t.model}」，已启用生图渠道中无同名模型，未切换渠道`
    }
    if (channels[0]?.id === matched.id) {
      // 显式清空之前可能选中的备用渠道单次覆盖，避免残留
      setPendingImageChannelId(null)
      return `已填入提示词，当前主渠道「${matched.name}」即绑定模型 ${matched.model}`
    }
    // 只覆盖当次生成，不改全局主渠道（模板不应静默改写用户设置）
    setPendingImageChannelId(matched.id)
    return `已填入提示词，本轮将优先使用「${matched.name}」（${matched.model}），不改全局主渠道`
  }
}

/**
 * 锚定弹层定位：优先向下展开，空间不足向上；水平方向夹在视口内。
 * 画布节点在变换容器里，弹层一律 portal 到 body 并用 fixed 定位，避免被缩放/裁剪。
 */
export function anchoredPopoverStyle(
  anchor: DOMRect,
  width: number,
  estHeight: number
): React.CSSProperties {
  const margin = 8
  const w = Math.min(width, window.innerWidth - margin * 2)
  const left = Math.max(margin, Math.min(anchor.left, window.innerWidth - w - margin))
  // 始终夹在视口内；高度不足时宁可向下占满并内部滚动，也不让面板底部溢出主窗
  const maxH = Math.max(120, window.innerHeight - margin * 2)
  const h = Math.min(estHeight, maxH)
  const openDown = anchor.bottom + 6 + h <= window.innerHeight - margin
  if (openDown) {
    return {
      position: 'fixed',
      left,
      top: anchor.bottom + 6,
      width: w,
      maxHeight: Math.min(maxH, window.innerHeight - margin - (anchor.bottom + 6)),
      zIndex: 90
    }
  }
  const above = Math.max(0, anchor.top - 6 - margin)
  if (above >= Math.min(220, h * 0.45)) {
    const panelH = Math.min(h, above)
    const top = Math.max(margin, anchor.top - 6 - panelH)
    return {
      position: 'fixed',
      left,
      top,
      width: w,
      maxHeight: Math.min(panelH, window.innerHeight - margin - top),
      zIndex: 90
    }
  }
  return {
    position: 'fixed',
    left,
    top: margin,
    width: w,
    maxHeight: maxH,
    zIndex: 90
  }
}

/** 弹层外壳：透明遮罩点击关闭 + 面板本体（阻止指针事件冒泡到画布/输入区） */
export function AnchoredPopover(props: {
  anchor: DOMRect
  width: number
  estHeight: number
  onClose: () => void
  children: React.ReactNode
}): React.JSX.Element {
  return createPortal(
    <div
      className="fixed inset-0 z-[89]"
      onPointerDown={props.onClose}
      onWheel={(e) => e.stopPropagation()}
    >
      <div
        className="rounded-card border border-line bg-surface shadow-xl overflow-hidden flex flex-col min-h-0"
        style={anchoredPopoverStyle(props.anchor, props.width, props.estHeight)}
        onPointerDown={(e) => e.stopPropagation()}
      >
        {props.children}
      </div>
    </div>,
    document.body
  )
}

const LIST_LIMIT = 200

/**
 * 「提示词模版」按钮 + 可预览模板库：分类筛选 + 搜索 + 摘要列表。
 * 点条目只在弹层内预览全文，不会直接改输入框；确认后点「填入」才回调宿主。
 */
export const TemplatePickerButton: React.FC<{
  onPick: (t: PromptTemplate) => void
  label?: string
}> = ({ onPick, label = '提示词模版' }) => {
  const btnRef = useRef<HTMLButtonElement>(null)
  const [anchor, setAnchor] = useState<DOMRect | null>(null)
  const [category, setCategory] = useState<string>('')
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState<PromptTemplate | null>(null)
  // 模版库 1.4MB JSON 懒加载：首次打开弹层时才拉取（loadPromptTemplates 内部缓存）
  const [templates, setTemplates] = useState<PromptTemplate[] | null>(null)

  const categories = useMemo(() => templateCategories(templates ?? []), [templates])
  const results = useMemo(
    () => filterTemplates(templates ?? [], { category: category || undefined, query }),
    [templates, category, query]
  )
  const shown = results.slice(0, LIST_LIMIT)

  return (
    <>
      <button
        ref={btnRef}
        type="button"
        onClick={() => {
          if (btnRef.current) setAnchor(btnRef.current.getBoundingClientRect())
          setSelected(null)
          if (!templates) void loadPromptTemplates().then(setTemplates)
        }}
        className="inline-flex items-center gap-1 px-2 py-1 rounded-chip border border-line bg-surface text-xs text-muted-ink hover:text-ink hover:border-brand-border transition-colors cursor-pointer"
      >
        <LayoutTemplate className="w-3.5 h-3.5" />
        {label}
      </button>
      {anchor && (
        <AnchoredPopover anchor={anchor} width={720} estHeight={540} onClose={() => setAnchor(null)}>
          <div className="flex items-center gap-2 px-3 py-2 border-b border-line">
            <span className="text-xs font-medium text-ink shrink-0">提示词模版</span>
            <span className="text-[11px] text-subtle-ink shrink-0">
              {templates ? `共 ${templates.length} 条 · 先看摘要，确认后填入` : '加载中…'}
            </span>
            <div className="flex-1" />
            <button
              type="button"
              onClick={() => setAnchor(null)}
              className="p-1 rounded-chip text-muted-ink hover:text-ink cursor-pointer"
              title="关闭"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
          <div className="px-3 py-2 border-b border-line flex flex-col gap-2">
            <div className="flex items-center gap-1.5 px-2 py-1 rounded-chip border border-line bg-surface">
              <Search className="w-3.5 h-3.5 text-subtle-ink shrink-0" />
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="搜索模版名 / 分类 / 提示词…"
                className="flex-1 bg-transparent outline-none text-xs text-ink placeholder:text-subtle-ink"
              />
            </div>
            <div className="flex flex-wrap gap-1">
              <button
                type="button"
                onClick={() => setCategory('')}
                className={`px-2 py-0.5 rounded-chip text-[11px] border transition-colors cursor-pointer ${
                  category === ''
                    ? 'bg-brand text-white border-brand'
                    : 'border-line text-muted-ink hover:text-ink'
                }`}
              >
                全部
              </button>
              {categories.map((c) => (
                <button
                  key={c.name}
                  type="button"
                  onClick={() => setCategory(category === c.name ? '' : c.name)}
                  className={`px-2 py-0.5 rounded-chip text-[11px] border transition-colors cursor-pointer ${
                    category === c.name
                      ? 'bg-brand text-white border-brand'
                      : 'border-line text-muted-ink hover:text-ink'
                  }`}
                >
                  {c.name} {c.count}
                </button>
              ))}
            </div>
          </div>
          <div className="flex min-h-0 flex-1">
            <div className="w-[58%] shrink-0 overflow-y-auto border-r border-line" style={{ maxHeight: 360 }}>
              {templates === null && (
                <div className="px-3 py-6 text-center text-xs text-subtle-ink">模版加载中…</div>
              )}
              {templates !== null && shown.length === 0 && (
                <div className="px-3 py-6 text-center text-xs text-subtle-ink">没有匹配的模版</div>
              )}
              {shown.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setSelected(t)}
                  className={`w-full text-left px-3 py-2 transition-colors cursor-pointer border-b border-line/50 ${
                    selected?.id === t.id ? 'bg-brand-soft' : 'hover:bg-surface-hover'
                  }`}
                >
                  <span className="flex items-baseline gap-2">
                    <span className="text-xs text-ink truncate">{t.name || '（未命名）'}</span>
                    {t.model && (
                      <span className="text-[11px] text-subtle-ink shrink-0">建议: {t.model}</span>
                    )}
                  </span>
                  <span className="block text-[11px] text-subtle-ink truncate">
                    {templateSummary(t)}
                  </span>
                </button>
              ))}
              {results.length > LIST_LIMIT && (
                <div className="px-3 py-2 text-center text-[11px] text-subtle-ink">
                  共 {results.length} 条，仅显示前 {LIST_LIMIT} 条，输入关键词可缩小范围
                </div>
              )}
            </div>
            <div className="flex-1 min-w-0 px-3 py-2 flex flex-col" style={{ maxHeight: 360 }}>
              {!selected ? (
                <div className="text-xs text-subtle-ink leading-relaxed">
                  从左侧选一条模版查看完整提示词；确认合适后再点「填入」。
                </div>
              ) : (
                <>
                  <div className="text-xs font-medium text-ink">{selected.name || '（未命名）'}</div>
                  <div className="text-[11px] text-subtle-ink mb-2">
                    {selected.category}
                    {selected.model ? ` · 建议模型: ${selected.model}（不锁定渠道）` : ''}
                  </div>
                  <div className="text-[11px] text-muted-ink mb-1">完整提示词</div>
                  <pre className="flex-1 min-h-0 overflow-y-auto whitespace-pre-wrap break-words rounded-lg border border-line bg-surface-muted p-2 text-xs text-secondary-ink">
                    {selected.prompt}
                  </pre>
                  <div className="pt-2 flex items-center justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => setSelected(null)}
                      className="px-2.5 py-1 rounded-chip border border-line text-xs text-muted-ink hover:text-ink cursor-pointer"
                    >
                      取消
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        onPick(selected)
                        setAnchor(null)
                      }}
                      className="px-2.5 py-1 rounded-chip bg-brand text-white text-xs font-medium hover:bg-brand-hover cursor-pointer"
                    >
                      填入
                    </button>
                  </div>
                </>
              )}
            </div>
          </div>
        </AnchoredPopover>
      )}
    </>
  )
}
