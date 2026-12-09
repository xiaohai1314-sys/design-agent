import React from 'react'
import type { PptDiagramShape } from '@shared/pptParser'

/**
 * SmartArt 预览：优先按 drawing1.xml 的缓存形状还原，缺 drawing 时退回节点文字。
 * 不跑版式引擎，也不猜连接关系——看到的就是 PowerPoint 自己缓存下来的样子。
 */
export function PptDiagramView({
  shapes,
  items,
  compact
}: {
  shapes?: PptDiagramShape[]
  items?: string[]
  compact?: boolean
}): React.ReactElement {
  if (shapes && shapes.length > 0) {
    return (
      <div className="relative w-full h-full overflow-hidden pointer-events-none">
        {shapes.map((s, i) => {
          if (s.kind === 'line') {
            const horizontal = s.wPct >= s.hPct
            return (
              <div
                key={i}
                className="absolute"
                style={
                  horizontal
                    ? {
                        left: `${s.xPct}%`,
                        top: `${s.yPct + s.hPct / 2}%`,
                        width: `${s.wPct}%`,
                        height: 1,
                        backgroundColor: s.strokeHex ?? '#94a3b8'
                      }
                    : {
                        left: `${s.xPct + s.wPct / 2}%`,
                        top: `${s.yPct}%`,
                        width: 1,
                        height: `${s.hPct}%`,
                        backgroundColor: s.strokeHex ?? '#94a3b8'
                      }
                }
              />
            )
          }
          return (
            <div
              key={i}
              className="absolute flex items-center justify-center overflow-hidden text-center"
              style={{
                left: `${s.xPct}%`,
                top: `${s.yPct}%`,
                width: `${s.wPct}%`,
                height: `${s.hPct}%`,
                backgroundColor: s.fillHex,
                border: s.strokeHex ? `1px solid ${s.strokeHex}` : undefined,
                color: '#1f2937',
                fontSize: compact ? 4 : Math.max(7, Math.min(24, (s.fontSizePt ?? 12) * 0.5)),
                lineHeight: 1.15
              }}
            >
              <span className="px-0.5 break-words">{s.text}</span>
            </div>
          )
        })}
      </div>
    )
  }
  return (
    <div className="w-full h-full overflow-hidden text-[9px] leading-tight text-black/80 pointer-events-none">
      {(items ?? []).map((item, i) => (
        <div key={i} className="truncate">
          • {item}
        </div>
      ))}
    </div>
  )
}
