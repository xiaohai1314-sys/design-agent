import { X } from 'lucide-react'
import clsx from 'clsx'
import { LayoutGrid, Library, FolderKanban, Wrench, BookOpenCheck } from 'lucide-react'

export type PageTabView = 'toolbox' | 'library' | 'projects' | 'canvas' | 'regulation-library'

const PAGE_META: Record<PageTabView, { label: string; icon: React.FC<{ className?: string }> }> = {
  toolbox: { label: '工具箱', icon: Wrench },
  library: { label: '资料库', icon: Library },
  projects: { label: '项目空间', icon: FolderKanban },
  canvas: { label: 'AI 画布', icon: LayoutGrid },
  'regulation-library': { label: '规范库', icon: BookOpenCheck }
}

/**
 * 轻页面 Tab 条（对齐知末 TabStrip 形态）：chat 为主页面不进 Tab；
 * 打开过的轻页面并存，切换不卸载（App 层 CSS hidden），可单独关闭。
 * 仅在开 Tab >0 时渲染。
 */
export function PageTabs({
  openPages,
  activeView,
  onSelect,
  onClose
}: {
  openPages: PageTabView[]
  activeView: string
  onSelect: (view: PageTabView) => void
  onClose: (view: PageTabView) => void
}): React.JSX.Element | null {
  if (openPages.length === 0) return null
  return (
    <div
      role="tablist"
      aria-label="页面标签"
      className="h-9 shrink-0 border-b border-line bg-titlebar/70 flex items-end px-2 gap-0.5 select-none"
    >
      {openPages.map((view) => {
        const meta = PAGE_META[view]
        const Icon = meta.icon
        const active = activeView === view
        return (
          <div
            key={view}
            role="tab"
            aria-selected={active}
            className={clsx(
              'group flex items-center gap-1.5 h-8 px-2.5 rounded-t-control text-[12.5px] border-t border-x cursor-pointer transition-colors max-w-48',
              active
                ? 'bg-surface border-line text-ink font-medium'
                : 'bg-transparent border-transparent text-secondary-ink hover:bg-surface/60 hover:text-ink'
            )}
          >
            <button
              type="button"
              onClick={() => onSelect(view)}
              className="flex items-center gap-1.5 min-w-0 cursor-pointer"
              title={meta.label}
            >
              <Icon className={clsx('w-3.5 h-3.5 shrink-0', active ? 'text-brand' : 'text-muted-ink')} />
              <span className="truncate">{meta.label}</span>
            </button>
            <button
              type="button"
              onClick={() => onClose(view)}
              aria-label={`关闭 ${meta.label}`}
              className="p-0.5 rounded text-subtle-ink opacity-0 group-hover:opacity-100 hover:text-ink cursor-pointer transition-opacity shrink-0"
            >
              <X className="w-3 h-3" />
            </button>
          </div>
        )
      })}
    </div>
  )
}
