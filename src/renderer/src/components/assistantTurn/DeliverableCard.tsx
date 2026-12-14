import React, { useEffect, useState } from 'react'
import {
  ChevronDown,
  FileSpreadsheet,
  FileText,
  Image as ImageIcon,
  Presentation,
  Video,
  X
} from 'lucide-react'
import type { Deliverable } from '@shared/protocol'
import { useWorkspaceStore } from '../../store/useWorkspaceStore'
import type { ReuseImageMeta } from './types'

function formatSize(size?: number): string {
  if (!size || size < 0) return ''
  if (size < 1024) return `${size} B`
  if (size < 1024 * 1024) return `${Math.round(size / 1024)} KB`
  return `${(size / (1024 * 1024)).toFixed(size < 10 * 1024 * 1024 ? 1 : 0)}MB`
}

function splitFileName(name: string): { base: string; ext: string } {
  const dot = name.lastIndexOf('.')
  if (dot <= 0) return { base: name, ext: '' }
  return { base: name.slice(0, dot), ext: name.slice(dot) }
}

function extBadge(name: string): string {
  const m = /\.([a-z0-9]+)$/i.exec(name.trim())
  return m ? m[1].toUpperCase() : 'FILE'
}

const DeliverableIcon: React.FC<{ kind: Deliverable['kind'] }> = ({ kind }) => {
  switch (kind) {
    case 'slides':
      return <Presentation className="w-5 h-5 text-orange-500" />
    case 'spreadsheet':
      return <FileSpreadsheet className="w-5 h-5 text-emerald-600" />
    case 'image':
      return <ImageIcon className="w-5 h-5 text-subtle-ink" />
    case 'video':
      return <Video className="w-5 h-5 text-indigo-500" />
    case 'pdf':
      return <FileText className="w-5 h-5 text-rose-500" />
    default:
      return <FileText className="w-5 h-5 text-brand" />
  }
}

const ImageThumbPreview: React.FC<{ path: string; title: string }> = ({ path, title }) => {
  const [thumbSrc, setThumbSrc] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    window.designAgent.files
      .readPreview(path)
      .then((res) => {
        if (!cancelled && res.kind === 'image' && res.content) {
          setThumbSrc(res.content)
        }
      })
      .catch(() => {
        /* ignore thumbnail read failure; fallback icon renders */
      })
    return () => {
      cancelled = true
    }
  }, [path])

  if (!thumbSrc) {
    return (
      <div className="w-10 h-10 rounded-lg bg-line/70 flex items-center justify-center shrink-0">
        <ImageIcon className="w-4 h-4 text-subtle-ink" />
      </div>
    )
  }

  return (
    <img
      src={thumbSrc}
      alt={title}
      className="w-10 h-10 rounded-lg object-cover shrink-0 bg-line"
    />
  )
}

interface DeliverableCardProps {
  item: Deliverable
  onPreview: (path: string, title: string) => void
  /** 这张图的出图元数据（提示词 + 画幅/种子/负向词/强度 + 渠道） */
  genMeta?: ReuseImageMeta
  /** 「再来一张」：带上出图参数回填输入区 */
  onReuseImage?: (meta: ReuseImageMeta) => void
  /** 兜底：只回填提示词文本 */
  onReusePrompt?: (text: string) => void
}

export const DeliverableCard: React.FC<DeliverableCardProps> = ({
  item,
  onPreview,
  genMeta,
  onReuseImage,
  onReusePrompt
}) => {
  const imagePrompt = genMeta?.prompt
  const [menuOpen, setMenuOpen] = useState(false)
  const [promptOpen, setPromptOpen] = useState(false)
  const [copiedImg, setCopiedImg] = useState(false)
  const { base, ext } = splitFileName(item.title)
  const metaText = [extBadge(item.title), formatSize(item.size)].filter(Boolean).join(' · ')

  const sendToCanvas = (): void => {
    const store = useWorkspaceStore.getState()
    store.setPendingCanvasAsset({ path: item.path, name: item.title, kind: 'image' })
    store.setActiveView('canvas')
  }

  return (
    <div className="min-w-0">
      <div
        onClick={() => onPreview(item.path, item.title)}
        className="relative group flex items-center gap-2.5 rounded-xl bg-surface-muted hover:bg-surface-hover p-3 transition-colors cursor-pointer min-w-0"
      >
      {item.kind === 'image' ? (
        <ImageThumbPreview path={item.path} title={item.title} />
      ) : (
        <div className="w-10 h-10 rounded-lg bg-surface/80 flex items-center justify-center shrink-0">
          <DeliverableIcon kind={item.kind} />
        </div>
      )}

      <div className="min-w-0 flex-1">
        <div
          className="flex items-baseline text-[13px] font-medium text-ink leading-5"
          title={item.title}
        >
          <span className="truncate">{base}</span>
          {ext && <span className="shrink-0 font-semibold">{ext}</span>}
        </div>
        {metaText && (
          <div className="text-xs text-subtle-ink mt-0.5 tabular-nums">{metaText}</div>
        )}
      </div>

      <div className="relative shrink-0" onClick={(e) => e.stopPropagation()}>
        <button
          type="button"
          onClick={() => setMenuOpen(!menuOpen)}
          className="inline-flex items-center gap-1.5 rounded-full border border-line bg-surface px-4 py-1.5 text-xs text-secondary-ink hover:text-ink hover:bg-surface-hover transition-colors cursor-pointer"
        >
          <span>打开</span>
          <ChevronDown className="w-3.5 h-3.5 text-subtle-ink" />
        </button>

        {menuOpen && (
          <>
            <div className="fixed inset-0 z-30" onClick={() => setMenuOpen(false)} />
            <div className="absolute right-0 bottom-10 z-40 w-40 rounded-xl border border-line bg-surface shadow-lg p-1 text-xs space-y-0.5">
              <button
                type="button"
                onClick={() => {
                  setMenuOpen(false)
                  onPreview(item.path, item.title)
                }}
                className="w-full text-left px-2.5 py-1.5 rounded-lg text-secondary-ink hover:bg-surface-hover cursor-pointer"
              >
                预览
              </button>
              <button
                type="button"
                onClick={() => {
                  setMenuOpen(false)
                  void window.designAgent.shell.openPath(item.path)
                }}
                className="w-full text-left px-2.5 py-1.5 rounded-lg text-secondary-ink hover:bg-surface-hover cursor-pointer"
              >
                默认应用打开
              </button>
              <button
                type="button"
                onClick={() => {
                  setMenuOpen(false)
                  void window.designAgent.shell.showItemInFolder(item.path)
                }}
                className="w-full text-left px-2.5 py-1.5 rounded-lg text-secondary-ink hover:bg-surface-hover cursor-pointer"
              >
                打开所在文件夹
              </button>
              {item.kind === 'image' && (
                <button
                  type="button"
                  onClick={async () => {
                    const r = await window.designAgent.clipboard.writeImage(item.path)
                    if (r.ok) {
                      setCopiedImg(true)
                      setTimeout(() => setCopiedImg(false), 1500)
                    }
                    setMenuOpen(false)
                  }}
                  className="w-full text-left px-2.5 py-1.5 rounded-lg text-secondary-ink hover:bg-surface-hover cursor-pointer"
                >
                  {copiedImg ? '已复制图片' : '复制图片'}
                </button>
              )}
              {item.kind === 'image' && (
                <>
                  {imagePrompt && (onReuseImage || onReusePrompt) && (
                    <button
                      type="button"
                      onClick={() => {
                        setMenuOpen(false)
                        if (onReuseImage && genMeta) onReuseImage(genMeta)
                        else onReusePrompt?.(imagePrompt)
                      }}
                      className="w-full text-left px-2.5 py-1.5 rounded-lg text-secondary-ink hover:bg-surface-hover cursor-pointer"
                    >
                      再来一张
                    </button>
                  )}
                  {imagePrompt && (
                    <button
                      type="button"
                      onClick={() => {
                        setMenuOpen(false)
                        setPromptOpen((v) => !v)
                      }}
                      className="w-full text-left px-2.5 py-1.5 rounded-lg text-secondary-ink hover:bg-surface-hover cursor-pointer"
                    >
                      {promptOpen ? '收起提示词' : '查看提示词'}
                    </button>
                  )}
                  {onReusePrompt && (
                    <button
                      type="button"
                      onClick={() => {
                        setMenuOpen(false)
                        // 直接打开局部标注弹窗，不再经模型转一道
                        window.dispatchEvent(
                          new CustomEvent('design-agent:open-image-edit', { detail: { imagePath: item.path } })
                        )
                      }}
                      className="w-full text-left px-2.5 py-1.5 rounded-lg text-secondary-ink hover:bg-surface-hover cursor-pointer"
                    >
                      局部修改
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      setMenuOpen(false)
                      sendToCanvas()
                    }}
                    className="w-full text-left px-2.5 py-1.5 rounded-lg text-secondary-ink hover:bg-surface-hover cursor-pointer"
                  >
                    发送到画布
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setMenuOpen(false)
                      // 直达全景：先让右侧面板显示该图（非全景时错误提示有处可显示），
                      // 再请工作台按 2:1 校验后打开全景，避免普通图片被硬撑成球面
                      onPreview?.(item.path, item.title)
                      window.dispatchEvent(
                        new CustomEvent('design-agent:open-panorama', { detail: { path: item.path } })
                      )
                    }}
                    className="w-full text-left px-2.5 py-1.5 rounded-lg text-secondary-ink hover:bg-surface-hover cursor-pointer"
                  >
                    全景查看
                  </button>
                </>
              )}
              <button
                type="button"
                onClick={() => {
                  setMenuOpen(false)
                  void window.designAgent.files.saveAs(item.path)
                }}
                className="w-full text-left px-2.5 py-1.5 rounded-lg text-secondary-ink hover:bg-surface-hover cursor-pointer"
              >
                另存为
              </button>
            </div>
          </>
        )}
      </div>
      </div>
      {promptOpen && imagePrompt && (
        <div className="mt-1.5 rounded-lg border border-line bg-surface p-2 text-xs text-muted-ink whitespace-pre-wrap">
          <div className="mb-1 flex items-center justify-between gap-2">
            <span className="font-medium text-secondary-ink">当时的生图提示词</span>
            <button
              type="button"
              onClick={() => setPromptOpen(false)}
              title="关闭提示词"
              aria-label="关闭提示词"
              className="-mr-0.5 -mt-0.5 p-0.5 rounded text-subtle-ink hover:text-ink hover:bg-surface-hover cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
          {imagePrompt}
        </div>
      )}
    </div>
  )
}
