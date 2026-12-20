import React from 'react'
import { Compass, Maximize2, Minimize2, Monitor, Moon, PictureInPicture2, Pipette, Plus, Search, Settings, Sun, X } from 'lucide-react'
import clsx from 'clsx'
import type { AppThemeMode } from '@shared/ipc'
import { themeModeLabel } from '../../lib/theme'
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
  themeMode: AppThemeMode
  onCycleTheme: () => void
  onOpenSettings: () => void
  isMaximized: boolean
  /** 在独立窗口中打开当前任务（双屏协作）；不传则不显示按钮 */
  onPopOutTask?: () => void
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
  themeMode,
  onCycleTheme,
  onOpenSettings,
  isMaximized,
  onPopOutTask
}: WindowTitleBarProps): React.JSX.Element {
  const ThemeIcon = themeMode === 'dark' ? Moon : themeMode === 'system' ? Monitor : Sun
  return (
    <div className="h-10 shrink-0 bg-titlebar border-b border-line flex items-center px-2.5 select-none app-drag-region">
      <div className="flex items-center gap-1.5 min-w-0 max-w-[calc(100%-280px)] overflow-x-auto">
        <BrandMark className="w-6 h-6 shrink-0 mr-0.5 shadow-2xs rounded-chip" />

        <button
          type="button"
          onClick={onToggleCalibration}
          className={clsx(
            'app-no-drag inline-flex items-center gap-1.5 px-2.5 py-1 rounded-control text-[13px] font-medium shrink-0 cursor-pointer transition-all',
            calibrationActive
              ? 'bg-brand text-white shadow-2xs'
              : 'text-secondary-ink hover:bg-surface/80 hover:text-ink'
          )}
        >
          <Compass className="w-3.5 h-3.5" />
          <span>图纸校准台</span>
        </button>

        <div className="h-4 w-[1px] bg-line-strong mx-0.5 shrink-0" />

        {tabs.map((tab, idx) => (
          <React.Fragment key={tab.id}>
          {idx > 0 && !tab.active && <span className="w-px h-3.5 bg-line/70 shrink-0" aria-hidden />}
          <div
            onClick={() => onSelectTask(tab.id)}
            className={clsx(
              'app-no-drag group flex items-center gap-1.5 h-7 min-w-[88px] max-w-[130px] px-2.5 rounded-control text-xs cursor-pointer transition-all shrink-0',
              tab.active
                ? 'da-tab-active text-ink font-medium'
                : 'text-muted-ink hover:bg-surface/70 hover:text-ink'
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
          </React.Fragment>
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
        {onPopOutTask && (
          <button
            type="button"
            onClick={onPopOutTask}
            title="在独立窗口打开当前任务（双屏协作）"
            aria-label="独立窗口打开当前任务"
            className="p-1.5 rounded-control text-muted-ink hover:text-ink hover:bg-surface/75 cursor-pointer transition-colors"
          >
            <PictureInPicture2 className="w-3.5 h-3.5" />
          </button>
        )}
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
          onClick={() => void window.designAgent.eyedropper.open()}
          title="屏幕取色（Alt+F2）：取到的颜色会复制到剪贴板"
          aria-label="屏幕取色"
          className="p-1.5 rounded-control text-muted-ink hover:text-ink hover:bg-surface/75 cursor-pointer transition-colors"
        >
          <Pipette className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          onClick={onCycleTheme}
          title={`切换外观主题（当前：${themeModeLabel(themeMode)}，点击轮切浅色 / 深色 / 跟随系统）`}
          aria-label="切换外观主题"
          className="p-1.5 rounded-control text-muted-ink hover:text-ink hover:bg-surface/75 cursor-pointer transition-colors"
        >
          <ThemeIcon className="w-3.5 h-3.5" />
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
