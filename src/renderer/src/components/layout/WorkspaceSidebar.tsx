import { useEffect, useRef, useState } from 'react'
import {
  BookOpenCheck,
  Box,
  ChevronDown,
  Compass,
  FolderPlus,
  Image as ImageIcon,
  KeyRound,
  LayoutGrid,
  Library,
  MessageSquarePlus,
  MoreHorizontal,
  Pencil,
  Presentation,
  Search,
  SlidersHorizontal,
  Trash2,
  Wrench,
  ChevronsLeft,
  ChevronsRight
} from 'lucide-react'
import clsx from 'clsx'
import type { ProjectSummary, TaskSummary } from '@shared/ipc'
import { FEATURE_CATALOG } from '../../features/taskForm/compose'
import { Badge } from '../ui/Badge'

export type LeftNavMode = 'image' | 'modeling' | 'report' | 'regulation'

export interface WorkspaceSidebarProps {
  activeView: string
  composerMode: string
  collapsed: boolean
  onToggleCollapsed: () => void
  onNewTask: () => void
  onSwitchMode: (mode: LeftNavMode) => void
  onOpenCalibration: () => void
  onOpenLibrary: () => void
  onOpenCanvas: () => void
  onOpenToolbox: () => void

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
  isTaskRunning: (id: string) => boolean
  searchInputRef: React.RefObject<HTMLInputElement | null>
  onSelectTask: (id: string) => void
  onDeleteTask: (id: string) => void
  onRenameTask: (id: string, title: string) => void

  hasApiKey: boolean
  activeProfileLabel?: string
  onOpenSettings: () => void
}

const NAV_ITEMS = [
  { mode: 'image' as const, label: 'AI 生图', icon: ImageIcon },
  { mode: 'modeling' as const, label: 'AI 建模', icon: Box },
  { mode: 'report' as const, label: 'AI 汇报', icon: Presentation, tag: 'PPT' },
  { mode: 'regulation' as const, label: 'AI 查规范', icon: BookOpenCheck }
]

/** 左侧导航栏：场景导航 + 项目空间 + 任务记录 + 底部权限/模型入口 */
export function WorkspaceSidebar({
  activeView,
  composerMode,
  collapsed,
  onToggleCollapsed,
  onNewTask,
  onSwitchMode,
  onOpenCalibration,
  onOpenLibrary,
  onOpenCanvas,
  onOpenToolbox,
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
  isTaskRunning,
  searchInputRef,
  onSelectTask,
  onDeleteTask,
  onRenameTask,
  hasApiKey,
  activeProfileLabel,
  onOpenSettings
}: WorkspaceSidebarProps): React.JSX.Element {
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
  const [moreFlyoutOpen, setMoreFlyoutOpen] = useState(false)
  const moreActive = activeView === 'toolbox' || activeView === 'canvas'
  const moreRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    if (moreActive && !collapsed) setMoreOpen(true)
  }, [moreActive, collapsed])

  useEffect(() => {
    if (!collapsed) setMoreFlyoutOpen(false)
  }, [collapsed])

  useEffect(() => {
    if (!moreFlyoutOpen || !collapsed) return
    const onDown = (event: MouseEvent): void => {
      if (moreRef.current && !moreRef.current.contains(event.target as Node)) setMoreFlyoutOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [moreFlyoutOpen, collapsed])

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

  if (collapsed) {
    return (
      <aside className="w-12 shrink-0 border-r border-line bg-sidebar flex flex-col items-center py-2.5 gap-1 select-none">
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
        {NAV_ITEMS.map((nav) => {
          const Icon = nav.icon
          const isNavActive = activeView === 'chat' && composerMode === nav.mode
          return (
            <button
              key={nav.mode}
              type="button"
              onClick={() => onSwitchMode(nav.mode)}
              title={nav.label}
              className={clsx(
                'w-8 h-8 rounded-control flex items-center justify-center cursor-pointer transition-colors',
                isNavActive
                  ? 'bg-surface text-brand shadow-2xs border border-brand-border/80'
                  : 'text-muted-ink hover:bg-surface/70 hover:text-ink'
              )}
            >
              <Icon className="w-4 h-4" />
            </button>
          )
        })}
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
        <div ref={moreRef} className="relative">
          <button
            type="button"
            onClick={() => setMoreFlyoutOpen((v) => !v)}
            title="更多"
            className={clsx(
              'w-8 h-8 rounded-control flex items-center justify-center cursor-pointer transition-colors relative',
              moreActive
                ? 'bg-surface text-brand shadow-2xs border border-brand-border/80'
                : 'text-muted-ink hover:bg-surface/70 hover:text-ink'
            )}
          >
            <MoreHorizontal className="w-4 h-4" />
            {moreActive && !moreFlyoutOpen && (
              <span className="absolute right-1 top-1 w-1.5 h-1.5 rounded-full bg-brand" />
            )}
          </button>
          {moreFlyoutOpen && (
            <div className="absolute left-full top-0 ml-2 z-50 w-40 rounded-card border border-line bg-surface shadow-modal p-1 space-y-0.5">
              <button
                type="button"
                onClick={() => {
                  setMoreFlyoutOpen(false)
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
                  setMoreFlyoutOpen(false)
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
          onClick={onToggleCollapsed}
          title="展开侧栏"
          className="w-8 h-8 rounded-control flex items-center justify-center text-muted-ink hover:text-ink hover:bg-surface/70 cursor-pointer transition-colors"
        >
          <ChevronsRight className="w-4 h-4" />
        </button>
      </aside>
    )
  }

  return (
    <aside className="w-[var(--shell-sidebar-width)] shrink-0 border-r border-line bg-sidebar flex flex-col select-none transition-[width] duration-200">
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

        {NAV_ITEMS.map((nav) => {
          const Icon = nav.icon
          const isNavActive = activeView === 'chat' && composerMode === nav.mode
          return (
            <button
              key={nav.mode}
              type="button"
              onClick={() => onSwitchMode(nav.mode)}
              className={clsx(
                'w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-control text-[14px] transition-all cursor-pointer',
                isNavActive
                  ? 'bg-surface text-brand font-semibold shadow-2xs border border-brand-border/80'
                  : 'text-secondary-ink hover:bg-surface/75 hover:text-ink border border-transparent'
              )}
            >
              <span className="flex items-center gap-2 min-w-0">
                <Icon className={clsx('w-4 h-4 shrink-0', isNavActive ? 'text-brand' : 'text-muted-ink')} />
                <span className="truncate">{nav.label}</span>
              </span>
              {'tag' in nav && nav.tag && (
                <Badge tone="warning" className="shrink-0">
                  {nav.tag}
                </Badge>
              )}
            </button>
          )
        })}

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
              <button
                type="button"
                onClick={onOpenToolbox}
                className={clsx(
                  'w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-control text-[13px] transition-all cursor-pointer',
                  activeView === 'toolbox'
                    ? 'bg-surface text-brand font-semibold shadow-2xs border border-brand-border/80'
                    : 'text-secondary-ink hover:bg-surface/75 hover:text-ink border border-transparent'
                )}
              >
                <span className="flex items-center gap-2 min-w-0">
                  <Wrench
                    className={clsx(
                      'w-3.5 h-3.5 shrink-0',
                      activeView === 'toolbox' ? 'text-brand' : 'text-muted-ink'
                    )}
                  />
                  <span>工具箱</span>
                </span>
                <span className="text-xs text-subtle-ink">{FEATURE_CATALOG.length} 项</span>
              </button>
              <button
                type="button"
                onClick={onOpenCanvas}
                className={clsx(
                  'w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-control text-[13px] transition-all cursor-pointer',
                  activeView === 'canvas'
                    ? 'bg-surface text-brand font-semibold shadow-2xs border border-brand-border/80'
                    : 'text-secondary-ink hover:bg-surface/75 hover:text-ink border border-transparent'
                )}
              >
                <span className="flex items-center gap-2 min-w-0">
                  <LayoutGrid
                    className={clsx(
                      'w-3.5 h-3.5 shrink-0',
                      activeView === 'canvas' ? 'text-brand' : 'text-muted-ink'
                    )}
                  />
                  <span>AI 画布</span>
                </span>
                <span className="text-xs text-subtle-ink">整理产物</span>
              </button>
            </div>
          )}
        </div>
      </div>

      <div className="px-2.5 pt-3 pb-1.5">
        <div className="flex items-center justify-between px-1.5 mb-1.5">
          <span className="text-xs font-semibold tracking-wide text-muted-ink">项目空间</span>
          <button
            type="button"
            onClick={onCreateProject}
            title="绑定本地项目文件夹"
            className="p-0.5 rounded text-muted-ink hover:text-brand cursor-pointer transition-colors"
          >
            <FolderPlus className="w-3.5 h-3.5" />
          </button>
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
            return (
              <div
                key={t.id}
                onClick={() => !isEditing && onSelectTask(t.id)}
                className={clsx(
                  'group flex items-center gap-1.5 px-2.5 py-2 rounded-control text-[13px] cursor-pointer transition-all',
                  isSelected
                    ? 'bg-surface text-ink font-medium shadow-2xs border border-brand-border/80'
                    : 'text-secondary-ink hover:bg-surface/70 hover:text-ink border border-transparent'
                )}
              >
                {isTaskRunning(t.id) && (
                  <span className="w-1.5 h-1.5 rounded-full bg-brand animate-ping shrink-0" />
                )}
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
                  onClick={(e) => {
                    e.stopPropagation()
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
          onClick={onToggleCollapsed}
          title="收起侧栏"
          className="p-2 rounded-control text-muted-ink hover:text-ink hover:bg-surface cursor-pointer transition-colors shrink-0"
        >
          <ChevronsLeft className="w-4 h-4" />
        </button>
      </div>

    </aside>
  )
}
