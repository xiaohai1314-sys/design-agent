import React, { useCallback, useEffect, useMemo, useState } from 'react'
import { ImagePlus, MessageSquarePlus, RefreshCw, Search, X } from 'lucide-react'
import type { LocalLibraryEntry } from '@shared/ipc'
import { createNodeFromPath, nextZ } from './canvasModel'

export interface CanvasAssetPanelProps {
  onClose: () => void
  /** 当前视口中心对应的世界坐标（新节点落在这里） */
  getCenterWorld: () => { x: number; y: number }
  nodesRef: { current: import('./canvasModel').CanvasNode[] }
  applyGraph: (nextNodes: import('./canvasModel').CanvasNode[]) => void
  pushHistory: () => void
  setSelection: React.Dispatch<React.SetStateAction<Set<string>>>
  onOpenPreview: (path: string, title: string) => void
  onSendToComposer: (items: import('@shared/protocol').AgentAttachment[]) => void
  setNotice: React.Dispatch<React.SetStateAction<string | null>>
}

const AssetThumb: React.FC<{ path: string; name: string }> = ({ path, name }) => {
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
        if (res.ok && res.dataUrl) setSrc(res.dataUrl)
        else setFailed(true)
      })
      .catch(() => {
        if (!cancelled) setFailed(true)
      })
    return () => {
      cancelled = true
    }
  }, [path])
  if (failed) {
    return (
      <div className="w-full h-full flex items-center justify-center text-[10px] text-subtle-ink">
        无法预览
      </div>
    )
  }
  if (!src) {
    return <div className="w-full h-full animate-pulse bg-surface-hover" aria-label={`加载 ${name}`} />
  }
  return <img src={src} alt={name} loading="lazy" className="w-full h-full object-cover" />
}

/**
 * 画布素材面板（体验第三批）：把本地素材库里的图片直接拖/点到画布上，
 * 或一键发到对话作为参考图。数据复用 files.listLibrary，不复制文件。
 */
export const CanvasAssetPanel: React.FC<CanvasAssetPanelProps> = ({
  onClose,
  getCenterWorld,
  nodesRef,
  applyGraph,
  pushHistory,
  setSelection,
  onOpenPreview,
  onSendToComposer,
  setNotice
}) => {
  const [items, setItems] = useState<LocalLibraryEntry[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [query, setQuery] = useState('')

  const load = useCallback(async (): Promise<void> => {
    setLoading(true)
    setError(null)
    try {
      const snapshot = await window.designAgent.files.listLibrary()
      setItems(snapshot.items.filter((it) => it.group === 'image'))
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    const list = q ? items.filter((it) => it.name.toLowerCase().includes(q)) : items
    return [...list].sort((a, b) => b.updatedAt - a.updatedAt)
  }, [items, query])

  const addToCanvas = (entry: LocalLibraryEntry): void => {
    const center = getCenterWorld()
    const existing = nodesRef.current
    const offset = (existing.length % 6) * 26
    const node = createNodeFromPath(
      entry.path,
      entry.name,
      Math.round(center.x - 140 + offset),
      Math.round(center.y - 100 + offset),
      nextZ(existing)
    )
    pushHistory()
    applyGraph([...existing, node])
    setSelection(new Set([node.id]))
    setNotice(`已从素材面板添加「${entry.name}」`)
  }

  const sendToChat = (entry: LocalLibraryEntry): void => {
    onSendToComposer([{ path: entry.path, name: entry.name, kind: 'image' }])
  }

  return (
    <div
      onPointerDown={(e) => e.stopPropagation()}
      className="absolute top-12 right-3 bottom-36 z-30 w-72 max-w-[calc(100%-24px)] flex flex-col rounded-card border border-line bg-surface/95 shadow-modal backdrop-blur"
    >
      <div className="flex items-center gap-2 px-3 py-2 border-b border-line shrink-0">
        <span className="text-xs font-semibold text-ink flex-1">素材面板</span>
        <span className="text-[11px] text-muted-ink tabular-nums">{filtered.length} 张</span>
        <button
          type="button"
          onClick={() => void load()}
          title="刷新素材库"
          className="p-1 rounded-control text-muted-ink hover:text-ink hover:bg-surface-hover cursor-pointer"
        >
          <RefreshCw className={loading ? 'w-3.5 h-3.5 animate-spin' : 'w-3.5 h-3.5'} />
        </button>
        <button
          type="button"
          onClick={onClose}
          title="关闭素材面板"
          className="p-1 rounded-control text-muted-ink hover:text-ink hover:bg-surface-hover cursor-pointer"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>

      <div className="px-3 py-2 border-b border-line shrink-0">
        <div className="flex items-center gap-1.5 rounded-control border border-line bg-surface px-2 py-1">
          <Search className="w-3.5 h-3.5 text-subtle-ink shrink-0" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索素材文件名…"
            className="flex-1 min-w-0 bg-transparent text-xs text-ink outline-none placeholder:text-subtle-ink"
          />
        </div>
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto p-3">
        {error && <div className="text-xs text-rose-600 break-all">读取素材库失败：{error}</div>}
        {!error && loading && items.length === 0 && (
          <div className="text-xs text-muted-ink text-center py-6">正在读取素材库…</div>
        )}
        {!error && !loading && filtered.length === 0 && (
          <div className="text-xs text-muted-ink text-center py-6 leading-relaxed">
            {items.length === 0
              ? '素材库还没有图片。可在「资料库」中添加素材文件夹，或先把交付图导入画布。'
              : '没有匹配的素材。'}
          </div>
        )}
        <div className="grid grid-cols-2 gap-2">
          {filtered.map((entry) => (
            <div
              key={entry.path}
              className="group relative rounded-control border border-line bg-surface overflow-hidden"
            >
              <button
                type="button"
                onClick={() => onOpenPreview(entry.path, entry.name)}
                onDoubleClick={() => addToCanvas(entry)}
                title={`${entry.name}\n单击预览 · 双击加入画布`}
                className="block w-full aspect-square bg-surface-hover cursor-pointer"
              >
                <AssetThumb path={entry.path} name={entry.name} />
              </button>
              <div className="px-1.5 py-1">
                <div className="text-[11px] text-ink truncate" title={entry.name}>
                  {entry.name}
                </div>
                <div className="mt-1 flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => addToCanvas(entry)}
                    title="加入画布"
                    className="flex-1 inline-flex items-center justify-center gap-1 rounded-chip bg-brand-soft text-brand-deep text-[10px] px-1 py-0.5 hover:bg-brand-soft-hover cursor-pointer"
                  >
                    <ImagePlus className="w-3 h-3" />
                    入画布
                  </button>
                  <button
                    type="button"
                    onClick={() => sendToChat(entry)}
                    title="发送到对话作为参考图"
                    className="flex-1 inline-flex items-center justify-center gap-1 rounded-chip bg-surface-hover text-secondary-ink text-[10px] px-1 py-0.5 hover:bg-line cursor-pointer"
                  >
                    <MessageSquarePlus className="w-3 h-3" />
                    发对话
                  </button>
                </div>
              </div>
            </div>
          ))}
        </div>
      </div>

      <div className="px-3 py-2 border-t border-line text-[11px] text-muted-ink leading-snug shrink-0">
        素材来自本地资料库，不复制文件；双击缩略图可直接加入画布。
      </div>
    </div>
  )
}
