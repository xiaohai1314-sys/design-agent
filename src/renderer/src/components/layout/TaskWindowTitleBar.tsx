import React from 'react'
import { ArrowLeftToLine, Maximize2, Minimize2, PictureInPicture2, X } from 'lucide-react'
import { BrandMark } from '../ui/BrandMark'

export interface TaskWindowTitleBarProps {
  taskTitle: string
  running: boolean
  isMaximized: boolean
  onFocusMain: () => void
}

/** 任务二级窗口（双屏）顶部栏：只保留当前任务信息、回到主窗口与窗口控制 */
export function TaskWindowTitleBar({
  taskTitle,
  running,
  isMaximized,
  onFocusMain
}: TaskWindowTitleBarProps): React.JSX.Element {
  return (
    <div className="h-10 shrink-0 bg-titlebar border-b border-line flex items-center px-2.5 select-none app-drag-region">
      <div className="flex items-center gap-2 min-w-0">
        <BrandMark className="w-6 h-6 shrink-0 rounded-chip shadow-2xs" />
        <span className="inline-flex items-center gap-1 text-[11px] text-brand-deep bg-brand-soft border border-brand-border rounded-chip px-2 py-0.5 shrink-0">
          <PictureInPicture2 className="w-3 h-3" />
          <span>独立窗口</span>
        </span>
        {running && <span className="w-1.5 h-1.5 rounded-full bg-brand animate-ping shrink-0" />}
        <span
          className="text-xs font-medium text-ink truncate max-w-[46vw]"
          title={taskTitle || '任务'}
        >
          {taskTitle || '任务'}
        </span>
      </div>

      <div
        onDoubleClick={() => window.designAgent.window.toggleMaximize()}
        title="按住拖动窗口位置（双击最大化/还原）"
        className="flex-1 h-full min-w-[64px] app-drag-region"
      />

      <div className="app-no-drag flex items-center gap-1 shrink-0 ml-2">
        <button
          type="button"
          onClick={onFocusMain}
          title="回到主窗口（双屏时主窗口保持打开）"
          className="inline-flex items-center gap-1 px-2 py-1 rounded-control text-xs text-secondary-ink hover:bg-surface/75 hover:text-ink cursor-pointer transition-colors"
        >
          <ArrowLeftToLine className="w-3.5 h-3.5" />
          <span>主窗口</span>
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
