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
  /** 确认回调：5 条线的图像像素坐标 + 已知毫米数 + 图像原生宽高（calibrateTwoPoint 必需） */
  onConfirm: (lines: CalibLines, knownMm: number, imageSize: { w: number; h: number }) => void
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
  // 图片解码失败时画布会一直空白：给出提示并禁止确认，避免对着空白拖线
  const [imageError, setImageError] = useState<string | null>(null)
  const [lines, setLines] = useState<Partial<CalibLines>>({})
  const [activeRole, setActiveRole] = useState<CalibRole>('x1')
  const [knownMm, setKnownMm] = useState('')
  // 可选竖线参考（门窗边/墙角）：≥2 条才做竖向汇聚（俯仰拍）检测
  const [verticals, setVerticals] = useState<Line[]>([])
  const [verticalMode, setVerticalMode] = useState(false)
  const [drag, setDrag] = useState<
    | { kind: 'pan'; sx: number; sy: number }
    | { kind: 'endpoint'; role: CalibRole; end: 'a' | 'b' }
    | { kind: 'line-body'; role: CalibRole; grabImg: Pt; origLine: Line }
    | { kind: 'vertical'; index: number }
    | null
  >(null)
  // 空格按住平移（ref 避免 keydown/keyup 触发重渲染）
  const spaceHeldRef = useRef(false)
  // 切走窗口（Alt-Tab）时的 keyup 收不到，blur 时复位防平移状态卡住
  useEffect(() => {
    const clear = (): void => {
      spaceHeldRef.current = false
    }
    window.addEventListener('blur', clear)
    return () => window.removeEventListener('blur', clear)
  }, [])
  // 挂载后自动聚焦容器：键盘删除/Esc 立即生效
  useEffect(() => {
    containerRef.current?.focus()
  }, [])
  // lines 的镜像 ref：pointerup 回调读最新值而不把整个 lines 挂进依赖
  const linesRef = useRef(lines)
  linesRef.current = lines

  useEffect(() => {
    // 输入框里敲空格（如毫米数中间）不能触发画布平移
    const isTyping = (e: KeyboardEvent): boolean => {
      const t = e.target as HTMLElement | null
      return !!t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)
    }
    const down = (e: KeyboardEvent): void => {
      if (e.code === 'Space' && !isTyping(e)) spaceHeldRef.current = true
    }
    const up = (e: KeyboardEvent): void => {
      if (e.code === 'Space') spaceHeldRef.current = false
    }
    window.addEventListener('keydown', down)
    window.addEventListener('keyup', up)
    return () => {
      window.removeEventListener('keydown', down)
      window.removeEventListener('keyup', up)
      spaceHeldRef.current = false
    }
  }, [])

  // 图像加载：记录原生尺寸并适配视图
  useEffect(() => {
    const img = new Image()
    setImageError(null)
    img.onload = () => {
      const size = { w: img.naturalWidth, h: img.naturalHeight }
      setImageSize(size)
      const el = containerRef.current
      if (el) setView(fitView(size.w, size.h, el.clientWidth, el.clientHeight))
    }
    img.onerror = () => setImageError('参考图加载失败：图片可能已损坏或格式不受支持，请取消后换一张参考图')
    img.src = imageUrl
  }, [imageUrl])

  const complete = linesComplete(lines)
  const check = useMemo(
    () =>
      imageSize && complete
        ? liveCheck(
            {
              ...(lines as CalibLines),
              verticalSegments: verticals.length >= 2 ? verticals : undefined
            },
            imageSize.w,
            imageSize.h
          )
        : null,
    [imageSize, complete, lines, verticals]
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

  // React 的 wheel 监听是被动监听，preventDefault 会报错；必须用原生非 passive 监听
  useEffect(() => {
    const el = containerRef.current
    if (!el) return
    const onWheelNative = (e: WheelEvent): void => {
      e.preventDefault()
      const rect = el.getBoundingClientRect()
      const anchor = { x: e.clientX - rect.left, y: e.clientY - rect.top }
      setView((v) => zoomAt(v, anchor, e.deltaY < 0 ? 1.15 : 1 / 1.15))
    }
    el.addEventListener('wheel', onWheelNative, { passive: false })
    return () => el.removeEventListener('wheel', onWheelNative)
  }, [])

  const onPointerDown = useCallback(
    (e: React.PointerEvent) => {
      // 空格按住或中键 → 平移优先（光标落在线上也拖画布，不命中线）
      if (e.button === 1 || spaceHeldRef.current) {
        setDrag({ kind: 'pan', sx: e.clientX, sy: e.clientY })
        ;(e.target as Element).setPointerCapture?.(e.pointerId)
        return
      }
      const imgPt = toImage(e)
      // 竖线参考模式：空白处直接开始画一条竖线（追加到 verticalSegments）
      if (verticalMode) {
        setVerticals((prev) => [...prev, { a: imgPt, b: imgPt }])
        setDrag({ kind: 'vertical', index: verticals.length })
        ;(e.target as Element).setPointerCapture?.(e.pointerId)
        return
      }
      // 优先命中已有线的端点/线身（屏幕距离阈值 8px）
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
      // 其余空白处：在 activeRole 上开始画新线
      setLines((prev) => ({ ...prev, [activeRole]: { a: imgPt, b: imgPt } }))
      setDrag({ kind: 'endpoint', role: activeRole, end: 'b' })
      ;(e.target as Element).setPointerCapture?.(e.pointerId)
    },
    [lines, activeRole, toImage, view.scale, verticalMode, verticals.length]
  )

  const onPointerMove = useCallback(
    (e: React.PointerEvent) => {
      if (!drag) return
      if (drag.kind === 'pan') {
        setView((v) => panBy(v, e.clientX - drag.sx, e.clientY - drag.sy))
        setDrag({ kind: 'pan', sx: e.clientX, sy: e.clientY })
        return
      }
      const imgPt = toImage(e)
      if (drag.kind === 'vertical') {
        setVerticals((prev) =>
          prev.map((l, i) => (i === drag.index ? { ...l, b: imgPt } : l))
        )
        return
      }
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
    if (drag?.kind === 'vertical') {
      // 单击未拖出长度的竖线直接丢弃
      setVerticals((prev) =>
        prev.filter((l) => Math.hypot(l.b.x - l.a.x, l.b.y - l.a.y) >= 0.5)
      )
      setDrag(null)
      return
    }
    // 画完一条线自动跳到下一个未完成的角色（顶部读当前状态，不在 updater 里嵌套 setState）；
    // 单击未拖出长度的线会留下 0 长度线段，一并清掉
    if (drag?.kind !== 'endpoint') {
      setDrag(null)
      return
    }
    const cleaned: Partial<CalibLines> = { ...linesRef.current }
    for (const r of CALIB_LINE_ORDER) {
      const l = cleaned[r]
      if (l && Math.hypot(l.b.x - l.a.x, l.b.y - l.a.y) < 0.5) delete cleaned[r]
    }
    const next = CALIB_LINE_ORDER.find((r) => !cleaned[r])
    setDrag(null)
    setLines(cleaned)
    if (next) setActiveRole(next)
  }, [drag])

  const onKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (e.key === 'Escape') onCancel()
      // 输入框/文本域里按键（如毫米数退格）冒泡到这里会误删标线
      const target = e.target as HTMLElement
      if (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA') return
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
    if (!complete || !imageSize) return
    const mm = Number(knownMm)
    if (!(mm > 0)) return
    onConfirm(
      { ...(lines as CalibLines), verticalSegments: verticals.length > 0 ? verticals : undefined },
      mm,
      imageSize
    )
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
          输入已知长度（毫米）后确认。滚轮缩放，按住空格或中键平移，Delete 删除选中线，Esc 取消。
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setVerticalMode((v) => !v)}
            className={`rounded px-2 py-1 text-xs ${
              verticalMode ? 'bg-fuchsia-600 text-white' : 'bg-zinc-700 text-zinc-100'
            }`}
            title="可选：在门窗边/墙角拖出竖线参考（≥2 条检测俯仰拍竖向汇聚）"
          >
            {verticalMode ? '竖线参考中' : '加竖线参考'}
          </button>
          {verticals.length > 0 && (
            <button
              type="button"
              onClick={() => setVerticals([])}
              className="rounded bg-zinc-700 px-2 py-1 text-xs text-zinc-100"
            >
              清空竖线({verticals.length})
            </button>
          )}
          <input
            className="w-28 rounded border border-zinc-600 bg-zinc-900 px-2 py-1 text-zinc-100"
            placeholder="已知长度 mm"
            value={knownMm}
            onChange={(e) => setKnownMm(e.target.value)}
            inputMode="decimal"
          />
          <button
            className="rounded bg-emerald-600 px-3 py-1 text-white disabled:opacity-40"
            disabled={!complete || !(Number(knownMm) > 0) || Boolean(imageError)}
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
        className="relative flex-1 overflow-hidden outline-none"
        tabIndex={-1}
        style={{ cursor: drag ? 'grabbing' : 'crosshair' }}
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
          {verticals.map((l, i) => {
            const s = screenLine(l)
            return (
              <line
                key={`v-${i}`}
                x1={s.a.x}
                y1={s.a.y}
                x2={s.b.x}
                y2={s.b.y}
                stroke="#e879f9"
                strokeWidth={1.5}
                strokeDasharray="4 3"
                opacity={0.9}
              />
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
          {check?.horizon && check.horizon.length >= 2 && (
            <line
              x1={imageToScreen(check.horizon[0], view).x}
              y1={imageToScreen(check.horizon[0], view).y}
              x2={imageToScreen(check.horizon[check.horizon.length - 1], view).x}
              y2={imageToScreen(check.horizon[check.horizon.length - 1], view).y}
              stroke="#a855f7"
              strokeWidth={1}
              strokeDasharray="6 4"
              opacity={0.8}
            />
          )}
        </svg>

        {imageError && (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center px-6">
            <div className="rounded bg-rose-900/85 px-3 py-2 text-center text-xs text-rose-100">
              {imageError}
            </div>
          </div>
        )}

        <div className="absolute left-3 top-3 space-y-1 rounded bg-black/60 p-2 text-xs text-zinc-200">
          {CALIB_LINE_ORDER.map((role) => (
            <button
              key={role}
              type="button"
              onClick={() => {
                setVerticalMode(false)
                setActiveRole(role)
              }}
              className={`flex w-full items-center gap-1.5 rounded px-1 py-0.5 text-left ${
                activeRole === role && !verticalMode ? 'bg-white/15' : ''
              }`}
              title="点击切换要绘制的线"
            >
              <span
                className="inline-block h-2 w-4 rounded"
                style={{ background: roleColor[role], opacity: lines[role] ? 1 : 0.35 }}
              />
              {CALIB_LINE_LABELS[role]}
              {lines[role] ? ' ✓' : ''}
            </button>
          ))}
        </div>
        {(check?.parallelWarning || check?.verticalWarning) && (
          <div className="pointer-events-none absolute bottom-3 left-3 max-w-md space-y-1">
            {check?.parallelWarning && (
              <div className="rounded bg-rose-900/80 px-2 py-1 text-xs text-rose-100">
                {check.parallelWarning}
              </div>
            )}
            {check?.verticalWarning && (
              <div className="rounded bg-amber-800/80 px-2 py-1 text-xs text-amber-100">
                {check.verticalWarning}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
