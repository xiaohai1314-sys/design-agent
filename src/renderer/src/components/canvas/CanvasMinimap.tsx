import React, { useEffect, useMemo, useRef } from 'react'
import { getNodesBoundingBox, type CanvasNode, type CanvasView } from './canvasModel'

/** 右下角交互式小地图（lift：工具坞重叠时由 CanvasDock 计算的上移避让量，见 canvasDockLayout） */
export const CanvasMinimap: React.FC<{
  nodes: CanvasNode[]
  view: CanvasView
  viewportSize: { w: number; h: number }
  onNavigate: (nextView: CanvasView) => void
  lift?: number
}> = ({ nodes, view, viewportSize, onNavigate, lift = 0 }) => {
  const bounds = useMemo(() => getNodesBoundingBox(nodes), [nodes])
  // 拖拽中卸载时 pointerup 不会触发：把清理函数存起来在卸载时兜底移除监听
  const dragCleanupRef = useRef<(() => void) | null>(null)
  useEffect(() => () => dragCleanupRef.current?.(), [])
  const mapW = 168
  const mapH = 108

  if (!bounds || nodes.length === 0 || viewportSize.w <= 0 || viewportSize.h <= 0) return null

  const worldViewLeft = -view.x / view.scale
  const worldViewTop = -view.y / view.scale
  const worldViewW = viewportSize.w / view.scale
  const worldViewH = viewportSize.h / view.scale

  const minX = Math.min(bounds.minX, worldViewLeft) - 120
  const minY = Math.min(bounds.minY, worldViewTop) - 120
  const maxX = Math.max(bounds.maxX, worldViewLeft + worldViewW) + 120
  const maxY = Math.max(bounds.maxY, worldViewTop + worldViewH) + 120
  const spanW = Math.max(1, maxX - minX)
  const spanH = Math.max(1, maxY - minY)
  const k = Math.min((mapW - 12) / spanW, (mapH - 12) / spanH)
  const offX = (mapW - spanW * k) / 2
  const offY = (mapH - spanH * k) / 2

  const jumpTo = (clientX: number, clientY: number, el: HTMLDivElement): void => {
    const rect = el.getBoundingClientRect()
    const mx = clientX - rect.left
    const my = clientY - rect.top
    const wx = (mx - offX) / k + minX
    const wy = (my - offY) / k + minY
    onNavigate({
      scale: view.scale,
      x: viewportSize.w / 2 - wx * view.scale,
      y: viewportSize.h / 2 - wy * view.scale
    })
  }

  return (
    <div
      onPointerDown={(e) => {
        e.stopPropagation()
        const el = e.currentTarget
        jumpTo(e.clientX, e.clientY, el)
        dragCleanupRef.current?.()
        const onMove = (mv: PointerEvent): void => jumpTo(mv.clientX, mv.clientY, el)
        const onUp = (): void => {
          window.removeEventListener('pointermove', onMove)
          window.removeEventListener('pointerup', onUp)
          window.removeEventListener('pointercancel', onUp)
          dragCleanupRef.current = null
        }
        dragCleanupRef.current = onUp
        window.addEventListener('pointermove', onMove)
        window.addEventListener('pointerup', onUp)
        window.addEventListener('pointercancel', onUp)
      }}
      title="点击或拖动小地图快速定位画布"
      className="absolute right-3 z-20 rounded-card border border-line bg-surface/90 backdrop-blur-xs shadow-card overflow-hidden cursor-crosshair select-none transition-[bottom] duration-300 ease-out"
      style={{ width: mapW, height: mapH, bottom: 12 + lift }}
    >
      <svg width={mapW} height={mapH} className="block">
        {nodes.map((n) => (
          <rect
            key={n.id}
            x={offX + (n.x - minX) * k}
            y={offY + (n.y - minY) * k}
            width={Math.max(3, n.w * k)}
            height={Math.max(2, n.h * k)}
            rx={1.5}
            fill={
              n.type === 'group'
                ? 'var(--brand-soft)'
                : n.type === 'note'
                  ? '#f59e0b'
                  : n.type === 'image'
                    ? 'var(--brand)'
                    : 'var(--text-muted)'
            }
            opacity={n.type === 'group' ? 0.55 : 0.78}
          />
        ))}
        <rect
          x={offX + (worldViewLeft - minX) * k}
          y={offY + (worldViewTop - minY) * k}
          width={Math.max(8, worldViewW * k)}
          height={Math.max(6, worldViewH * k)}
          fill="var(--brand)"
          fillOpacity={0.12}
          stroke="var(--brand)"
          strokeWidth={1.25}
          rx={2}
        />
      </svg>
    </div>
  )
}
