import { useEffect, useRef, useState } from 'react'
import {
  ChevronDown,
  Compass,
  FolderPlus,
  FolderKanban,
  KeyRound,
  LayoutGrid,
  Library,
  ListTodo,
  MessageSquarePlus,
  MoreHorizontal,
  Pencil,
  Pin,
  Search,
  SlidersHorizontal,
  Trash2,
  Wrench,
  ChevronsLeft,
  ChevronsRight
} from 'lucide-react'
import clsx from 'clsx'
import type { ProjectSummary, TaskSummary } from '@shared/ipc'
import type { TaskSnapshot } from '@shared/taskSnapshot'
import { FEATURE_CATALOG } from '../../features/taskForm/compose'
import { useSidebarCollapsed, SIDEBAR_EXPAND_EVENT } from '../../hooks/useSidebarCollapsed'
import { Badge } from '../ui/Badge'
import {
  PINNABLE_NAV,
  readPinnedNavKeys,
  writePinnedNavKeys,
  togglePinnedNavKey
} from './pinnedNav'

export interface WorkspaceSidebarProps {
  activeView: string
  composerMode: string
  onNewTask: () => void
  onOpenCalibration: () => void
  onOpenLibrary: () => void
  onOpenCanvas: () => void
  onOpenToolbox: () => void
  onOpenProjects: () => void

  projects: ProjectSummary[]
  activeProjectId: string | null
  taskCount: number
  onSelectProject: (id: string | null) => void
  onCreateProject: () => void
  onOpenProjectMeta: (project: ProjectSummary) => void
  onDeleteProject: (id: string) => void
  onRenameProject: (id: string, name: string) => void

  tasks: TaskSummary[]
  activeTaskId: string | null
  /** 任务终态快照：任务行显示完成/中止徽标与上一轮结论摘要 */
  taskSnapshots: Record<string, TaskSnapshot>
  isTaskRunning: (id: string) => boolean
  searchInputRef: React.RefObject<HTMLInputElement | null>
  onSelectTask: (id: string) => void
  onDeleteTask: (id: string) => void
  onRenameTask: (id: string, title: string) => void

  hasApiKey: boolean
  activeProfileLabel?: string
  onOpenSettings: () => void
}

/** 左侧导航栏：场景导航 + 项目空间 + 任务记录 + 底部权限/模型入口 */
export function WorkspaceSidebar({
  activeView,
  composerMode,
  onNewTask,
  onOpenCalibration,
  onOpenLibrary,
  onOpenCanvas,
  onOpenToolbox,
  onOpenProjects,
  projects,
  activeProjectId,
  taskCount,
  onSelectProject,
  onCreateProject,
  onOpenProjectMeta,
  onDeleteProject,
  onRenameProject,
  tasks,
  activeTaskId,
  taskSnapshots,
  isTaskRunning,
  searchInputRef,
  onSelectTask,
  onDeleteTask,
  onRenameTask,
  hasApiKey,
  activeProfileLabel,
  onOpenSettings
}: WorkspaceSidebarProps): React.JSX.Element {
  const [collapsed, toggleSidebarCollapsed, expandSidebar] = useSidebarCollapsed()
  const [editingProjId, setEditingProjId] = useState<string | null>(null)
  const [editingProjName, setEditingProjName] = useState('')
  const [editingTaskId, setEditingTaskId] = useState<string | null>(null)
  const [editingTitle, setEditingTitle] = useState('')
  const [taskSearch, setTaskSearch] = useState('')
  const [moreOpen, setMoreOpen] = useState(() => {
    try {
      return window.localStorage.getItem('design-agent:more-open') === '1'
    } catch {
      return false
    }
  })
  const [railFlyout, setRailFlyout] = useState<'projects' | 'tasks' | 'more' | null>(null)
  // 「更多」钉选：用户把低频入口钉成侧栏一级项（知末 SIDEBAR_PINNABLE_NAV 形态）
  const [pinnedKeys, setPinnedKeys] = useState<string[]>(() => readPinnedNavKeys())
  const togglePin = (key: string): void => {
    setPinnedKeys((prev) => {
      const next = togglePinnedNavKey(prev, key)
      writePinnedNavKeys(next)
      return next
    })
  }
  const moreActive = activeView === 'toolbox' || activeView === 'canvas'
  const railFlyoutRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    if (moreActive && !collapsed) setMoreOpen(true)
  }, [moreActive, collapsed])

  // expandSidebar 只依赖稳定的 React state setter 与模块常量，挂载时绑定一次即可。
  // 保持自定义 Hook 只有 useState，避免开发热更新时旧 Hook 状态与新签名冲突。
  useEffect(() => {
    const onExpandSidebar = (): void => expandSidebar()
    window.addEventListener(SIDEBAR_EXPAND_EVENT, onExpandSidebar)
    return () => window.removeEventListener(SIDEBAR_EXPAND_EVENT, onExpandSidebar)
  }, [])

  useEffect(() => {
    if (!collapsed) setRailFlyout(null)
  }, [collapsed])

  useEffect(() => {
    if (!railFlyout || !collapsed) return
    const onDown = (event: MouseEvent): void => {
      if (railFlyoutRef.current && !railFlyoutRef.current.contains(event.target as Node)) {
        setRailFlyout(null)
      }
    }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [railFlyout, collapsed])

  useEffect(() => {
    if (!railFlyout) return
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setRailFlyout(null)
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [railFlyout])

  const toggleMore = (): void => {
    setMoreOpen((prev) => {
      const next = !prev
      try {
        window.localStorage.setItem('design-agent:more-open', next ? '1' : '0')
      } catch {
        // ignore storage errors
      }
      return next
    })
  }

  const filteredTasks = tasks
    .filter((t) => (activeProjectId ? t.projectId === activeProjectId : true))
    .filter((t) =>
      taskSearch.trim() ? t.title.toLowerCase().includes(taskSearch.trim().toLowerCase()) : true
    )

  return (
    <aside
      className="workspace-sidebar relative shrink-0 border-r border-line bg-sidebar select-none"
      data-collapsed={collapsed}
      aria-label="工作区导航"
    >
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
      <div className="workspace-sidebar__expanded-clip absolute inset-0 overflow-hidden" aria-hidden={collapsed} inert={collapsed}>
      <div className="workspace-sidebar__expanded absolute inset-y-0 left-0 flex flex-col">
      {/* 顶部功能导航区 */}
      <div className="p-2.5 space-y-1 border-b border-line relative">
        <button
          type="button"
          onClick={onNewTask}
          className="w-full flex items-center gap-2 px-2.5 py-2 rounded-control text-[14px] font-medium text-ink bg-surface border border-line hover:border-brand-border hover:shadow-2xs transition-all cursor-pointer"
        >
          <MessageSquarePlus className="w-4 h-4 text-brand shrink-0" />
          <span>新建任务</span>
        </button>

        <button
          type="button"
          onClick={onOpenCalibration}
          className={clsx(
            'w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-control text-[14px] transition-all cursor-pointer',
            activeView === 'calibration'
              ? 'bg-brand text-white font-semibold shadow-2xs'
              : 'bg-brand-soft text-brand-deep font-medium hover:bg-brand-soft-hover border border-brand-border/60'
          )}
        >
          <span className="flex items-center gap-2 min-w-0">
            <Compass className={clsx('w-4 h-4 shrink-0', activeView === 'calibration' ? 'text-white' : 'text-brand')} />
            <span className="truncate">图纸校准台</span>
          </span>
          <Badge
            tone="brand"
            className={clsx(
              'shrink-0',
              activeView === 'calibration'
                ? 'bg-surface/20 text-white border-white/25'
                : 'bg-surface text-brand border-brand-border/60'
            )}
          >
            主入口
          </Badge>
        </button>

        <button
          type="button"
          onClick={onOpenLibrary}
          className={clsx(
            'w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-control text-[14px] transition-all cursor-pointer',
            activeView === 'library'
              ? 'bg-surface text-brand font-semibold shadow-2xs border border-brand-border/80'
              : 'text-secondary-ink hover:bg-surface/75 hover:text-ink border border-transparent'
          )}
        >
          <span className="flex items-center gap-2 min-w-0">
            <Library className={clsx('w-4 h-4 shrink-0', activeView === 'library' ? 'text-brand' : 'text-muted-ink')} />
            <span>资料库</span>
          </span>
          <span className="text-xs text-subtle-ink">本地成果</span>
        </button>

        {/* 用户钉选的入口（从「更多」菜单钉出，知末 SIDEBAR_PINNABLE_NAV 形态） */}
        {PINNABLE_NAV.filter((entry) => pinnedKeys.includes(entry.key)).map((entry) => {
          const Icon = entry.icon
          const active = activeView === entry.key
          const openIt =
            entry.key === 'toolbox'
              ? onOpenToolbox
              : entry.key === 'canvas'
                ? onOpenCanvas
                : entry.key === 'library'
                  ? onOpenLibrary
                  : entry.key === 'calibration'
                    ? onOpenCalibration
                    : onOpenProjects
          return (
            <button
              key={entry.key}
              type="button"
              onClick={openIt}
              title={`${entry.label}（在「更多」菜单可取消钉选）`}
              className={clsx(
                'w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-control text-[14px] transition-all cursor-pointer',
                active
                  ? 'bg-surface text-brand font-semibold shadow-2xs border border-brand-border/80'
                  : 'text-secondary-ink hover:bg-surface/75 hover:text-ink border border-transparent'
              )}
            >
              <span className="flex items-center gap-2 min-w-0">
                <Icon className={clsx('w-4 h-4 shrink-0', active ? 'text-brand' : 'text-muted-ink')} />
                <span className="truncate">{entry.label}</span>
              </span>
            </button>
          )
        })}

        <div className="pt-2 mt-1 border-t border-line/70">
          <button
            type="button"
            onClick={toggleMore}
            aria-expanded={moreOpen}
            className={clsx(
              'w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-control text-[14px] transition-all cursor-pointer',
              moreActive
                ? 'text-brand font-semibold'
                : 'text-secondary-ink hover:bg-surface/75 hover:text-ink border border-transparent'
            )}
          >
            <span className="flex items-center gap-2 min-w-0">
              <MoreHorizontal
                className={clsx('w-4 h-4 shrink-0', moreActive ? 'text-brand' : 'text-muted-ink')}
              />
              <span>更多</span>
            </span>
            <ChevronDown
              className={clsx(
                'w-3.5 h-3.5 text-subtle-ink transition-transform',
                moreOpen && 'rotate-180'
              )}
            />
          </button>
          {moreOpen && (
            <div className="mt-0.5 space-y-0.5 pl-3">
              {PINNABLE_NAV.map((entry) => {
                const Icon = entry.icon
                const active = activeView === entry.key
                const isPinned = pinnedKeys.includes(entry.key)
                const openIt =
                  entry.key === 'toolbox'
                    ? onOpenToolbox
                    : entry.key === 'canvas'
                      ? onOpenCanvas
                      : entry.key === 'library'
                        ? onOpenLibrary
                        : entry.key === 'calibration'
                          ? onOpenCalibration
                          : onOpenProjects
                return (
                  <div
                    key={entry.key}
                    className={clsx(
                      'group flex items-center gap-0.5 rounded-control transition-all',
                      active ? 'bg-surface shadow-2xs border border-brand-border/80' : 'hover:bg-surface/75'
                    )}
                  >
                    <button
                      type="button"
                      onClick={openIt}
                      className={clsx(
                        'flex-1 min-w-0 flex items-center justify-between gap-2 pl-2.5 pr-1 py-1.5 rounded-control text-[13px] transition-all cursor-pointer',
                        active ? 'text-brand font-semibold' : 'text-secondary-ink hover:text-ink'
                      )}
                    >
                      <span className="flex items-center gap-2 min-w-0">
                        <Icon
                          className={clsx(
                            'w-3.5 h-3.5 shrink-0',
                            active ? 'text-brand' : 'text-muted-ink'
                          )}
                        />
                        <span className="truncate">{entry.label}</span>
                      </span>
                      {entry.key === 'toolbox' && !isPinned && (
                        <span className="text-xs text-subtle-ink">{FEATURE_CATALOG.length} 项</span>
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={() => togglePin(entry.key)}
                      title={isPinned ? '取消钉选' : '钉到侧栏'}
                      className={clsx(
                        'p-1.5 rounded mr-1 cursor-pointer transition-colors',
                        isPinned
                          ? 'text-brand'
                          : 'text-subtle-ink opacity-0 group-hover:opacity-100 hover:text-brand'
                      )}
                    >
                      <Pin
                        className={clsx('w-3 h-3', isPinned && 'fill-current')}
                      />
                    </button>
                  </div>
                )
              })}
            </div>
          )}
        </div>
      </div>

        <div className="px-2.5 pt-3 pb-1.5">
        <div className="flex items-center justify-between px-1.5 mb-1.5">
          <span className="text-xs font-semibold tracking-wide text-muted-ink">项目空间</span>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={onOpenProjects}
              title="项目列表页"
              className={clsx(
                'p-0.5 rounded cursor-pointer transition-colors',
                activeView === 'projects'
                  ? 'text-brand'
                  : 'text-muted-ink hover:text-brand'
              )}
            >
              <FolderKanban className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={onCreateProject}
              title="绑定本地项目文件夹"
              className="p-0.5 rounded text-muted-ink hover:text-brand cursor-pointer transition-colors"
            >
              <FolderPlus className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
        <div className="space-y-0.5 max-h-28 overflow-y-auto">
          <button
            type="button"
            onClick={() => onSelectProject(null)}
            className={clsx(
              'w-full px-2.5 py-1.5 rounded-control text-left text-[13px] truncate cursor-pointer transition-colors',
              activeProjectId === null
                ? 'bg-surface text-ink font-medium shadow-2xs border border-line/80'
                : 'text-muted-ink hover:bg-surface/65 hover:text-ink border border-transparent'
            )}
          >
            全部对话 ({taskCount})
          </button>
          {projects.map((proj) => {
            const isProjEditing = editingProjId === proj.id
            return (
              <div
                key={proj.id}
                className={clsx(
                  'group flex items-center gap-0.5 rounded-lg pr-1 transition-colors',
                  activeProjectId === proj.id
                    ? 'bg-surface text-ink font-medium shadow-2xs'
                    : 'text-muted-ink hover:bg-line/50'
                )}
              >
                {isProjEditing ? (
                  <input
                    autoFocus
                    value={editingProjName}
                    onChange={(e) => setEditingProjName(e.target.value)}
                    onBlur={() => {
                      onRenameProject(proj.id, editingProjName)
                      setEditingProjId(null)
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        onRenameProject(proj.id, editingProjName)
                        setEditingProjId(null)
                      } else if (e.key === 'Escape') {
                        setEditingProjId(null)
                      }
                    }}
                    className="flex-1 min-w-0 mx-1 my-1 px-1.5 py-0.5 rounded bg-surface-muted border border-brand text-[13px] outline-none"
                  />
                ) : (
                  <button
                    type="button"
                    onClick={() => onSelectProject(proj.id)}
                    title={proj.folderPath}
                    className="flex-1 min-w-0 px-2.5 py-1.5 text-left text-[13px] truncate cursor-pointer"
                  >
                    📁 {proj.name}
                  </button>
                )}
                {!isProjEditing && (
                  <>
                    <button
                      type="button"
                      title="编辑项目档案与指标"
                      onClick={(e) => {
                        e.stopPropagation()
                        onOpenProjectMeta(proj)
                      }}
                      className="opacity-0 group-hover:opacity-100 p-0.5 rounded text-subtle-ink hover:text-brand cursor-pointer"
                    >
                      <SlidersHorizontal className="w-3 h-3" />
                    </button>
                    <button
                      type="button"
                      title="重命名项目"
                      onClick={(e) => {
                        e.stopPropagation()
                        setEditingProjId(proj.id)
                        setEditingProjName(proj.name)
                      }}
                      className="opacity-0 group-hover:opacity-100 p-0.5 rounded text-subtle-ink hover:text-secondary-ink cursor-pointer"
                    >
                      <Pencil className="w-3 h-3" />
                    </button>
                    <button
                      type="button"
                      title="移除项目空间（不删除本机文件）"
                      onClick={(e) => {
                        e.stopPropagation()
                        if (
                          !window.confirm(
                            `移除项目「${proj.name}」？只会从列表移除，不会删除本机文件夹。`
                          )
                        ) {
                          return
                        }
                        onDeleteProject(proj.id)
                      }}
                      className="opacity-0 group-hover:opacity-100 p-0.5 rounded text-subtle-ink hover:text-rose-600 cursor-pointer"
                    >
                      <Trash2 className="w-3 h-3" />
                    </button>
                  </>
                )}
              </div>
            )
          })}
        </div>
      </div>

      <div className="px-2.5 pt-2.5 pb-1 flex-1 min-h-0 flex flex-col">
        <div className="px-1.5 mb-1.5 flex items-center justify-between gap-1">
          <span className="text-xs font-semibold tracking-wide text-muted-ink">任务记录</span>
        </div>
        <div className="relative mb-2">
          <Search className="w-3.5 h-3.5 text-subtle-ink absolute left-2.5 top-1/2 -translate-y-1/2" />
          <input
            ref={searchInputRef}
            type="text"
            value={taskSearch}
            onChange={(e) => setTaskSearch(e.target.value)}
            placeholder="搜索历史任务…"
            className="w-full pl-7 pr-2.5 py-1.5 rounded-control bg-surface border border-line text-[13px] text-ink placeholder:text-subtle-ink outline-none focus:border-brand"
          />
        </div>
        <div className="flex-1 overflow-y-auto space-y-0.5 pr-0.5">
          {filteredTasks.length === 0 ? (
            <div className="px-2.5 py-6 text-center text-[13px] text-subtle-ink">
              {taskSearch.trim() ? '未找到匹配任务' : '暂无历史任务'}
            </div>
          ) : (
          filteredTasks.map((t) => {
            const isSelected = t.id === activeTaskId
            const isEditing = editingTaskId === t.id
            const snap = taskSnapshots[t.id]
            const snapHint = snap
              ? snap.status === 'completed'
                ? `✅ 已完成 · ${snap.lastTurn.contentPreview.slice(0, 120)}`
                : snap.status === 'aborted'
                  ? '⏹ 上次任务被中止'
                  : `⚠ 上次任务出错：${snap.lastTurn.contentPreview.slice(0, 100)}`
              : undefined
            return (
              <div
                key={t.id}
                onClick={() => !isEditing && onSelectTask(t.id)}
                title={snapHint ?? t.title}
                className={clsx(
                  'group flex items-center gap-1.5 px-2.5 py-2 rounded-control text-[13px] cursor-pointer transition-all',
                  isSelected
                    ? 'bg-surface text-ink font-medium shadow-2xs border border-brand-border/80'
                    : 'text-secondary-ink hover:bg-surface/70 hover:text-ink border border-transparent'
                )}
              >
                {isTaskRunning(t.id) ? (
                  <span className="w-1.5 h-1.5 rounded-full bg-brand animate-ping shrink-0" />
                ) : snap?.status === 'completed' ? (
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 shrink-0" title="上次任务已完成" />
                ) : snap?.status === 'error' ? (
                  <span className="w-1.5 h-1.5 rounded-full bg-rose-500 shrink-0" title="上次任务出错" />
                ) : null}
                {isEditing ? (
                  <input
                    autoFocus
                    value={editingTitle}
                    onClick={(e) => e.stopPropagation()}
                    onChange={(e) => setEditingTitle(e.target.value)}
                    onBlur={() => {
                      onRenameTask(t.id, editingTitle)
                      setEditingTaskId(null)
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        onRenameTask(t.id, editingTitle)
                        setEditingTaskId(null)
                      } else if (e.key === 'Escape') {
                        setEditingTaskId(null)
                      }
                    }}
                    className="flex-1 min-w-0 px-1.5 py-0.5 rounded bg-surface-muted border border-brand text-xs outline-none"
                  />
                ) : (
                  <span className="truncate flex-1">{t.title}</span>
                )}
                {!isEditing && (
                  <button
                    type="button"
                    title="重命名任务"
                    onClick={(e) => {
                      e.stopPropagation()
                      setEditingTaskId(t.id)
                      setEditingTitle(t.title)
                    }}
                    className="opacity-0 group-hover:opacity-100 p-0.5 rounded text-subtle-ink hover:text-ink cursor-pointer"
                  >
                    <Pencil className="w-3 h-3" />
                  </button>
                )}
                <button
                  type="button"
                  title="删除任务"
                  onClick={(e) => {
                    e.stopPropagation()
                    // 删除会连同该任务的对话记录与运行历史一起移除，不可恢复：必须二次确认
                    if (
                      !window.confirm(
                        `删除任务「${t.title || '未命名任务'}」？该任务的对话记录与运行历史会被永久删除，且无法恢复。`
                      )
                    ) {
                      return
                    }
                    onDeleteTask(t.id)
                  }}
                  className="opacity-0 group-hover:opacity-100 p-0.5 rounded text-subtle-ink hover:text-rose-600 cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            )
          })
          )}
        </div>
      </div>

      <div className="p-2.5 border-t border-line bg-titlebar/50 flex items-center gap-1.5">
        <button
          type="button"
          onClick={onOpenSettings}
          className={clsx(
            'flex-1 min-w-0 flex items-center justify-between gap-2 px-2.5 py-2 rounded-control text-[13px] font-medium border transition-all cursor-pointer',
            hasApiKey
              ? 'bg-surface border-line text-ink hover:border-brand-border shadow-2xs'
              : 'bg-amber-50 border-amber-300 text-amber-900 hover:bg-amber-100'
          )}
        >
          <span className="flex items-center gap-1.5 truncate">
            <KeyRound className="w-3.5 h-3.5 text-brand shrink-0" />
            <span className="truncate">{hasApiKey ? activeProfileLabel : '请配置模型'}</span>
          </span>
          <span className="text-xs px-1.5 py-0.5 rounded-chip bg-surface-hover text-muted-ink shrink-0">
            设置
          </span>
        </button>
        <button
          type="button"
          onClick={toggleSidebarCollapsed}
          title="收起侧栏"
          className="p-2 rounded-control text-muted-ink hover:text-ink hover:bg-surface cursor-pointer transition-colors shrink-0"
        >
          <ChevronsLeft className="w-4 h-4" />
        </button>
      </div>
      </div>
      </div>
    </aside>
  )
}
