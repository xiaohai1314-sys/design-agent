import React from 'react'
import {
  ArrowLeft,
  Box,
  Clapperboard,
  ChevronDown,
  Download,
  LayoutGrid,
  LoaderCircle,
  Maximize,
  Plus,
  Redo2,
  Send,
  Sparkles,
  StickyNote,
  Undo2
} from 'lucide-react'
import clsx from 'clsx'
import type { ImageRecipe } from '../../imageRecipes'
import { RecipeHistoryButton } from '../ImageRecipeHistory'
import { ToolbarButton } from './CanvasContextMenu'
import type { CanvasNodeType } from './canvasModel'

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
  onAddFromTask: () => void
  onAddNote: () => void
  onAddActionNode: (type: Extract<CanvasNodeType, 'generate' | 'agent' | 'videoGen'>) => void
  onReuseRecipe: (recipe: ImageRecipe) => Promise<string>
  onAutoLayout: () => void
  onFitView: () => void
  exporting: boolean
  exportMenuOpen: boolean
  onToggleExportMenu: () => void
  exportMenuRef: React.RefObject<HTMLDivElement | null>
  onExportHiResPng: (mode: 'all' | 'selection') => void
  selectionCount: number
  onSendSelected: () => void
  /** 导出下拉的扩展菜单项（整板包导出/导入等），由画布主体注入 */
  exportExtraItems?: React.ReactNode
  /** 工具栏右侧扩展区（视口截取等），由画布主体注入 */
  extraActions?: React.ReactNode
}

/**
 * 画布顶部工具栏（自 CanvasBoard 外移，行为与视觉不变）：
 * 返回 / 作用域切换 / 撤销重做 / 导入交付物 / 备注 / 三种可执行节点 /
 * 生图历史 / 自动排列 / 适应 / 高清导出下拉 / 送回对话。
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
    onAddFromTask,
    onAddNote,
    onAddActionNode,
    onReuseRecipe,
    onAutoLayout,
    onFitView,
    exporting,
    exportMenuOpen,
    onToggleExportMenu,
    exportMenuRef,
    onExportHiResPng,
    selectionCount,
    onSendSelected,
    exportExtraItems,
    extraActions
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

      <ToolbarButton icon={<Plus className="w-3.5 h-3.5" />} label="导入交付物" onClick={onAddFromTask} />
      <ToolbarButton icon={<StickyNote className="w-3.5 h-3.5" />} label="备注" onClick={() => onAddNote()} />
      <ToolbarButton icon={<Sparkles className="w-3.5 h-3.5" />} label="生图节点" onClick={() => onAddActionNode('generate')} />
      <ToolbarButton icon={<Box className="w-3.5 h-3.5" />} label="建模节点" onClick={() => onAddActionNode('agent')} />
      <ToolbarButton icon={<Clapperboard className="w-3.5 h-3.5" />} label="视频节点" onClick={() => onAddActionNode('videoGen')} />
      <RecipeHistoryButton label="生图历史" onReuse={onReuseRecipe} />
      {extraActions}
      <ToolbarButton icon={<LayoutGrid className="w-3.5 h-3.5" />} label="自动排列" onClick={onAutoLayout} />
      <ToolbarButton icon={<Maximize className="w-3.5 h-3.5" />} label="适应 (F)" onClick={onFitView} />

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
