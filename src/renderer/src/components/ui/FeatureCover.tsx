import React, { useState } from 'react'
import type { FeatureCatalogCover } from '../../features/taskForm/compose'

// 只有真正放进 assets/covers/ 的图片才会被打包。缺图时不渲染封面，
// 避免 43 张功能卡先撑出 16:10 再因为 404 塌陷。
const COVER_URLS = import.meta.glob('../../assets/covers/*.{png,jpg,jpeg,webp,avif}', {
  eager: true,
  query: '?url',
  import: 'default'
}) as Record<string, string>

function coverUrl(name?: string | null): string | null {
  if (!name) return null
  return COVER_URLS[`../../assets/covers/${name}`] ?? null
}

/**
 * 43 项功能卡片封面组件：
 * - 支持单图（single）与前后对比（compare，悬停切换原图/成图）；
 * - 图片未放入 assets/covers/ 时整块不渲染，不占位也不显示裂图。
 */
export const FeatureCover: React.FC<{
  cover?: FeatureCatalogCover
  alt: string
}> = ({ cover, alt }) => {
  const [failed, setFailed] = useState(false)
  const [showInput, setShowInput] = useState(false)

  if (!cover) return null
  const primarySrc = coverUrl(cover.kind === 'compare' ? cover.generated : cover.single)
  if (!primarySrc || failed) return null
  const inputSrc = cover.kind === 'compare' ? coverUrl(cover.input) : null

  return (
    <div
      onMouseEnter={() => {
        if (inputSrc) setShowInput(true)
      }}
      onMouseLeave={() => setShowInput(false)}
      className="relative w-full aspect-[16/10] rounded-control overflow-hidden bg-surface-muted border border-line mb-1"
    >
      <img
        src={showInput && inputSrc ? inputSrc : primarySrc}
        alt={alt}
        loading="lazy"
        onError={() => setFailed(true)}
        className="w-full h-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
      />
      {inputSrc && (
        <span className="absolute bottom-1.5 right-1.5 px-1.5 py-0.5 rounded bg-black/60 text-white text-[10px] font-medium backdrop-blur-[2px]">
          {showInput ? '原图' : '成图 · 悬停对比'}
        </span>
      )}
    </div>
  )
}
