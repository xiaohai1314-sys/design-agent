import { Compass, Maximize2, Minimize2, Plus, Search, Settings, X } from 'lucide-react'
import clsx from 'clsx'
import { BrandMark } from '../ui/BrandMark'

export interface WindowTitleBarTab {
  id: string
  title: string
  running: boolean
  active: boolean
}

export interface WindowTitleBarProps {
  calibrationActive: boolean
  onToggleCalibration: () => void
  tabs: WindowTitleBarTab[]
  onSelectTask: (id: string) => void
  onCloseTab: (id: string) => void
  onCreateTask: () => void
  onFocusSearch: () => void
  onOpenSettings: () => void
  isMaximized: boolean
}

/** 顶部无边框自定义窗口栏 + 多标签页条（保留 flex-1 空白拖拽热区，Windows 无边框才拖得动） */
export function WindowTitleBar({
  calibrationActive,
  onToggleCalibration,
  tabs,
  onSelectTask,
  onCloseTab,
  onCreateTask,
  onFocusSearch,
  onOpenSettings,
  isMaximized
}: WindowTitleBarProps): React.JSX.Element {
  return (
    <div className="h-10 shrink-0 bg-titlebar border-b border-line flex items-center px-2.5 select-none app-drag-region">
      <div className="flex items-center gap-1.5 min-w-0 max-w-[calc(100%-250px)] overflow-x-auto">
        <BrandMark className="w-6 h-6 shrink-0 mr-0.5 shadow-2xs rounded-chip" />

        <button
          type="button"
          onClick={onToggleCalibration}
          className={clsx(
            'app-no-drag inline-flex items-center gap-1.5 px-2.5 py-1 rounded-control text-xs font-medium shrink-0 cursor-pointer transition-all',
            calibrationActive
              ? 'bg-brand text-white shadow-2xs'
              : 'text-secondary-ink hover:bg-surface/80 hover:text-ink'
          )}
        >
          <Compass className="w-3.5 h-3.5" />
          <span>图纸校准台</span>
        </button>

        <div className="h-4 w-[1px] bg-line-strong mx-0.5 shrink-0" />

        {tabs.map((tab) => (
          <div
            key={tab.id}
            onClick={() => onSelectTask(tab.id)}
            className={clsx(
              'app-no-drag group flex items-center gap-1.5 pl-2.5 pr-1.5 py-1 rounded-control text-xs max-w-48 cursor-pointer transition-all shrink-0',
              tab.active
                ? 'bg-surface text-ink font-medium shadow-2xs border border-line/80'
                : 'text-muted-ink hover:bg-surface/65 hover:text-ink border border-transparent'
            )}
          >
            {tab.running && (
              <span className="w-1.5 h-1.5 rounded-full bg-brand animate-ping shrink-0" />
            )}
            <span className="truncate">{tab.title}</span>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation()
                onCloseTab(tab.id)
              }}
              title="关闭标签页"
              className="p-0.5 rounded text-subtle-ink hover:text-ink hover:bg-surface-hover cursor-pointer opacity-70 group-hover:opacity-100"
            >
              <X className="w-3 h-3" />
            </button>
          </div>
        ))}

        <button
          type="button"
          onClick={onCreateTask}
          title="新建任务标签页"
          className="app-no-drag p-1.5 rounded-control text-muted-ink hover:text-ink hover:bg-surface/75 cursor-pointer shrink-0 transition-colors"
        >
          <Plus className="w-3.5 h-3.5" />
        </button>
      </div>

      {/* 显式居中弹性拖拽区域（至少保留 64px 可拖动空白区，双击亦可最大化/还原） */}
      <div
        onDoubleClick={() => window.designAgent.window.toggleMaximize()}
        title="按住拖动窗口位置（双击最大化/还原）"
        className="flex-1 h-full min-w-[64px] app-drag-region"
      />

      <div className="app-no-drag flex items-center gap-1 shrink-0 ml-2">
        <button
          type="button"
          onClick={onFocusSearch}
          title="搜索任务"
          className="p-1.5 rounded-control text-muted-ink hover:text-ink hover:bg-surface/75 cursor-pointer transition-colors"
        >
          <Search className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          onClick={onOpenSettings}
          title="API 与桌面设置"
          className="p-1.5 rounded-control text-muted-ink hover:text-ink hover:bg-surface/75 cursor-pointer transition-colors"
        >
          <Settings className="w-3.5 h-3.5" />
        </button>
        <div className="h-4 w-[1px] bg-line-strong mx-0.5" />
        <button
          type="button"
          onClick={() => window.designAgent.window.minimize()}
          aria-label="最小化"
          className="p-1.5 rounded-control text-muted-ink hover:text-ink hover:bg-surface/75 cursor-pointer transition-colors"
        >
          <Minimize2 className="w-3 h-3" />
        </button>
        <button
          type="button"
          onClick={() => window.designAgent.window.toggleMaximize()}
          aria-label={isMaximized ? '还原' : '最大化'}
          className="p-1.5 rounded-control text-muted-ink hover:text-ink hover:bg-surface/75 cursor-pointer transition-colors"
        >
          <Maximize2 className="w-3 h-3" />
        </button>
        <button
          type="button"
          onClick={() => window.designAgent.window.close()}
          aria-label="关闭"
          className="p-1.5 rounded-control text-muted-ink hover:bg-rose-600 hover:text-white cursor-pointer transition-colors"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>
    </div>
  )
}
