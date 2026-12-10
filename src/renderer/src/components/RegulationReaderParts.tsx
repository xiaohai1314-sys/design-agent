import React, { useState } from 'react'
import clsx from 'clsx'
import type { RegulationChunk } from '@shared/protocol'
import { previewUrlFor } from '@shared/previewOrigin'

/** 阅读器与整本视图共用：原文 PDF 路径、效力徽标、表格原图。 */

/**
 * 条文对应的原文 PDF：JSON 语料给的是 sourcePdf；PDF 索引语料只在 sourceFile 里带路径。
 * 两种情况都要能跳页，否则「PDF 已索引但点不到原文」。
 */
export function pdfPathOf(chunk: RegulationChunk | null | undefined): string | undefined {
  if (!chunk) return undefined
  if (chunk.sourcePdf) return chunk.sourcePdf
  return chunk.sourceFile && /\.pdf$/i.test(chunk.sourceFile) ? chunk.sourceFile : undefined
}

export function ValidityBadge({ status }: { status: string }): React.JSX.Element {
  return (
    <span
      className={clsx(
        'px-1.5 py-0.5 rounded text-xs font-medium',
        status.includes('废止')
          ? 'bg-rose-100 text-rose-700'
          : status.includes('替代')
            ? 'bg-amber-100 text-amber-800'
            : 'bg-emerald-100 text-emerald-800'
      )}
    >
      {status}
    </span>
  )
}

/** 条文表格原图：官方 PDF 表格截图，点按切换放大（原图宽横向滚动） */
export function TableImages({ paths }: { paths: string[] }): React.JSX.Element {
  const [expanded, setExpanded] = useState<number | null>(null)
  return (
    <div className="space-y-1.5">
      {paths.map((p, i) => (
        <div
          key={p}
          className={clsx(
            'rounded border border-line bg-white',
            expanded === i ? 'overflow-x-auto cursor-zoom-out' : 'overflow-hidden cursor-zoom-in'
          )}
          onClick={() => setExpanded(expanded === i ? null : i)}
          title={expanded === i ? '点击还原' : '点击放大查看表格原图'}
        >
          <img
            src={previewUrlFor(p)}
            alt="条文表格原图"
            loading="lazy"
            className={expanded === i ? 'max-w-none' : 'w-full'}
          />
        </div>
      ))}
      <div className="text-[11px] text-subtle-ink">表格原图（官方 PDF 截图），数值转录见上方正文</div>
    </div>
  )
}
