import React, { useCallback, useEffect, useRef, useState } from 'react'
import { Eye, Image as ImageIcon, ImagePlus, LayoutGrid, LoaderCircle, Search, Sparkles } from 'lucide-react'
import clsx from 'clsx'
import type { AgentAttachment, InspirationHit } from '@shared/protocol'
import { useWorkspaceStore } from '../store/useWorkspaceStore'
import { Button } from './ui/Button'
import { Badge } from './ui/Badge'
import { EmptyState } from './ui/EmptyState'

const PREVIEWABLE_3D_EXTS = new Set([
  'skp', '3dm', 'glb', 'gltf', 'fbx', 'obj', 'dae', '3ds', 'stl', 'ply', 'blend'
])

function isInspirationImagePath(p?: string): p is string {
  return Boolean(p && /\.(png|jpe?g|webp|gif|bmp)$/i.test(p))
}

function isPreviewable3DPath(p?: string): p is string {
  const m = p && /\.([a-z0-9]+)$/i.exec(p)
  return Boolean(m && PREVIEWABLE_3D_EXTS.has(m[1].toLowerCase()))
}

function isDirectoryPath(p?: string): boolean {
  return Boolean(p && !/\.[a-z0-9]+$/i.test(p))
}

async function openExternally(p: string): Promise<void> {
  try {
    const err = await window.designAgent.shell.openPath(p)
    if (err) await window.designAgent.shell.showItemInFolder(p)
  } catch {
    await window.designAgent.shell.showItemInFolder(p).catch(() => undefined)
  }
}

function firstMaterialImage(h: InspirationHit): string | undefined {
  if (!h.channels) return undefined
  for (const p of Object.values(h.channels)) if (isInspirationImagePath(p)) return p
  return undefined
}

export const InspirationThumb: React.FC<{
  path: string
  title: string
  onClick?: () => void
  className?: string
}> = ({ path, title, onClick, className = 'w-full h-36' }) => {
  const [src, setSrc] = useState<string | null>(null)
  useEffect(() => {
    let cancelled = false
    setSrc(null)
    window.designAgent.files
      .readThumb(path)
      .then((res) => {
        if (!cancelled && res.ok && res.dataUrl) setSrc(res.dataUrl)
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [path])

  return (
    <button
      type="button"
      onClick={onClick}
      className={clsx(
        'relative rounded-xl overflow-hidden bg-surface-hover border border-line/70 flex items-center justify-center cursor-pointer',
        className
      )}
    >
      {src ? (
        <img src={src} alt={title} loading="lazy" className="w-full h-full object-cover" />
      ) : (
        <ImageIcon className="w-5 h-5 text-subtle-ink" />
      )}
    </button>
  )
}

export const InspirationGallery: React.FC<{
  onPreview: (path: string, title: string) => void
  onAttachToNewTask: (attachment: AgentAttachment) => void
}> = ({ onPreview, onAttachToNewTask }) => {
  const [query, setQuery] = useState('')
  const [kind, setKind] = useState<'all' | 'recipe' | 'asset'>('all')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [vectorUsed, setVectorUsed] = useState(false)
  const [imageUsed, setImageUsed] = useState(false)
  const [imagePath, setImagePath] = useState<string | null>(null)
  const [imageName, setImageName] = useState('')
  const [total, setTotal] = useState(0)
  const [hits, setHits] = useState<InspirationHit[]>([])
  const requestIdRef = useRef(0)
  const mountedRef = useRef(true)
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const runSearch = useCallback(
    async (q: string, k: 'all' | 'recipe' | 'asset', refImage?: string | null) => {
      const requestId = ++requestIdRef.current
      setLoading(true)
      setError(null)
      try {
        const res = await window.designAgent.models.searchInspiration({
          query: q,
          ...(refImage ? { imagePath: refImage } : {}),
          kind: k === 'all' ? undefined : k,
          limit: 24
        })
        if (!mountedRef.current || requestId !== requestIdRef.current) return
        if (!res.ok) {
          setError(res.error ?? '检索失败')
          setHits([])
          setTotal(0)
          setVectorUsed(false)
          setImageUsed(false)
        } else {
          setHits(res.hits)
          setTotal(res.total)
          setVectorUsed(res.vectorUsed)
          setImageUsed(res.imageUsed)
        }
      } catch (err) {
        if (!mountedRef.current || requestId !== requestIdRef.current) return
        setError(err instanceof Error ? err.message : String(err))
      } finally {
        if (mountedRef.current && requestId === requestIdRef.current) setLoading(false)
      }
    },
    []
  )

  const pickReferenceImage = async (): Promise<void> => {
    try {
      const picked = await window.designAgent.agent.pickFiles()
      const img = picked.find((file) => /\.(png|jpe?g|webp|gif|bmp)$/i.test(file.path))
      if (!img) return
      setImagePath(img.path)
      setImageName(img.name)
      await runSearch(query, kind, img.path)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  const clearReferenceImage = (): void => {
    setImagePath(null)
    setImageName('')
    void runSearch(query, kind, null)
  }

  useEffect(() => {
    void runSearch(query, kind, imagePath)
    // 切换分类时保留当前 query 与参考图，不做清空
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kind, runSearch])

  const sendToCanvas = (path: string, name: string): void => {
    const store = useWorkspaceStore.getState()
    store.setPendingCanvasAsset({ path, name, kind: 'image' })
    store.setActiveView('canvas')
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div className="flex items-center gap-1.5">
          {(
            [
              { id: 'all', label: '全部灵感/素材' },
              { id: 'recipe', label: '参考图与配方' },
              { id: 'asset', label: '模型/贴图素材' }
            ] as const
          ).map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setKind(t.id)}
              className={clsx(
                'px-3 py-1.5 rounded-full text-xs border cursor-pointer transition-colors',
                kind === t.id
                  ? 'bg-brand text-white border-brand font-medium'
                  : 'bg-surface text-secondary-ink border-line hover:border-brand-border hover:text-brand'
              )}
            >
              {t.label}
            </button>
          ))}
        </div>
        <form
          className="flex items-center gap-1.5"
          onSubmit={(e) => {
            e.preventDefault()
            void runSearch(query, kind, imagePath)
          }}
        >
          <div className="relative w-64">
            <Search className="w-3.5 h-3.5 text-muted-ink absolute left-3 top-2" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="语义/关键词搜图（如：极简木质茶室）"
              className="w-full pl-8 pr-3 py-1.5 rounded-full border border-line bg-surface text-xs text-ink placeholder:text-subtle-ink outline-none focus:border-brand"
            />
          </div>
          <Button type="submit" variant="secondary" size="sm" disabled={loading}>
            {loading ? <LoaderCircle className="w-3.5 h-3.5 animate-spin" /> : '检索'}
          </Button>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            disabled={loading}
            onClick={() => void pickReferenceImage()}
            title="选一张参考图，按视觉相似度检索灵感库"
          >
            <ImagePlus className="w-3.5 h-3.5" />
            <span>以图搜图</span>
          </Button>
        </form>
      </div>

      {imagePath && (
        <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-violet-50 border border-violet-200 text-xs text-violet-800">
          <ImagePlus className="w-3 h-3 shrink-0" />
          <span className="truncate max-w-72">参考图：{imageName || imagePath}</span>
          <button
            type="button"
            onClick={clearReferenceImage}
            title="清除参考图，回到文本检索"
            className="text-violet-500 hover:text-violet-900 cursor-pointer"
          >
            ×
          </button>
        </div>
      )}

      {!error && (
        <div className="text-xs text-muted-ink">
          共命中 {total} 条
          {imageUsed
            ? ' · 已按参考图相似度排序'
            : vectorUsed
              ? ' · 已启用 CLIP 语义排序'
              : ' · 关键词排序（支持输入中文描述做语义召回）'}
        </div>
      )}

      {error ? (
        <EmptyState icon={<Sparkles className="w-5 h-5" />} title="灵感/素材库未就绪" description={error} />
      ) : hits.length === 0 ? (
        <EmptyState icon={<Search className="w-5 h-5" />} title="未检索到匹配灵感" description="请尝试更换描述词、建筑风格或材料关键词。" />
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5">
          {hits.map((h) => {
            const imgPath = isInspirationImagePath(h.filePath)
              ? h.filePath
              : firstMaterialImage(h)
            const previewPath = imgPath ?? (isPreviewable3DPath(h.filePath) ? h.filePath : undefined)
            const externalPath = h.filePath && !previewPath ? h.filePath : undefined
            const attachPath =
              isInspirationImagePath(h.filePath) || isInspirationImagePath(firstMaterialImage(h))
              ? imgPath
              : undefined
            return (
              <div key={h.id} className="rounded-card da-card-surface p-3.5 flex flex-col gap-2.5 min-w-0">
                {imgPath ? (
                  <InspirationThumb path={imgPath} title={h.title} onClick={() => onPreview(previewPath!, h.title)} />
                ) : (
                  <div className="w-full h-24 rounded-xl bg-surface-muted border border-line/80 px-3 flex items-center justify-between text-xs text-muted-ink">
                    <span>{h.kind === 'recipe' ? '配方记录' : '3D/材质素材'}</span>
                    <Badge tone="neutral">{h.source}</Badge>
                  </div>
                )}
                <div className="min-w-0 space-y-1">
                  <div className="text-[13px] font-semibold text-ink truncate" title={h.title}>
                    {h.title}
                  </div>
                  {(h.style || h.buildingType) && (
                    <div className="text-xs text-violet-700">{[h.style, h.buildingType].filter(Boolean).join(' / ')}</div>
                  )}
                  {h.filePath && (
                    <div className="text-xs text-muted-ink font-mono truncate" title={h.filePath}>
                      {h.filePath}
                    </div>
                  )}
                </div>
                {h.filePath && (
                  <div className="flex items-center gap-1.5 pt-2 mt-auto border-t border-line/70 flex-wrap">
                    {previewPath ? (
                      <Button variant="secondary" size="xs" onClick={() => onPreview(previewPath, h.title)}>
                        <Eye className="w-3 h-3" />
                        <span>{imgPath ? (isInspirationImagePath(h.filePath) ? '预览' : '预览贴图') : '预览模型'}</span>
                      </Button>
                    ) : externalPath ? (
                      <Button variant="secondary" size="xs" onClick={() => void openExternally(externalPath)}>
                        <Eye className="w-3 h-3" />
                        <span>{isDirectoryPath(externalPath) ? '打开目录' : '外部打开'}</span>
                      </Button>
                    ) : null}
                    {attachPath && (
                      <Button
                        variant="secondary"
                        size="xs"
                        onClick={() =>
                          onAttachToNewTask({
                            path: attachPath,
                            name: h.title,
                            kind: 'image'
                          })
                        }
                      >
                        <Sparkles className="w-3 h-3" />
                        <span>设为参考</span>
                      </Button>
                    )}
                    {imgPath && (
                      <Button variant="secondary" size="xs" onClick={() => sendToCanvas(imgPath, h.title)}>
                        <LayoutGrid className="w-3 h-3" />
                        <span>发到画布</span>
                      </Button>
                    )}
                  </div>
                )}
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
