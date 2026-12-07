import React, { useCallback, useEffect, useMemo, useState } from 'react'
import {
  Box,
  Eye,
  FileSpreadsheet,
  FileText,
  FolderOpen,
  FolderPlus,
  Image as ImageIcon,
  Layers,
  LayoutGrid,
  Presentation,
  RefreshCw,
  Search,
  Sparkles,
  X
} from 'lucide-react'
import clsx from 'clsx'
import type { LocalLibraryEntry, LocalLibrarySnapshot, RecentFileEntry } from '@shared/ipc'
import type { AgentAttachment, Deliverable } from '@shared/protocol'
import { useWorkspaceStore, type ThreadSlice } from '../store/useWorkspaceStore'
import { EmptyState } from './ui/EmptyState'
import { Button } from './ui/Button'
import { Badge } from './ui/Badge'
import { InspirationGallery } from './InspirationGallery'

const EMPTY_SLICES: Record<string, ThreadSlice> = {}

interface LocalLibraryViewProps {
  /** 资料库页当前是否可见；不可见时不订阅 slices，避免随流式 token 空转重渲染 */
  active?: boolean
  recentFiles: RecentFileEntry[]
  onPreview: (path: string, title: string) => void
  onAttachToNewTask: (attachment: AgentAttachment) => void
}

function classifyLibraryFile(filePath: string, kindHint?: string): 'image' | 'cad3d' | 'doc' {
  const lower = filePath.toLowerCase()
  if (kindHint === 'image' || /\.(png|jpe?g|webp|gif|bmp|svg)$/i.test(lower)) return 'image'
  if (/\.(dwg|dxf|skp|3dm|glb|gltf|obj|fbx|stl|ply|dae|3ds|blend|max)$/i.test(lower)) return 'cad3d'
  return 'doc'
}

function formatBytes(bytes?: number): string {
  if (!bytes || bytes <= 0) return ''
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

function formatDateLabel(ts?: number): string {
  if (!ts) return ''
  const d = new Date(ts)
  const mm = String(d.getMonth() + 1).padStart(2, '0')
  const dd = String(d.getDate()).padStart(2, '0')
  const hh = String(d.getHours()).padStart(2, '0')
  const min = String(d.getMinutes()).padStart(2, '0')
  return `${mm}-${dd} ${hh}:${min}`
}

const LibraryImageThumb: React.FC<{
  path: string
  name: string
  onClick: () => void
}> = ({ path, name, onClick }) => {
  const [src, setSrc] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    let cancelled = false
    setSrc(null)
    setFailed(false)
    window.designAgent.files
      .readThumb(path)
      .then((res) => {
        if (cancelled) return
        if (res.ok && res.dataUrl) {
          setSrc(res.dataUrl)
        } else {
          setFailed(true)
        }
      })
      .catch(() => {
        if (!cancelled) setFailed(true)
      })
    return () => {
      cancelled = true
    }
  }, [path])

  return (
    <button
      type="button"
      onClick={onClick}
      title={`点击预览：${name}`}
      className="relative w-full h-36 rounded-xl overflow-hidden bg-surface-hover border border-line/70 flex items-center justify-center group cursor-pointer"
    >
      {src ? (
        <>
          <img
            src={src}
            alt={name}
            loading="lazy"
            className="w-full h-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
          />
          <span className="absolute inset-0 bg-black/0 group-hover:bg-black/15 transition-colors flex items-center justify-center opacity-0 group-hover:opacity-100">
            <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-surface/95 text-ink text-xs font-medium shadow-sm">
              <Eye className="w-3 h-3" />
              <span>查看大图</span>
            </span>
          </span>
        </>
      ) : (
        <div className="flex flex-col items-center gap-1.5 text-subtle-ink">
          <ImageIcon className="w-6 h-6" />
          <span className="text-xs">{failed ? '无法生成缩略图' : '正在加载效果图…'}</span>
        </div>
      )}
    </button>
  )
}

export const LocalLibraryView: React.FC<LocalLibraryViewProps> = ({
  active = false,
  recentFiles,
  onPreview,
  onAttachToNewTask
}) => {
  // 仅在可见时订阅 slices：隐藏时返回稳定空对象，避免随流式 token 空转重渲染
  const slices = useWorkspaceStore((s) => (active ? s.slices : EMPTY_SLICES))
  const [section, setSection] = useState<'workspace' | 'inspiration'>('workspace')
  const [filter, setFilter] = useState<'all' | 'image' | 'cad3d' | 'doc'>('all')
  const [query, setQuery] = useState('')
  const [snapshot, setSnapshot] = useState<LocalLibrarySnapshot | null>(null)
  const [loading, setLoading] = useState(false)

  const refreshLibrary = useCallback(async () => {
    setLoading(true)
    try {
      const next = await window.designAgent.files.listLibrary()
      setSnapshot(next)
    } catch {
      // ignore fallback to props
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void refreshLibrary()
  }, [refreshLibrary, recentFiles])

  const handleAddFolder = async (): Promise<void> => {
    const picked = await window.designAgent.agent.pickFolder('library')
    if (!picked) return
    setLoading(true)
    try {
      const next = await window.designAgent.files.addLibraryFolder(picked)
      setSnapshot(next)
    } finally {
      setLoading(false)
    }
  }

  const handleRemoveFolder = async (folderPath: string): Promise<void> => {
    setLoading(true)
    try {
      const next = await window.designAgent.files.removeLibraryFolder(folderPath)
      setSnapshot(next)
    } finally {
      setLoading(false)
    }
  }

  const items = useMemo(() => {
    const byPath = new Map<string, LocalLibraryEntry>()
    const rank: Record<LocalLibraryEntry['sourceLabel'], number> = {
      'AI 交付成果': 3,
      '近期使用文件': 2,
      '工作区成果': 1
    }

    const mergeItem = (entry: LocalLibraryEntry): void => {
      if (!entry.path) return
      const key = entry.path.replace(/\//g, '\\').toLowerCase()
      const prev = byPath.get(key)
      if (!prev || rank[entry.sourceLabel] > rank[prev.sourceLabel]) {
        byPath.set(key, {
          ...entry,
          updatedAt: Math.max(entry.updatedAt || 0, prev?.updatedAt || 0)
        })
      }
    }

    for (const it of snapshot?.items ?? []) {
      mergeItem(it)
    }

    for (const slice of Object.values(slices)) {
      for (const turn of slice.turns) {
        if (turn.role !== 'assistant') continue
        for (const d of (turn.deliverables ?? []) as Deliverable[]) {
          if (!d.path) continue
          mergeItem({
            path: d.path,
            name: d.title || d.path.split(/[\\/]/).pop() || d.path,
            group: classifyLibraryFile(d.path, d.kind),
            sourceLabel: 'AI 交付成果',
            size: d.size ?? 0,
            updatedAt: turn.createdAt ?? 0
          })
        }
      }
    }

    for (const rf of recentFiles) {
      if (!rf.path) continue
      mergeItem({
        path: rf.path,
        name: rf.name,
        group: classifyLibraryFile(rf.path, rf.kind),
        sourceLabel: '近期使用文件',
        size: rf.size ?? 0,
        updatedAt: rf.lastUsedAt ?? 0
      })
    }

    return [...byPath.values()].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
  }, [snapshot, slices, recentFiles])

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    return items.filter((it) => {
      if (filter !== 'all' && it.group !== filter) return false
      if (!q) return true
      return it.name.toLowerCase().includes(q) || it.path.toLowerCase().includes(q)
    })
  }, [items, filter, query])

  const counts = useMemo(
    () => ({
      all: items.length,
      image: items.filter((i) => i.group === 'image').length,
      cad3d: items.filter((i) => i.group === 'cad3d').length,
      doc: items.filter((i) => i.group === 'doc').length
    }),
    [items]
  )

  return (
    <div className="flex-1 overflow-y-auto px-6 py-6 bg-canvas">
      <div className="max-w-6xl mx-auto space-y-4">
        <div className="flex items-start justify-between gap-4 flex-wrap">
          <div className="space-y-2">
            <h1 className="text-[20px] font-semibold tracking-tight text-ink">本地资料库</h1>
            <div className="inline-flex rounded-full border border-line bg-surface p-0.5 text-xs">
              <button
                type="button"
                onClick={() => setSection('workspace')}
                className={clsx(
                  'px-3 py-1 rounded-full cursor-pointer transition-colors',
                  section === 'workspace' ? 'bg-brand text-white font-medium' : 'text-secondary-ink hover:text-ink'
                )}
              >
                工作区资料
              </button>
              <button
                type="button"
                onClick={() => setSection('inspiration')}
                className={clsx(
                  'px-3 py-1 rounded-full cursor-pointer transition-colors',
                  section === 'inspiration' ? 'bg-brand text-white font-medium' : 'text-secondary-ink hover:text-ink'
                )}
              >
                灵感 / 语义图库
              </button>
            </div>
          </div>

          {section === 'workspace' && (
          <div className="flex items-center gap-2 shrink-0">
            <Button
              variant="secondary"
              size="sm"
              onClick={() => void handleAddFolder()}
              className="border-brand-border bg-brand-soft text-brand hover:bg-brand-soft-hover whitespace-nowrap"
            >
              <FolderPlus className="w-3.5 h-3.5" />
              <span>添加本地目录</span>
            </Button>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => void refreshLibrary()}
              disabled={loading}
              className="whitespace-nowrap"
            >
              <RefreshCw className={clsx('w-3.5 h-3.5', loading && 'animate-spin')} />
              <span>刷新</span>
            </Button>
          </div>
          )}
        </div>

        {section === 'inspiration' ? (
          <InspirationGallery onPreview={onPreview} onAttachToNewTask={onAttachToNewTask} />
        ) : (
        <>

        <div className="flex items-center justify-between gap-3 flex-wrap">
          <div className="flex items-center gap-1.5 flex-wrap">
            {(
              [
                { id: 'all', label: '全部资料' },
                { id: 'image', label: '渲染效果图' },
                { id: 'cad3d', label: 'CAD 与三维模型' },
                { id: 'doc', label: 'PPT 与设计文档' }
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setFilter(tab.id)}
                className={clsx(
                  'inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs border transition-colors cursor-pointer whitespace-nowrap',
                  filter === tab.id
                    ? 'bg-brand text-white border-brand font-medium shadow-2xs'
                    : 'bg-surface text-secondary-ink border-line hover:border-brand-border hover:text-brand'
                )}
              >
                <span>{tab.label}</span>
                <span
                  className={clsx(
                    'text-xs tabular-nums',
                    filter === tab.id ? 'text-white/80' : 'text-muted-ink'
                  )}
                >
                  {counts[tab.id]}
                </span>
              </button>
            ))}
          </div>

          <div className="relative w-56">
            <Search className="w-3.5 h-3.5 text-muted-ink absolute left-3 top-2" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索文件名或路径…"
              className="w-full pl-8 pr-3 py-1.5 rounded-full border border-line bg-surface text-xs text-ink placeholder:text-subtle-ink outline-none focus:border-brand transition-colors"
            />
          </div>
        </div>

        {(snapshot?.folders.length ?? 0) > 0 && (
          <div className="flex items-center gap-1.5 flex-wrap text-xs text-muted-ink">
            <span>已挂载目录：</span>
            {snapshot!.folders.map((folder) => (
              <span
                key={folder}
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-surface border border-line text-secondary-ink font-mono text-xs"
                title={folder}
              >
                <span className="max-w-[240px] truncate">{folder}</span>
                <button
                  type="button"
                  onClick={() => void handleRemoveFolder(folder)}
                  title="移除目录"
                  className="text-muted-ink hover:text-rose-600 cursor-pointer"
                >
                  <X className="w-3 h-3" />
                </button>
              </span>
            ))}
          </div>
        )}

        {filtered.length === 0 ? (
          <EmptyState
            icon={<FolderOpen className="w-5 h-5" />}
            title={items.length === 0 ? '当前暂无本地资料' : '未找到匹配的资料'}
            description={
              items.length === 0
                ? '在对话中生成效果图、PPT 或导入图纸，或点击下方添加本地项目目录即可在这里浏览与引用。'
                : '请尝试更换搜索关键词或切换顶部分类筛选。'
            }
            action={
              items.length === 0 ? (
                <button
                  type="button"
                  onClick={() => void handleAddFolder()}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-brand text-white text-xs font-medium hover:bg-brand-hover cursor-pointer transition-colors"
                >
                  <FolderPlus className="w-3.5 h-3.5" />
                  <span>添加本地目录</span>
                </button>
              ) : undefined
            }
          />
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5">
            {filtered.map((item) => {
              const lower = item.name.toLowerCase()
              const ext = (item.name.split('.').pop() || '').toUpperCase()
              const Icon =
                item.group === 'image'
                  ? ImageIcon
                  : item.group === 'cad3d'
                    ? Box
                    : lower.endsWith('.pptx') || lower.endsWith('.potx')
                      ? Presentation
                      : lower.endsWith('.xlsx') || lower.endsWith('.xls') || lower.endsWith('.xlsm')
                        ? FileSpreadsheet
                        : FileText
              const sizeStr = formatBytes(item.size)
              const timeStr = formatDateLabel(item.updatedAt)

              return (
                <div
                  key={item.path}
                  className="rounded-card da-card-surface p-3.5 flex flex-col gap-2.5 min-w-0"
                >
                  {item.group === 'image' ? (
                    <LibraryImageThumb
                      path={item.path}
                      name={item.name}
                      onClick={() => onPreview(item.path, item.name)}
                    />
                  ) : (
                    <button
                      type="button"
                      onClick={() => onPreview(item.path, item.name)}
                      className="w-full h-24 rounded-xl bg-surface-muted border border-line/80 px-3 flex items-center justify-between gap-2 hover:bg-surface-hover transition-colors cursor-pointer"
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <div className="w-10 h-10 rounded-xl bg-surface border border-line flex items-center justify-center shrink-0 text-brand shadow-2xs">
                          <Icon className="w-5 h-5" />
                        </div>
                        <div className="text-left min-w-0">
                          <div className="text-xs font-semibold text-ink">
                            {ext || 'FILE'}
                          </div>
                          <div className="text-xs text-muted-ink">
                            {[sizeStr, timeStr].filter(Boolean).join(' · ') || '点击预览'}
                          </div>
                        </div>
                      </div>
                      <span className="px-2 py-0.5 rounded bg-surface border border-line text-xs text-secondary-ink whitespace-nowrap shrink-0">
                        {item.sourceLabel}
                      </span>
                    </button>
                  )}

                  <div className="min-w-0 space-y-0.5">
                    <div className="flex items-center justify-between gap-2">
                      <div
                        className="text-[14px] font-semibold text-ink truncate"
                        title={item.name}
                      >
                        {item.name}
                      </div>
                      {item.group === 'image' && (
                        <Badge tone="neutral" className="whitespace-nowrap shrink-0">
                          {item.sourceLabel}
                        </Badge>
                      )}
                    </div>
                    <div className="text-xs text-muted-ink font-mono truncate" title={item.path}>
                      {item.path}
                    </div>
                    {item.group === 'image' && (sizeStr || timeStr) && (
                      <div className="text-xs text-muted-ink">
                        {[ext, sizeStr, timeStr].filter(Boolean).join(' · ')}
                      </div>
                    )}
                  </div>

                  <div className="flex items-center gap-1.5 pt-2 mt-auto border-t border-line/70 flex-wrap">
                    <Button
                      variant="secondary"
                      size="xs"
                      onClick={() => onPreview(item.path, item.name)}
                      className="whitespace-nowrap shrink-0"
                    >
                      <Eye className="w-3 h-3 shrink-0" />
                      <span>预览</span>
                    </Button>
                    <Button
                      variant="secondary"
                      size="xs"
                      onClick={() => void window.designAgent.shell.showItemInFolder(item.path)}
                      className="whitespace-nowrap shrink-0"
                    >
                      <FolderOpen className="w-3 h-3 shrink-0" />
                      <span>位置</span>
                    </Button>
                    <Button
                      variant="secondary"
                      size="xs"
                      onClick={() => {
                        const store = useWorkspaceStore.getState()
                        store.setPendingCanvasAsset({
                          path: item.path,
                          name: item.name,
                          kind: item.group === 'image' ? 'image' : 'file'
                        })
                        store.setActiveView('canvas')
                      }}
                      className="whitespace-nowrap shrink-0"
                    >
                      <LayoutGrid className="w-3 h-3 shrink-0" />
                      <span>发到画布</span>
                    </Button>
                    <Button
                      variant="secondary"
                      size="xs"
                      onClick={() =>
                        onAttachToNewTask({
                          path: item.path,
                          name: item.name,
                          kind: item.group === 'image' ? 'image' : 'file',
                          size: item.size
                        })
                      }
                      className="bg-brand-soft hover:bg-brand-soft-hover border-brand-border text-brand whitespace-nowrap shrink-0 ml-auto"
                    >
                      <Sparkles className="w-3 h-3 shrink-0" />
                      <span>引用</span>
                    </Button>
                  </div>
                </div>
              )
            })}
          </div>
        )}
        </>
        )}
      </div>
    </div>
  )
}

export { Layers }
