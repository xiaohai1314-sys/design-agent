import React from 'react'
import {
  ChevronsRight,
  Compass,
  FolderKanban,
  FolderPlus,
  KeyRound,
  LayoutGrid,
  Library,
  ListTodo,
  MessageSquarePlus,
  MoreHorizontal,
  Wrench
} from 'lucide-react'
import clsx from 'clsx'
import type { ProjectSummary, TaskSummary } from '@shared/ipc'

interface SidebarRailProps {
  collapsed: boolean
  activeView: string
  onNewTask: () => void
  onOpenCalibration: () => void
  onOpenLibrary: () => void
  onOpenProjects: () => void
  railFlyout: 'projects' | 'tasks' | 'more' | null
  setRailFlyout: React.Dispatch<
    React.SetStateAction<'projects' | 'tasks' | 'more' | null>
  >
  railFlyoutRef: React.RefObject<HTMLDivElement | null>
  projects: ProjectSummary[]
  activeProjectId: string | null
  onSelectProject: (id: string | null) => void
  onCreateProject: () => void
  filteredTasks: TaskSummary[]
  activeTaskId: string | null
  onSelectTask: (id: string) => void
  isTaskRunning: (id: string) => boolean
  moreActive: boolean
  onOpenToolbox: () => void
  onOpenCanvas: () => void
  hasApiKey: boolean
  activeProfileLabel?: string
  onOpenSettings: () => void
  toggleSidebarCollapsed: () => void
}

export function SidebarRail({
  collapsed,
  activeView,
  onNewTask,
  onOpenCalibration,
  onOpenLibrary,
  onOpenProjects,
  railFlyout,
  setRailFlyout,
  railFlyoutRef,
  projects,
  activeProjectId,
  onSelectProject,
  onCreateProject,
  filteredTasks,
  activeTaskId,
  onSelectTask,
  isTaskRunning,
  moreActive,
  onOpenToolbox,
  onOpenCanvas,
  hasApiKey,
  activeProfileLabel,
  onOpenSettings,
  toggleSidebarCollapsed
}: SidebarRailProps): React.JSX.Element {
  return (
      <div
        className="workspace-sidebar__rail absolute inset-y-0 left-0 flex flex-col items-center py-2.5 gap-1"
        aria-hidden={!collapsed}
        inert={!collapsed}
      >
        <button
          type="button"
          onClick={onNewTask}
          title="新建任务"
          className="w-8 h-8 rounded-control flex items-center justify-center bg-surface border border-line text-brand hover:border-brand-border cursor-pointer transition-colors"
        >
          <MessageSquarePlus className="w-4 h-4" />
        </button>
        <button
          type="button"
          onClick={onOpenCalibration}
          title="图纸校准台"
          className={clsx(
            'w-8 h-8 rounded-control flex items-center justify-center cursor-pointer transition-colors',
            activeView === 'calibration' ? 'bg-brand text-white' : 'bg-brand-soft text-brand hover:bg-brand-soft-hover'
          )}
        >
          <Compass className="w-4 h-4" />
        </button>
        <button
          type="button"
          onClick={onOpenLibrary}
          title="资料库"
          className={clsx(
            'w-8 h-8 rounded-control flex items-center justify-center cursor-pointer transition-colors',
            activeView === 'library'
              ? 'bg-surface text-brand shadow-2xs border border-brand-border/80'
              : 'text-muted-ink hover:bg-surface/70 hover:text-ink'
          )}
        >
          <Library className="w-4 h-4" />
        </button>
        <div ref={railFlyoutRef} className="flex flex-col items-center gap-1">
          <div className="relative">
            <button
              type="button"
              onClick={() => setRailFlyout((v) => (v === 'projects' ? null : 'projects'))}
              title="项目"
              className={clsx(
                'w-8 h-8 rounded-control flex items-center justify-center cursor-pointer transition-colors',
                railFlyout === 'projects'
                  ? 'bg-surface text-brand shadow-2xs border border-brand-border/80'
                  : 'text-muted-ink hover:bg-surface/70 hover:text-ink'
              )}
            >
              <FolderKanban className="w-4 h-4" />
            </button>
            {railFlyout === 'projects' && (
              <div className="absolute left-full top-0 ml-2 z-50 w-56 rounded-card border border-line bg-surface shadow-modal p-1 space-y-0.5">
                <button
                  type="button"
                  onClick={() => {
                    setRailFlyout(null)
                    onOpenProjects()
                  }}
                  className={clsx(
                    'w-full flex items-center gap-2 px-2.5 py-1.5 rounded-control text-xs font-medium cursor-pointer',
                    activeView === 'projects'
                      ? 'bg-surface-hover text-brand'
                      : 'text-brand hover:bg-brand-soft'
                  )}
                >
                  <FolderKanban className="w-3.5 h-3.5" />
                  项目列表页
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setRailFlyout(null)
                    onCreateProject()
                  }}
                  className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-control text-xs text-brand font-medium hover:bg-brand-soft cursor-pointer"
                >
                  <FolderPlus className="w-3.5 h-3.5" />
                  新建项目
                </button>
                <div className="h-px bg-line my-1" />
                {projects.length === 0 ? (
                  <div className="px-2.5 py-2 text-xs text-muted-ink">还没有项目</div>
                ) : (
                  projects.slice(0, 10).map((proj) => (
                    <button
                      key={proj.id}
                      type="button"
                      onClick={() => {
                        setRailFlyout(null)
                        onSelectProject(proj.id)
                      }}
                      className={clsx(
                        'w-full flex items-center gap-2 px-2.5 py-1.5 rounded-control text-xs cursor-pointer',
                        activeProjectId === proj.id
                          ? 'bg-surface-hover text-brand font-medium'
                          : 'text-secondary-ink hover:bg-surface-hover'
                      )}
                    >
                      <span className="truncate">{proj.name}</span>
                    </button>
                  ))
                )}
              </div>
            )}
          </div>

          <div className="relative">
            <button
              type="button"
              onClick={() => setRailFlyout((v) => (v === 'tasks' ? null : 'tasks'))}
              title="任务"
              className={clsx(
                'w-8 h-8 rounded-control flex items-center justify-center cursor-pointer transition-colors',
                railFlyout === 'tasks'
                  ? 'bg-surface text-brand shadow-2xs border border-brand-border/80'
                  : 'text-muted-ink hover:bg-surface/70 hover:text-ink'
              )}
            >
              <ListTodo className="w-4 h-4" />
            </button>
            {railFlyout === 'tasks' && (
              <div className="absolute left-full top-0 ml-2 z-50 w-64 rounded-card border border-line bg-surface shadow-modal p-1 space-y-0.5">
                <button
                  type="button"
                  onClick={() => {
                    setRailFlyout(null)
                    onNewTask()
                  }}
                  className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-control text-xs text-brand font-medium hover:bg-brand-soft cursor-pointer"
                >
                  <MessageSquarePlus className="w-3.5 h-3.5" />
                  新建任务
                </button>
                <div className="h-px bg-line my-1" />
                {filteredTasks.length === 0 ? (
                  <div className="px-2.5 py-2 text-xs text-muted-ink">还没有任务</div>
                ) : (
                  filteredTasks.slice(0, 12).map((task) => (
                    <button
                      key={task.id}
                      type="button"
                      onClick={() => {
                        setRailFlyout(null)
                        onSelectTask(task.id)
                      }}
                      className={clsx(
                        'w-full flex items-center gap-2 px-2.5 py-1.5 rounded-control text-xs cursor-pointer',
                        activeTaskId === task.id
                          ? 'bg-surface-hover text-brand font-medium'
                          : 'text-secondary-ink hover:bg-surface-hover'
                      )}
                    >
                      <span className="truncate flex-1 text-left">{task.title}</span>
                      {isTaskRunning(task.id) && (
                        <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 shrink-0" />
                      )}
                    </button>
                  ))
                )}
              </div>
            )}
          </div>

          <div className="relative">
            <button
              type="button"
              onClick={() => setRailFlyout((v) => (v === 'more' ? null : 'more'))}
              title="更多"
              className={clsx(
                'w-8 h-8 rounded-control flex items-center justify-center cursor-pointer transition-colors relative',
                moreActive
                  ? 'bg-surface text-brand shadow-2xs border border-brand-border/80'
                  : 'text-muted-ink hover:bg-surface/70 hover:text-ink'
              )}
            >
              <MoreHorizontal className="w-4 h-4" />
              {moreActive && railFlyout !== 'more' && (
                <span className="absolute right-1 top-1 w-1.5 h-1.5 rounded-full bg-brand" />
              )}
            </button>
            {railFlyout === 'more' && (
              <div className="absolute left-full top-0 ml-2 z-50 w-40 rounded-card border border-line bg-surface shadow-modal p-1 space-y-0.5">
                <button
                  type="button"
                  onClick={() => {
                    setRailFlyout(null)
                    onOpenToolbox()
                  }}
                  className={clsx(
                    'w-full flex items-center gap-2 px-2.5 py-1.5 rounded-control text-xs cursor-pointer',
                    activeView === 'toolbox'
                      ? 'bg-surface-hover text-brand font-medium'
                      : 'text-secondary-ink hover:bg-surface-hover'
                  )}
                >
                  <Wrench className="w-3.5 h-3.5" />
                  工具箱
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setRailFlyout(null)
                    onOpenCanvas()
                  }}
                  className={clsx(
                    'w-full flex items-center gap-2 px-2.5 py-1.5 rounded-control text-xs cursor-pointer',
                    activeView === 'canvas'
                      ? 'bg-surface-hover text-brand font-medium'
                      : 'text-secondary-ink hover:bg-surface-hover'
                  )}
                >
                  <LayoutGrid className="w-3.5 h-3.5" />
                  AI 画布
                </button>
              </div>
            )}
          </div>
        </div>
        <div className="flex-1" />
        <button
          type="button"
          onClick={onOpenSettings}
          title={hasApiKey ? activeProfileLabel : '请配置模型'}
          className={clsx(
            'w-8 h-8 rounded-control flex items-center justify-center cursor-pointer transition-colors',
            hasApiKey ? 'text-brand hover:bg-surface/70' : 'bg-amber-50 text-amber-800 border border-amber-300'
          )}
        >
          <KeyRound className="w-4 h-4" />
        </button>
        <button
          type="button"
          onClick={toggleSidebarCollapsed}
          title="展开侧栏"
          className="w-8 h-8 rounded-control flex items-center justify-center text-muted-ink hover:text-ink hover:bg-surface/70 cursor-pointer transition-colors"
        >
          <ChevronsRight className="w-4 h-4" />
        </button>
      </div>
  )
}
