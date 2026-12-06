import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  CALIB_LINE_LABELS,
  CALIB_LINE_ORDER,
  fitView,
  imageToScreen,
  linesComplete,
  liveCheck,
  panBy,
  screenToImage,
  zoomAt,
  type CalibLines,
  type CalibRole,
  type Line,
  type Pt,
  type ViewState
} from './calibrationGeometry'

export interface ReferenceImageCalibratorProps {
  /** 参考图 URL（preview:// 或 data:） */
  imageUrl: string
  /** 图像原生宽高（加载后由组件自己取，也可外部传入覆盖） */
  onConfirm: (lines: CalibLines, knownMm: number) => void
  onCancel: () => void
}

/**
 * 参考图 4 线定标器（建模精度 P2-2）：用户在参考图上拖 4 条结构线
 * （X/Y 方向各两条）+ 1 条已知长度线段并输入毫米数，覆盖层实时画出
 * 灭点/地平线供目视确认；确认后把亚像素坐标交给 calibrate_perspective。
 *
 * 交互：滚轮缩放（以光标为中心）、空格/中键拖拽平移；点击选中线后
 * 拖端点/线身编辑。纯视图逻辑在 calibrationGeometry.ts。
 */
export const ReferenceImageCalibrator: React.FC<ReferenceImageCalibratorProps> = ({
  imageUrl,
  onConfirm,
  onCancel
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null)
  const [view, setView] = useState<ViewState>({ panX: 0, panY: 0, scale: 1 })
  const [imageSize, setImageSize] = useState<{ w: number; h: number } | null>(null)
  const [lines, setLines] = useState<Partial<CalibLines>>({})
  const [activeRole, setActiveRole] = useState<CalibRole>('x1')
  const [knownMm, setKnownMm] = useState('')
  const [drag, setDrag] = useState<
    | { kind: 'pan'; sx: number; sy: number; panX: number; panY: number }
    | { kind: 'endpoint'; role: CalibRole; end: 'a' | 'b' }
    | { kind: 'line-body'; role: CalibRole; grabImg: Pt; origLine: Line }
    | null
  >(null)

  // 图像加载：记录原生尺寸并适配视图
  useEffect(() => {
    const img = new Image()
    img.onload = () => {
      const size = { w: img.naturalWidth, h: img.naturalHeight }
      setImageSize(size)
      const el = containerRef.current
      if (el) setView(fitView(size.w, size.h, el.clientWidth, el.clientHeight))
    }
    img.src = imageUrl
  }, [imageUrl])

  const complete = linesComplete(lines)
  const check = useMemo(
    () => (imageSize && complete ? liveCheck(lines as CalibLines, imageSize.w, imageSize.h) : null),
    [imageSize, complete, lines]
  )

  const toImage = useCallback(
    (e: { clientX: number; clientY: number }): Pt => {
      const el = containerRef.current
      if (!el) return { x: 0, y: 0 }
      const rect = el.getBoundingClientRect()
      return screenToImage({ x: e.clientX - rect.left, y: e.clientY - rect.top }, view)
    },
    [view]
  )

  const onWheel = useCallback(
    (e: React.WheelEvent) => {
      e.preventDefault()
      const el = containerRef.current
      if (!el) return
      const rect = el.getBoundingClientRect()
      const anchor = { x: e.clientX - rect.left, y: e.clientY - rect.top }
      setView((v) => zoomAt(v, anchor, e.deltaY < 0 ? 1.15 : 1 / 1.15))
    },
    []
  )

  const onPointerDown = useCallback(
    (e: React.PointerEvent) => {
      const imgPt = toImage(e)
      // 优先命中已有线的端点/线身（屏幕距离阈值 8px）
      const rect = containerRef.current?.getBoundingClientRect()
      const screenPt = rect
        ? { x: e.clientX - rect.left, y: e.clientY - rect.top }
        : { x: 0, y: 0 }
      let hit: { role: CalibRole; kind: 'endpoint' | 'line-body'; end?: 'a' | 'b' } | null = null
      let bestDist = 8 / view.scale
      for (const role of CALIB_LINE_ORDER) {
        const l = lines[role]
        if (!l) continue
        const da = Math.hypot(imgPt.x - l.a.x, imgPt.y - l.a.y)
        const db = Math.hypot(imgPt.x - l.b.x, imgPt.y - l.b.y)
        if (da < bestDist) {
          hit = { role, kind: 'endpoint', end: 'a' }
          bestDist = da
        }
        if (db < bestDist) {
          hit = { role, kind: 'endpoint', end: 'b' }
          bestDist = db
        }
      }
      if (!hit) {
        // 线身命中（吸附拖动整条线）
        let bodyDist = 8 / view.scale
        for (const role of CALIB_LINE_ORDER) {
          const l = lines[role]
          if (!l) continue
          const dx = l.b.x - l.a.x
          const dy = l.b.y - l.a.y
          const len2 = dx * dx + dy * dy
          const t = len2 > 0 ? Math.min(Math.max(((imgPt.x - l.a.x) * dx + (imgPt.y - l.a.y) * dy) / len2, 0), 1) : 0
          const d = Math.hypot(imgPt.x - (l.a.x + t * dx), imgPt.y - (l.a.y + t * dy))
          if (d < bodyDist) {
            hit = { role, kind: 'line-body' }
            bodyDist = d
          }
        }
      }
      if (hit?.kind === 'endpoint' && hit.end) {
        setActiveRole(hit.role)
        setDrag({ kind: 'endpoint', role: hit.role, end: hit.end })
        ;(e.target as Element).setPointerCapture?.(e.pointerId)
        return
      }
      if (hit?.kind === 'line-body') {
        const l = lines[hit.role]!
        setActiveRole(hit.role)
        setDrag({ kind: 'line-body', role: hit.role, grabImg: imgPt, origLine: { a: { ...l.a }, b: { ...l.b } } })
        ;(e.target as Element).setPointerCapture?.(e.pointerId)
        return
      }
      // 空线：在 activeRole 上开始画新线
      setLines((prev) => ({ ...prev, [activeRole]: { a: imgPt, b: imgPt } }))
      setDrag({ kind: 'endpoint', role: activeRole, end: 'b' })
      ;(e.target as Element).setPointerCapture?.(e.pointerId)
      void screenPt
    },
    [lines, activeRole, toImage, view.scale]
  )

  const onPointerMove = useCallback(
    (e: React.PointerEvent) => {
      if (!drag) return
      if (drag.kind === 'pan') {
        setView((v) => panBy(v, e.clientX - drag.sx, e.clientY - drag.sy))
        setDrag({ ...drag, sx: e.clientX, sy: e.clientY })
        return
      }
      const imgPt = toImage(e)
      if (drag.kind === 'endpoint') {
        setLines((prev) => {
          const l = prev[drag.role]
          if (!l) return prev
          return { ...prev, [drag.role]: { ...l, [drag.end]: imgPt } }
        })
        return
      }
      if (drag.kind === 'line-body') {
        const dx = imgPt.x - drag.grabImg.x
        const dy = imgPt.y - drag.grabImg.y
        setLines((prev) => ({
          ...prev,
          [drag.role]: {
            a: { x: drag.origLine.a.x + dx, y: drag.origLine.a.y + dy },
            b: { x: drag.origLine.b.x + dx, y: drag.origLine.b.y + dy }
          }
        }))
      }
    },
    [drag, toImage]
  )

  const onPointerUp = useCallback(() => {
    // 画完一条线自动跳到下一个未完成的角色
    setDrag((d) => {
      if (d?.kind === 'endpoint') {
        setLines((prev) => {
          const next = CALIB_LINE_ORDER.find((r) => {
            const l = prev[r]
            return !l || Math.hypot(l.b.x - l.a.x, l.b.y - l.a.y) < 1e-6
          })
          if (next) setActiveRole(next)
          return prev
        })
      }
      return null
    })
  }, [])

  const onKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (e.key === 'Escape') onCancel()
      if (e.key === 'Delete' || e.key === 'Backspace') {
        setLines((prev) => {
          const next = { ...prev }
          delete next[activeRole]
          return next
        })
        e.preventDefault()
      }
    },
    [activeRole, onCancel]
  )

  const screenLine = useCallback(
    (l: Line): Line => ({ a: imageToScreen(l.a, view), b: imageToScreen(l.b, view) }),
    [view]
  )

  const roleColor: Record<CalibRole, string> = {
    x1: '#38bdf8',
    x2: '#0ea5e9',
    y1: '#f59e0b',
    y2: '#d97706',
    known: '#22c55e'
  }

  const confirm = () => {
    if (!complete) return
    const mm = Number(knownMm)
    if (!(mm > 0)) return
    onConfirm(lines as CalibLines, mm)
  }

  return (
    <div
      className="fixed inset-0 z-50 flex flex-col bg-black/80"
      onKeyDown={onKeyDown}
      tabIndex={-1}
    >
      <div className="flex items-center justify-between px-4 py-2 text-sm text-zinc-200">
        <div>
          参考图 4 线定标：依次拖出 {CALIB_LINE_ORDER.map((r) => CALIB_LINE_LABELS[r]).join('、')}，
          输入已知长度（毫米）后确认。滚轮缩放，拖空白平移，Delete 删除选中线，Esc 取消。
        </div>
        <div className="flex items-center gap-2">
          <input
            className="w-28 rounded border border-zinc-600 bg-zinc-900 px-2 py-1 text-zinc-100"
            placeholder="已知长度 mm"
            value={knownMm}
            onChange={(e) => setKnownMm(e.target.value)}
            inputMode="decimal"
          />
          <button
            className="rounded bg-emerald-600 px-3 py-1 text-white disabled:opacity-40"
            disabled={!complete || !(Number(knownMm) > 0)}
            onClick={confirm}
          >
            确认定标
          </button>
          <button className="rounded bg-zinc-700 px-3 py-1 text-zinc-100" onClick={onCancel}>
            取消
          </button>
        </div>
      </div>

      <div
        ref={containerRef}
        className="relative flex-1 overflow-hidden"
        style={{ cursor: drag ? 'grabbing' : 'crosshair' }}
        onWheel={onWheel}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerLeave={onPointerUp}
      >
        {imageSize && (
          <img
            src={imageUrl}
            alt="参考图"
            draggable={false}
            className="pointer-events-none absolute origin-top-left select-none"
            style={{
              left: view.panX,
              top: view.panY,
              width: imageSize.w * view.scale,
              height: imageSize.h * view.scale
            }}
          />
        )}
        <svg className="pointer-events-none absolute inset-0 h-full w-full">
          {CALIB_LINE_ORDER.map((role) => {
            const l = lines[role]
            if (!l) return null
            const s = screenLine(l)
            const active = role === activeRole
            return (
              <g key={role}>
                <line
                  x1={s.a.x}
                  y1={s.a.y}
                  x2={s.b.x}
                  y2={s.b.y}
                  stroke={roleColor[role]}
                  strokeWidth={active ? 2.5 : 1.5}
                  opacity={active ? 1 : 0.75}
                />
                {[s.a, s.b].map((p, i) => (
                  <circle key={i} cx={p.x} cy={p.y} r={active ? 5 : 3.5} fill={roleColor[role]} />
                ))}
              </g>
            )
          })}
          {check?.vpX && (
            <circle
              cx={imageToScreen(check.vpX, view).x}
              cy={imageToScreen(check.vpX, view).y}
              r={7}
              fill="none"
              stroke="#f43f5e"
              strokeWidth={2}
            />
          )}
          {check?.vpY && (
            <circle
              cx={imageToScreen(check.vpY, view).x}
              cy={imageToScreen(check.vpY, view).y}
              r={7}
              fill="none"
              stroke="#a855f7"
              strokeWidth={2}
            />
          )}
          {check?.horizon?.length === 2 && (
            <line
              x1={imageToScreen(check.horizon[0], view).x}
              y1={imageToScreen(check.horizon[0], view).y}
              x2={imageToScreen(check.horizon[1], view).x}
              y2={imageToScreen(check.horizon[1], view).y}
              stroke="#a855f7"
              strokeWidth={1}
              strokeDasharray="6 4"
              opacity={0.8}
            />
          )}
        </svg>

        <div className="pointer-events-none absolute left-3 top-3 space-y-1 rounded bg-black/60 p-2 text-xs text-zinc-200">
          {CALIB_LINE_ORDER.map((role) => (
            <div key={role} className="flex items-center gap-1.5">
              <span
                className="inline-block h-2 w-4 rounded"
                style={{ background: roleColor[role], opacity: lines[role] ? 1 : 0.35 }}
              />
              {CALIB_LINE_LABELS[role]}
              {lines[role] ? ' ✓' : ''}
            </div>
          ))}
        </div>
        {check?.parallelWarning && (
          <div className="pointer-events-none absolute bottom-3 left-3 rounded bg-rose-900/80 px-2 py-1 text-xs text-rose-100">
            {check.parallelWarning}
          </div>
        )}
        {check?.verticalWarning && (
          <div className="pointer-events-none absolute bottom-3 left-3 rounded bg-amber-800/80 px-2 py-1 text-xs text-amber-100">
            {check.verticalWarning}
          </div>
        )}
      </div>
    </div>
  )
}
