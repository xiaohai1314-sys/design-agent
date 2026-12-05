import React from 'react'
import {
  ArrowLeft,
  ChevronDown,
  Download,
  LoaderCircle,
  Redo2,
  Send,
  Undo2
} from 'lucide-react'
import clsx from 'clsx'
import { ToolbarButton } from './CanvasContextMenu'

export type CanvasScope = 'task' | 'global'

export interface CanvasToolbarProps {
  activeTaskId: string | null
  activeTaskTitle?: string
  scope: CanvasScope
  onSwitchScope: (scope: CanvasScope) => void
  onBack: () => void
  canUndo: boolean
  canRedo: boolean
  onUndo: () => void
  onRedo: () => void
  exporting: boolean
  exportMenuOpen: boolean
  onToggleExportMenu: () => void
  exportMenuRef: React.RefObject<HTMLDivElement | null>
  onExportHiResPng: (mode: 'all' | 'selection') => void
  selectionCount: number
  onSendSelected: () => void
  /** 导出下拉的扩展菜单项（整板包导出/导入等），由画布主体注入 */
  exportExtraItems?: React.ReactNode
}

/**
 * 画布顶栏（方案 B 瘦身后）：只保留左侧（返回 / 标题 / 作用域切换 / 撤销重做）
 * 与最右侧输出组（高清导出下拉 / 送回对话）。
 * 创建与视图类按钮已下沉至底部悬浮工具坞与右下角视图组（见 CanvasDock）。
 */
export const CanvasToolbar: React.FC<CanvasToolbarProps> = (props) => {
  const {
    activeTaskId,
    activeTaskTitle,
    scope,
    onSwitchScope,
    onBack,
    canUndo,
    canRedo,
    onUndo,
    onRedo,
    exporting,
    exportMenuOpen,
    onToggleExportMenu,
    exportMenuRef,
    onExportHiResPng,
    selectionCount,
    onSendSelected,
    exportExtraItems
  } = props
  return (
    <header className="h-11 shrink-0 px-3 border-b border-line bg-surface/92 backdrop-blur-xs flex items-center gap-1.5">
      <button
        type="button"
        onClick={onBack}
        className="inline-flex items-center gap-1 px-2 py-1 rounded-control text-muted-ink hover:text-ink hover:bg-surface-hover text-xs cursor-pointer"
      >
        <ArrowLeft className="w-3.5 h-3.5" />
        返回
      </button>
      <div className="text-sm font-semibold text-ink">AI 画布</div>
      <div className="flex items-center rounded-control border border-line overflow-hidden ml-1">
        <button
          type="button"
          disabled={!activeTaskId}
          onClick={() => onSwitchScope('task')}
          className={clsx(
            'px-2.5 py-1 text-xs cursor-pointer disabled:opacity-40 transition-colors',
            scope === 'task' ? 'bg-brand text-white' : 'text-muted-ink hover:bg-surface-hover'
          )}
          title={activeTaskTitle ? `任务画布：${activeTaskTitle}` : '没有活动任务'}
        >
          任务画布
        </button>
        <button
          type="button"
          onClick={() => onSwitchScope('global')}
          className={clsx(
            'px-2.5 py-1 text-xs cursor-pointer transition-colors',
            scope === 'global' ? 'bg-brand text-white' : 'text-muted-ink hover:bg-surface-hover'
          )}
        >
          全局画布
        </button>
      </div>

      <span className="w-px h-4 bg-line mx-1" />
      <button
        type="button"
        disabled={!canUndo}
        onClick={onUndo}
        title="撤销 (Ctrl+Z)"
        className="p-1.5 rounded-control text-muted-ink hover:text-ink hover:bg-surface-hover cursor-pointer disabled:opacity-35"
      >
        <Undo2 className="w-3.5 h-3.5" />
      </button>
      <button
        type="button"
        disabled={!canRedo}
        onClick={onRedo}
        title="重做 (Ctrl+Y)"
        className="p-1.5 rounded-control text-muted-ink hover:text-ink hover:bg-surface-hover cursor-pointer disabled:opacity-35"
      >
        <Redo2 className="w-3.5 h-3.5" />
      </button>

      <div className="flex-1" />

      {/* 高清导出下拉 */}
      <div ref={exportMenuRef} className="relative">
        <button
          type="button"
          disabled={exporting}
          onClick={onToggleExportMenu}
          className="inline-flex items-center gap-1 px-2 py-1 rounded-control text-muted-ink hover:text-ink hover:bg-surface-hover text-xs cursor-pointer disabled:opacity-50"
          title="导出 2× 高清无裁切拼板 PNG"
        >
          {exporting ? (
            <LoaderCircle className="w-3.5 h-3.5 animate-spin" />
          ) : (
            <Download className="w-3.5 h-3.5" />
          )}
          <span className="hidden sm:inline">高清导出</span>
          <ChevronDown className="w-3 h-3 opacity-70" />
        </button>
        {exportMenuOpen && (
          <div className="absolute right-0 top-full mt-1 z-50 w-48 rounded-card border border-line bg-surface shadow-modal py-1 text-xs">
            <button
              type="button"
              onClick={() => onExportHiResPng('all')}
              className="w-full px-3 py-1.5 text-left text-secondary-ink hover:bg-surface-hover hover:text-ink cursor-pointer"
            >
              导出全画幅 PNG（2× 高清）
            </button>
            <button
              type="button"
              disabled={selectionCount === 0}
              onClick={() => onExportHiResPng('selection')}
              className="w-full px-3 py-1.5 text-left text-secondary-ink hover:bg-surface-hover hover:text-ink cursor-pointer disabled:opacity-40"
            >
              仅导出已选节点（{selectionCount} 项）
            </button>
            {exportExtraItems}
          </div>
        )}
      </div>

      <ToolbarButton icon={<Send className="w-3.5 h-3.5" />} label="送回对话" onClick={onSendSelected} />
    </header>
  )
}
