import { useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowLeft,
  CalendarDays,
  FileText,
  FolderKanban,
  FolderPlus,
  Image as ImageIcon,
  Box,
  Pencil,
  Search,
  Trash2,
  Upload
} from 'lucide-react'
import clsx from 'clsx'
import type { ProjectSummary, LocalLibraryEntry } from '@shared/ipc'
import { Button } from './ui/Button'

interface ProjectListViewProps {
  projects: ProjectSummary[]
  onBack: () => void
  onCreateProject: () => void
  onSelectProject: (id: string) => void
  onRenameProject: (id: string, name: string) => void
  onDeleteProject: (id: string) => void
  onOpenProjectMeta: (project: ProjectSummary) => void
  onImportAssets: (project: ProjectSummary) => void
  onOpenFile: (path: string, title: string) => void
}

const GROUP_ICON = {
  image: ImageIcon,
  cad3d: Box,
  doc: FileText
} as const

function formatBytes(size?: number): string {
  if (!size) return ''
  if (size < 1024) return `${size} B`
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(0)} KB`
  return `${(size / 1024 / 1024).toFixed(1)} MB`
}

/** 宽布局断点（对照知末 ProjectSpace：容器 >940px 时项目卡展开显示元信息行） */
const WIDE_BREAKPOINT = 940

/** 项目列表页：封面（项目文件夹名首字符）、搜索、新建、重命名/移除、资料导入、最近交付物。 */
export function ProjectListView({
  projects,
  onBack,
  onCreateProject,
  onSelectProject,
  onRenameProject,
  onDeleteProject,
  onOpenProjectMeta,
  onImportAssets,
  onOpenFile
}: ProjectListViewProps): React.JSX.Element {
  const [search, setSearch] = useState('')
  const [expandedId, setExpandedId] = useState<string | null>(null)
  const [deliverables, setDeliverables] = useState<Record<string, LocalLibraryEntry[]>>({})
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editingName, setEditingName] = useState('')
  // 响应式宽布局（知末 ProjectSpace 做法）：初始 null 由 ResizeObserver 首帧决定，防闪切
  const frameRef = useRef<HTMLDivElement | null>(null)
  const [wide, setWide] = useState<boolean | null>(null)
  useEffect(() => {
    if (!frameRef.current) return
    const observer = new ResizeObserver(([entry]) => {
      setWide(entry.contentRect.width > WIDE_BREAKPOINT)
    })
    observer.observe(frameRef.current)
    return () => observer.disconnect()
  }, [])

  const filtered = useMemo(
    () =>
      projects.filter((p) =>
        search.trim() ? p.name.toLowerCase().includes(search.trim().toLowerCase()) : true
      ),
    [projects, search]
  )

  // 展开某项目时拉取它的最近交付物
  useEffect(() => {
    if (!expandedId || deliverables[expandedId]) return
    let cancelled = false
    void window.designAgent.projects.recentDeliverables(expandedId).then((rows) => {
      if (!cancelled) setDeliverables((prev) => ({ ...prev, [expandedId]: rows }))
    })
    return () => {
      cancelled = true
    }
  }, [expandedId, deliverables])

  return (
    <div className="flex-1 min-h-0 flex flex-col">
      <header className="h-12 px-4 border-b border-line bg-surface/90 backdrop-blur-xs flex items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-2.5 min-w-0">
          <button
            type="button"
            onClick={onBack}
            className="p-1.5 rounded-control text-muted-ink hover:text-ink hover:bg-surface cursor-pointer transition-colors"
            title="返回对话"
          >
            <ArrowLeft className="w-4 h-4" />
          </button>
          <h2 className="text-[14px] font-semibold text-ink">项目空间</h2>
          <span className="text-xs text-subtle-ink">{projects.length} 个项目</span>
        </div>
        <Button variant="primary" size="sm" onClick={onCreateProject}>
          <FolderPlus className="w-3.5 h-3.5" />
          新建项目
        </Button>
      </header>

      <div className="px-6 pt-4 pb-2">
        <div className="relative max-w-md">
          <Search className="w-4 h-4 text-subtle-ink absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="搜索项目…"
            className="w-full pl-9 pr-3 py-2 rounded-control bg-surface border border-line text-[13px] text-ink placeholder:text-subtle-ink outline-none focus:border-brand"
          />
        </div>
      </div>

      <div ref={frameRef} className="flex-1 overflow-y-auto px-6 pb-6">
        {filtered.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-24 gap-3 text-center">
            <FolderKanban className="w-10 h-10 text-subtle-ink" />
            <div className="text-sm text-secondary-ink">
              {search.trim() ? '未找到匹配项目' : '还没有项目，新建一个绑定本地文件夹'}
            </div>
            {!search.trim() && (
              <Button variant="dark" size="sm" onClick={onCreateProject}>
                <FolderPlus className="w-3.5 h-3.5" />
                新建项目
              </Button>
            )}
          </div>
        ) : (
          <div
            className={clsx(
              'grid gap-3',
              wide ? 'grid-cols-[repeat(auto-fill,minmax(280px,1fr))]' : 'grid-cols-[repeat(auto-fill,minmax(220px,1fr))]'
            )}
          >
            {filtered.map((proj) => {
              const isEditing = editingId === proj.id
              const isExpanded = expandedId === proj.id
              const rows = deliverables[proj.id]
              const showMeta = wide === true
              return (
                <div
                  key={proj.id}
                  className={clsx(
                    'rounded-card border bg-surface transition-shadow flex flex-col',
                    isExpanded ? 'border-brand-border shadow-md' : 'border-line hover:shadow-sm'
                  )}
                >
                  {/* 封面：项目名首字符 + 品牌底 */}
                  <button
                    type="button"
                    onClick={() => setExpandedId(isExpanded ? null : proj.id)}
                    className="h-24 rounded-t-card flex items-center justify-center bg-brand-soft border-b border-line cursor-pointer"
                    title="点击查看最近交付物"
                  >
                    <span className="text-3xl font-bold text-brand-deep select-none">
                      {proj.name.slice(0, 1).toUpperCase()}
                    </span>
                  </button>
                  <div className="p-3 flex-1 flex flex-col gap-2">
                    {isEditing ? (
                      <input
                        autoFocus
                        value={editingName}
                        onClick={(e) => e.stopPropagation()}
                        onChange={(e) => setEditingName(e.target.value)}
                        onBlur={() => {
                          onRenameProject(proj.id, editingName)
                          setEditingId(null)
                        }}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            onRenameProject(proj.id, editingName)
                            setEditingId(null)
                          } else if (e.key === 'Escape') setEditingId(null)
                        }}
                        className="w-full px-1.5 py-0.5 rounded bg-surface-muted border border-brand text-[13px] outline-none"
                      />
                    ) : (
                      <button
                        type="button"
                        onClick={() => onSelectProject(proj.id)}
                        title={proj.folderPath}
                        className="text-left text-[13px] font-medium text-ink truncate hover:text-brand cursor-pointer"
                      >
                        {proj.name}
                      </button>
                    )}
                    {showMeta && (
                      <div className="flex items-center gap-3 text-[11px] text-subtle-ink">
                        <span className="inline-flex items-center gap-1" title="项目最近活动时间">
                          <CalendarDays className="w-3 h-3" />
                          {new Date(proj.updatedAt).toLocaleDateString()}
                        </span>
                        <span
                          className="inline-flex items-center gap-1 truncate"
                          title={`创建于 ${new Date(proj.createdAt).toLocaleDateString()}`}
                        >
                          <FolderKanban className="w-3 h-3" />
                          {new Date(proj.createdAt).toLocaleDateString()} 创建
                        </span>
                      </div>
                    )}
                    <div className="text-xs text-subtle-ink truncate" title={proj.folderPath}>
                      {proj.folderPath}
                    </div>
                    <div className="flex items-center gap-1 mt-auto pt-1">
                      <button
                        type="button"
                        title="资料导入（打开项目文件夹）"
                        onClick={() => onImportAssets(proj)}
                        className="p-1.5 rounded text-subtle-ink hover:text-brand hover:bg-brand-soft cursor-pointer transition-colors"
                      >
                        <Upload className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        title="编辑项目档案"
                        onClick={() => onOpenProjectMeta(proj)}
                        className="p-1.5 rounded text-subtle-ink hover:text-brand hover:bg-brand-soft cursor-pointer transition-colors"
                      >
                        <FileText className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        title="重命名"
                        onClick={() => {
                          setEditingId(proj.id)
                          setEditingName(proj.name)
                        }}
                        className="p-1.5 rounded text-subtle-ink hover:text-secondary-ink hover:bg-surface-hover cursor-pointer transition-colors"
                      >
                        <Pencil className="w-3.5 h-3.5" />
                      </button>
                      <div className="flex-1" />
                      <button
                        type="button"
                        title="移除项目（不删除本机文件）"
                        onClick={() => {
                          if (
                            !window.confirm(
                              `移除项目「${proj.name}」？只会从列表移除，不会删除本机文件夹。`
                            )
                          ) {
                            return
                          }
                          onDeleteProject(proj.id)
                        }}
                        className="p-1.5 rounded text-subtle-ink hover:text-rose-600 hover:bg-rose-50 cursor-pointer transition-colors"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                  {isExpanded && (
                    <div className="border-t border-line px-3 py-2 bg-surface-muted/60 rounded-b-card">
                      <div className="text-xs font-semibold text-muted-ink mb-1.5">最近交付物</div>
                      {!rows ? (
                        <div className="text-xs text-subtle-ink py-1">加载中…</div>
                      ) : rows.length === 0 ? (
                        <div className="text-xs text-subtle-ink py-1">该项目还没有交付物</div>
                      ) : (
                        <div className="space-y-0.5 max-h-40 overflow-y-auto">
                          {rows.map((row) => {
                            const Icon = GROUP_ICON[row.group]
                            return (
                              <button
                                key={row.path}
                                type="button"
                                onClick={() => onOpenFile(row.path, row.name)}
                                title={row.path}
                                className="w-full flex items-center gap-1.5 px-1.5 py-1 rounded text-xs text-secondary-ink hover:bg-surface hover:text-ink cursor-pointer"
                              >
                                <Icon className="w-3.5 h-3.5 shrink-0 text-muted-ink" />
                                <span className="truncate flex-1 text-left">{row.name}</span>
                                <span className="text-subtle-ink shrink-0">{formatBytes(row.size)}</span>
                              </button>
                            )
                          })}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        )}
      </div>
    </div>
  )
}
