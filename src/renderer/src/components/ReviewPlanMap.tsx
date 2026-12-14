import React, { useEffect, useMemo, useState } from 'react'
import { Minus, Plus, RotateCcw } from 'lucide-react'
import clsx from 'clsx'
import { polygonCentroid, wallPolyline, type POpening, type PlanDoc, type Pt, type PWall } from './planReviewModel'
import type { ReviewItem, ReviewStatus } from '@shared/reviewStatus'

const WET_ROOM_RE = /卫|厕|浴|厨房/

const STATUS_COLOR: Record<ReviewStatus, string> = {
  fail: '#dc2626',
  warn: '#d97706',
  pass: '#16a34a',
  unverified: '#64748b'
}

const S = (p: Pt): Pt => [p[0], -p[1]]

interface View {
  x: number
  y: number
  w: number
  h: number
}

function fitPlanView(plan: PlanDoc): View | null {
  const pts: Pt[] = []
  for (const w of plan.walls ?? []) pts.push(w.start, w.end)
  for (const room of plan.rooms ?? []) pts.push(...room.polygon)
  if (pts.length === 0) return null
  const xs = pts.map((p) => p[0])
  const ys = pts.map((p) => p[1])
  const x0 = Math.min(...xs)
  const x1 = Math.max(...xs)
  const y0 = Math.min(...ys)
  const y1 = Math.max(...ys)
  const pad = Math.max(x1 - x0, y1 - y0, 1000) * 0.06
  return { x: x0 - pad, y: -(y1 + pad), w: x1 - x0 + pad * 2, h: y1 - y0 + pad * 2 }
}

function openingSegment(wall: PWall, opening: POpening): [Pt, Pt] {
  const len = Math.hypot(wall.end[0] - wall.start[0], wall.end[1] - wall.start[1]) || 1
  const ux = (wall.end[0] - wall.start[0]) / len
  const uy = (wall.end[1] - wall.start[1]) / len
  const a = Number(opening.offset) || 0
  const b = a + (Number(opening.width) || 0)
  return [
    [wall.start[0] + ux * a, wall.start[1] + uy * a],
    [wall.start[0] + ux * b, wall.start[1] + uy * b]
  ]
}

function pointsAttr(points: Pt[]): string {
  return points.map((p) => S(p).join(',')).join(' ')
}

export interface ReviewPlanMapMarker {
  item: ReviewItem
  number?: number
}

export interface ReviewPlanMapProps {
  plan: PlanDoc
  markers: ReviewPlanMapMarker[]
  selectedItem: ReviewItem | null
  /** 选中条目的坐标：变化时把视口移到该点 */
  focusPoint: Pt | null
  onSelect?: (item: ReviewItem) => void
  className?: string
}

/**
 * 审图结果的平面定位图：规范初查面板与审图工作台共用。
 * 只负责画图与聚焦，不判断问题；坐标与 plan.json 一致（y 向上，绘制时翻转）。
 */
export function ReviewPlanMap({
  plan,
  markers,
  selectedItem,
  focusPoint,
  onSelect,
  className
}: ReviewPlanMapProps): React.JSX.Element {
  const fit = useMemo(() => fitPlanView(plan), [plan])
  const [view, setView] = useState<View | null>(null)

  useEffect(() => {
    setView(null)
  }, [plan])

  useEffect(() => {
    if (!focusPoint) return
    setView((v) => {
      const base = v ?? fit
      return base
        ? { ...base, x: focusPoint[0] - base.w / 2, y: -focusPoint[1] - base.h / 2 }
        : base
    })
    // 只在聚焦点变化时移动视口；fit 随 plan 变化，由上面的 effect 复位
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusPoint?.[0], focusPoint?.[1]])

  const current = view ?? fit
  const highlightTarget = selectedItem?.target ?? null
  const wallsById = useMemo(() => new Map((plan.walls ?? []).map((w) => [w.id, w])), [plan])

  const zoomBy = (factor: number): void => {
    setView((v) => {
      const base = v ?? fit
      if (!base) return base
      return {
        x: base.x + (base.w * (1 - factor)) / 2,
        y: base.y + (base.h * (1 - factor)) / 2,
        w: base.w * factor,
        h: base.h * factor
      }
    })
  }

  return (
    <div className={clsx('relative rounded-lg border border-line bg-white overflow-hidden', className ?? 'h-full')}>
      {plan && current ? (
        <svg viewBox={`${current.x} ${current.y} ${current.w} ${current.h}`} className="w-full h-full">
          {(plan.rooms ?? []).map((room) => (
            <polygon
              key={`room-${room.id}`}
              points={pointsAttr(room.polygon)}
              fill={WET_ROOM_RE.test(room.name) ? '#dbe8f4' : '#f4ede2'}
              stroke={room.confidence === 'low' ? '#e8341c' : 'none'}
              strokeDasharray={room.confidence === 'low' ? '60 40' : undefined}
              strokeWidth={1}
              vectorEffect="non-scaling-stroke"
            />
          ))}
          {(plan.rooms ?? []).map((room) => {
            const [x, y] = S(room.seed ?? polygonCentroid(room.polygon))
            return (
              <text
                key={`label-${room.id}`}
                x={x}
                y={y}
                fontSize={Math.max(current.w, current.h) / 70}
                fill="#6b7280"
                textAnchor="middle"
                dominantBaseline="central"
              >
                {room.name}
              </text>
            )
          })}
          {(plan.walls ?? []).map((wall) => (
            <polyline
              key={`wall-${wall.id}`}
              points={pointsAttr(wallPolyline(wall))}
              fill="none"
              stroke={highlightTarget?.kind === 'wall' && highlightTarget.id === wall.id ? '#2563eb' : '#2b2b2b'}
              strokeWidth={Math.max(Number(wall.thickness) || 200, 1)}
              strokeLinecap="butt"
            />
          ))}
          {(plan.openings ?? []).map((opening) => {
            const wall = wallsById.get(opening.wall)
            if (!wall) return null
            const [a, b] = openingSegment(wall, opening)
            const [sa, sb] = [S(a), S(b)]
            const highlighted = highlightTarget?.kind === 'opening' && highlightTarget.id === opening.id
            return (
              <g key={`opening-${opening.id}`}>
                <line
                  x1={sa[0]}
                  y1={sa[1]}
                  x2={sb[0]}
                  y2={sb[1]}
                  stroke="#ffffff"
                  strokeWidth={Math.max(Number(wall.thickness) || 200, 1)}
                />
                <line
                  x1={sa[0]}
                  y1={sa[1]}
                  x2={sb[0]}
                  y2={sb[1]}
                  stroke={highlighted ? '#2563eb' : opening.type === 'window' ? '#3a7bd5' : '#c27c2c'}
                  strokeWidth={highlighted ? 4 : 2}
                  vectorEffect="non-scaling-stroke"
                />
              </g>
            )
          })}
          {highlightTarget?.kind === 'room' &&
            (() => {
              const room = (plan.rooms ?? []).find((r) => r.id === highlightTarget.id)
              return room ? (
                <polygon
                  points={pointsAttr(room.polygon)}
                  fill="#2563eb22"
                  stroke="#2563eb"
                  strokeWidth={3}
                  vectorEffect="non-scaling-stroke"
                />
              ) : null
            })()}
          {markers.map(({ item, number }) => {
            if (!item.point) return null
            const [x, y] = S(item.point)
            const r = Math.max(current.w, current.h) / 55
            const color = STATUS_COLOR[item.status]
            const active = selectedItem !== null && item === selectedItem
            return (
              <g
                key={`mark-${item.id}`}
                onClick={() => onSelect?.(item)}
                className={onSelect ? 'cursor-pointer' : undefined}
              >
                {active && <circle cx={x} cy={y} r={r * 1.5} fill="none" stroke={color} strokeWidth={r * 0.14} />}
                <circle cx={x} cy={y} r={r} fill={color} stroke="#ffffff" strokeWidth={r * 0.18} />
                {number !== undefined && (
                  <text x={x} y={y} fontSize={r * 0.95} fill="#ffffff" textAnchor="middle" dominantBaseline="central" fontWeight={700}>
                    {number}
                  </text>
                )}
              </g>
            )
          })}
        </svg>
      ) : (
        <div className="h-full flex items-center justify-center text-subtle-ink text-xs">没有可显示的平面数据</div>
      )}
      {plan && current && (
        <div className="absolute right-2 top-2 flex flex-col gap-1">
          <button
            type="button"
            title="放大"
            onClick={() => zoomBy(0.8)}
            className="p-1 rounded bg-surface/90 border border-line hover:bg-surface-hover cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            title="缩小"
            onClick={() => zoomBy(1.25)}
            className="p-1 rounded bg-surface/90 border border-line hover:bg-surface-hover cursor-pointer"
          >
            <Minus className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            title="复位"
            onClick={() => setView(null)}
            className="p-1 rounded bg-surface/90 border border-line hover:bg-surface-hover cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5" />
          </button>
        </div>
      )}
    </div>
  )
}
