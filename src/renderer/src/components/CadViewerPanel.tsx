import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Info, LoaderCircle, MessageSquarePlus, Search, Trash2 } from 'lucide-react'
import clsx from 'clsx'
import type { CadEntity, CadPreviewResult, CadSnapPoint } from '@shared/ipc'
import { distPointToSeg, segSegIntersect } from '@shared/cadGeometry'
import {
  buildSegmentGrid,
  buildSnapPointGrid,
  nearestSnapPoint,
  segmentsNear
} from './cadSnapIndex'
import type { ModelAnnotationRef } from '@shared/protocol'
import type { CadBoxAnnotation, CadToolMode, DynamicSnapPoint } from './cadViewerTypes'
import { cadScreenToWorld } from './cadViewport'
import { useCadCanvasRenderer } from './useCadCanvasRenderer'
import { CadToolbar } from './CadToolbar'
import { CadLayerPanel } from './CadLayerPanel'

interface CadViewerPanelProps {
  filePath: string
  title: string
  onAttachAnnotations: (ref: ModelAnnotationRef) => void
}

const SNAP_LABELS: Record<CadSnapPoint['kind'] | 'intersection' | 'perpendicular', string> = {
  endpoint: '端点',
  midpoint: '中点',
  center: '圆心',
  intersection: '交点',
  perpendicular: '垂足'
}

export const CadViewerPanel: React.FC<CadViewerPanelProps> = ({
  filePath,
  title,
  onAttachAnnotations
}) => {
  const [loading, setLoading] = useState(true)
  const [data, setData] = useState<CadPreviewResult | null>(null)
  // 捕捉索引：数据变了才重建，缩放只影响查询半径（不重建，见 cadSnapIndex）
  const snapGrid = useMemo(() => buildSnapPointGrid(data?.snapPoints ?? []), [data?.snapPoints])
  const segGrid = useMemo(() => buildSegmentGrid(data?.entities ?? []), [data?.entities])
  const [layerVis, setLayerVis] = useState<Record<string, boolean>>({})
  const [layerPanelOpen, setLayerPanelOpen] = useState(false)
  const [layerSearch, setLayerSearch] = useState('')
  const [inspectedEntity, setInspectedEntity] = useState<CadEntity | null>(null)

  const [toolMode, setToolMode] = useState<CadToolMode>('pan')
  const [snapEnabled, setSnapEnabled] = useState(true)
  const [hoverSnap, setHoverSnap] = useState<DynamicSnapPoint | null>(null)
  const [cursorWorld, setCursorWorld] = useState<[number, number] | null>(null)

  // 测量状态
  const [measurePts, setMeasurePts] = useState<Array<[number, number]>>([])
  // 面积测量：逐点拾取，双击闭合
  const [areaPts, setAreaPts] = useState<Array<[number, number]>>([])
  const [areaClosed, setAreaClosed] = useState(false)
  // 文字搜索
  const [textQuery, setTextQuery] = useState('')
  const [searchOpen, setSearchOpen] = useState(false)
  // 框选批注状态
  const [dragStartWorld, setDragStartWorld] = useState<[number, number] | null>(null)
  const [pendingBox, setPendingBox] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null)
  const [noteInput, setNoteInput] = useState('')
  const [annotations, setAnnotations] = useState<CadBoxAnnotation[]>([])

  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const containerRef = useRef<HTMLDivElement | null>(null)
  // 静态图纸层缓存：只有视口/图层可见性/数据版本变化才重绘 65k 图元；
  // 鼠标移动、捕捉点、测量线等交互叠层每次只画轻量部分
  const staticCanvasRef = useRef<HTMLCanvasElement | null>(null)
  const staticKeyRef = useRef<string>('')

  // 视图变换：screenX = (worldX - centerX) * scale + width/2, screenY = height/2 - (worldY - centerY) * scale
  const viewRef = useRef({ centerX: 0, centerY: 0, scale: 1 })
  const panDragRef = useRef<{ startX: number; startY: number; origCX: number; origCY: number } | null>(null)
  const [renderTick, setRenderTick] = useState(0)

  const triggerRedraw = useCallback(() => setRenderTick((t) => t + 1), [])
  const dataBboxRef = useRef<CadPreviewResult['bbox']>(undefined)
  dataBboxRef.current = data?.bbox

  const fitView = useCallback(
    (bbox?: { minX: number; minY: number; maxX: number; maxY: number }) => {
      const box = bbox ?? dataBboxRef.current
      const el = containerRef.current
      if (!box || !el) return
      const w = Math.max(1, el.clientWidth)
      const h = Math.max(1, el.clientHeight)
      const bw = Math.max(1e-3, box.maxX - box.minX)
      const bh = Math.max(1e-3, box.maxY - box.minY)
      const scale = Math.min((w * 0.86) / bw, (h * 0.86) / bh)
      viewRef.current = {
        centerX: (box.minX + box.maxX) / 2,
        centerY: (box.minY + box.maxY) / 2,
        scale: Number.isFinite(scale) && scale > 0 ? scale : 1
      }
      triggerRedraw()
    },
    [triggerRedraw]
  )

  /** 把视口居中到某点；文字定位时保证字号至少约 8px，避免跳过去仍看不清 */
  const focusOn = useCallback(
    (x: number, y: number, textHeight?: number) => {
      const minScale = textHeight && textHeight > 0 ? 8 / textHeight : 0
      viewRef.current = {
        centerX: x,
        centerY: y,
        scale: Math.max(viewRef.current.scale, minScale)
      }
      triggerRedraw()
    },
    [triggerRedraw]
  )

  useEffect(() => {
    let cancelled = false
    let fitTimer: ReturnType<typeof setTimeout> | null = null
    setLoading(true)
    setAnnotations([])
    setMeasurePts([])
    setAreaPts([])
    setAreaClosed(false)
    setTextQuery('')
    setSearchOpen(false)
    setPendingBox(null)

    window.designAgent.cadPreview
      .prepare(filePath)
      .then((res) => {
        if (cancelled) return
        dataBboxRef.current = res.bbox
        dataVersionRef.current += 1
        setData(res)
        const vis: Record<string, boolean> = {}
        for (const l of res.layers ?? []) vis[l.name] = l.visible
        setLayerVis(vis)
        setLoading(false)
        fitTimer = setTimeout(() => {
          if (!cancelled) fitView(res.bbox)
        }, 30)
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setData({ ok: false, error: err instanceof Error ? err.message : String(err) })
          setLoading(false)
        }
      })

    return () => {
      cancelled = true
      if (fitTimer !== null) clearTimeout(fitTimer)
    }
  }, [filePath, fitView])

  const layerColorMap = useMemo(() => {
    const m = new Map<string, string>()
    for (const l of data?.layers ?? []) m.set(l.name, l.color)
    return m
  }, [data?.layers])

  // 文字搜索：只在已展开的 TEXT/MTEXT/ATTRIB 实体里做子串匹配，最多列 80 条
  const textMatches = useMemo(() => {
    const q = textQuery.trim().toLowerCase()
    if (!q || !data?.entities) return []
    const out: Array<Extract<CadEntity, { kind: 'text' }>> = []
    for (const ent of data.entities) {
      if (ent.kind !== 'text') continue
      if (!ent.text.toLowerCase().includes(q)) continue
      out.push(ent)
      if (out.length >= 80) break
    }
    return out
  }, [data?.entities, textQuery])

  // 静态层缓存键的图层部分预计算：不能每次鼠标移动都 JSON.stringify 图层表
  const layerStyleKey = useMemo(
    () => `${JSON.stringify(layerVis)}|${JSON.stringify(Array.from(layerColorMap.entries()))}`,
    [layerVis, layerColorMap]
  )
  // 数据版本：换图/重新解析后必须让离屏静态层失效（filePath 相同也不复用旧画布）
  const dataVersionRef = useRef(0)

  const screenToWorld = (sx: number, sy: number): [number, number] =>
    cadScreenToWorld(canvasRef.current, viewRef.current, sx, sy)

  useCadCanvasRenderer({
    filePath,
    data,
    layerVis,
    layerColorMap,
    layerStyleKey,
    renderTick,
    annotations,
    pendingBox,
    dragStartWorld,
    cursorWorld,
    measurePts,
    areaPts,
    areaClosed,
    hoverSnap,
    toolMode,
    snapEnabled,
    canvasRef,
    containerRef,
    staticCanvasRef,
    staticKeyRef,
    viewRef,
    panDragRef,
    dataVersionRef
  })

  // 监听容器尺寸变化重绘
  useEffect(() => {
    const el = containerRef.current
    if (!el) return
    const ro = new ResizeObserver(() => triggerRedraw())
    ro.observe(el)
    return () => ro.disconnect()
  }, [triggerRedraw])

  const findNearestSnap = (wx: number, wy: number): DynamicSnapPoint | null => {
    if (!snapEnabled || !data) return null
    const maxDistWorld = 12 / viewRef.current.scale
    const visible = (layer: string): boolean => layerVis[layer] !== false
    // 固定特征点：走均匀网格，只扫光标周围若干格（与全量遍历等价，见 cadSnapIndex 单测）
    let best = nearestSnapPoint(snapGrid, wx, wy, maxDistWorld, visible) as DynamicSnapPoint | null
    let bestSq = best
      ? (best.x - wx) ** 2 + (best.y - wy) ** 2
      : maxDistWorld * maxDistWorld
    // 若未命中固定特征点且已有测量起点，补算线段垂足捕捉（只取光标附近线段）
    if (!best && toolMode === 'measure' && measurePts.length === 1 && data.entities) {
      const [ox, oy] = measurePts[0]
      for (const seg of segmentsNear(segGrid, wx, wy, maxDistWorld, visible)) {
        const perp = distPointToSeg(ox, oy, seg.a[0], seg.a[1], seg.b[0], seg.b[1])
        const d2 = (perp.footX - wx) ** 2 + (perp.footY - wy) ** 2
        if (d2 < bestSq) {
          bestSq = d2
          best = { x: perp.footX, y: perp.footY, kind: 'perpendicular', layer: seg.layer }
        }
      }
    }
    // 交点捕捉：只拿光标附近的线段两两求交，避免整图 O(n²)
    if (!best && data.entities) {
      const radius = maxDistWorld * 4
      const near = segmentsNear(segGrid, wx, wy, radius, visible).slice(0, 200)
      for (let i = 0; i < near.length; i += 1) {
        for (let j = i + 1; j < near.length; j += 1) {
          const p = segSegIntersect(near[i].a, near[i].b, near[j].a, near[j].b)
          if (!p) continue
          const d2 = (p[0] - wx) ** 2 + (p[1] - wy) ** 2
          if (d2 < bestSq) {
            bestSq = d2
            best = { x: p[0], y: p[1], kind: 'intersection', layer: near[i].layer }
          }
        }
      }
    }
    return best
  }

  const pickEntityAt = (wx: number, wy: number): CadEntity | null => {
    if (!data?.entities) return null
    const tol = 10 / viewRef.current.scale
    let best: CadEntity | null = null
    let bestDist = tol
    for (const ent of data.entities) {
      if (layerVis[ent.layer] === false) continue
      if (ent.kind === 'polyline') {
        for (let i = 0; i + 1 < ent.pts.length; i++) {
          const d = distPointToSeg(wx, wy, ent.pts[i][0], ent.pts[i][1], ent.pts[i + 1][0], ent.pts[i + 1][1]).dist
          if (d < bestDist) {
            bestDist = d
            best = ent
          }
        }
      } else if (ent.kind === 'circle' || ent.kind === 'arc') {
        const d = Math.abs(Math.hypot(wx - ent.cx, wy - ent.cy) - ent.r)
        if (d < bestDist) {
          bestDist = d
          best = ent
        }
      } else if (ent.kind === 'text') {
        const d = Math.hypot(wx - ent.x, wy - ent.y)
        if (d < bestDist * 2.5) {
          bestDist = d
          best = ent
        }
      }
    }
    return best
  }

  const handleWheel = (e: React.WheelEvent<HTMLCanvasElement>): void => {
    e.preventDefault()
    const rect = e.currentTarget.getBoundingClientRect()
    const sx = e.clientX - rect.left
    const sy = e.clientY - rect.top
    const [wxBefore, wyBefore] = screenToWorld(sx, sy)
    const factor = e.deltaY < 0 ? 1.18 : 1 / 1.18
    const nextScale = Math.min(500, Math.max(1e-5, viewRef.current.scale * factor))
    const w = rect.width
    const h = rect.height
    viewRef.current = {
      scale: nextScale,
      centerX: wxBefore - (sx - w / 2) / nextScale,
      centerY: wyBefore + (sy - h / 2) / nextScale
    }
    triggerRedraw()
  }

  const handleMouseDown = (e: React.MouseEvent<HTMLCanvasElement>): void => {
    const rect = e.currentTarget.getBoundingClientRect()
    const sx = e.clientX - rect.left
    const sy = e.clientY - rect.top
    const [wx, wy] = screenToWorld(sx, sy)

    if (toolMode === 'inspect' && e.button === 0) {
      setInspectedEntity(pickEntityAt(wx, wy))
      return
    }

    if (toolMode === 'measure' && e.button === 0) {
      const pt: [number, number] = hoverSnap ? [hoverSnap.x, hoverSnap.y] : [wx, wy]
      setMeasurePts((prev) => (prev.length >= 2 ? [pt] : [...prev, pt]))
      return
    }

    if (toolMode === 'area' && e.button === 0) {
      // 双击（detail>1）闭合当前多边形；闭合后再点一下开始新的一次测量
      if (e.detail > 1 && areaPts.length >= 3) {
        setAreaClosed(true)
        return
      }
      const pt: [number, number] = hoverSnap ? [hoverSnap.x, hoverSnap.y] : [wx, wy]
      if (areaClosed) {
        setAreaPts([pt])
        setAreaClosed(false)
      } else {
        setAreaPts((prev) => [...prev, pt])
      }
      return
    }

    if (toolMode === 'annotate' && e.button === 0) {
      setPendingBox(null)
      setDragStartWorld([wx, wy])
      return
    }

    panDragRef.current = {
      startX: e.clientX,
      startY: e.clientY,
      origCX: viewRef.current.centerX,
      origCY: viewRef.current.centerY
    }
  }

  const handleMouseMove = (e: React.MouseEvent<HTMLCanvasElement>): void => {
    const rect = e.currentTarget.getBoundingClientRect()
    const sx = e.clientX - rect.left
    const sy = e.clientY - rect.top
    const [wx, wy] = screenToWorld(sx, sy)
    setCursorWorld([wx, wy])

    if (panDragRef.current) {
      const dx = e.clientX - panDragRef.current.startX
      const dy = e.clientY - panDragRef.current.startY
      viewRef.current.centerX = panDragRef.current.origCX - dx / viewRef.current.scale
      viewRef.current.centerY = panDragRef.current.origCY + dy / viewRef.current.scale
      triggerRedraw()
      return
    }

    if (toolMode === 'measure' || toolMode === 'area' || snapEnabled) {
      setHoverSnap(findNearestSnap(wx, wy))
    }
  }

  const handleMouseUp = (e: React.MouseEvent<HTMLCanvasElement>): void => {
    if (panDragRef.current) {
      panDragRef.current = null
      return
    }
    if (toolMode === 'annotate' && dragStartWorld) {
      const rect = e.currentTarget.getBoundingClientRect()
      const [wx, wy] = screenToWorld(e.clientX - rect.left, e.clientY - rect.top)
      const x0 = Math.min(dragStartWorld[0], wx)
      const y0 = Math.min(dragStartWorld[1], wy)
      const x1 = Math.max(dragStartWorld[0], wx)
      const y1 = Math.max(dragStartWorld[1], wy)
      setDragStartWorld(null)
      if (Math.abs(x1 - x0) * viewRef.current.scale > 6 && Math.abs(y1 - y0) * viewRef.current.scale > 6) {
        setPendingBox({ x0, y0, x1, y1 })
      }
    }
  }

  const addBoxAnnotation = (): void => {
    if (!pendingBox || !noteInput.trim()) return
    setAnnotations((prev) => [
      ...prev,
      {
        id: `cad_ann_${Date.now()}`,
        ...pendingBox,
        note: noteInput.trim()
      }
    ])
    setPendingBox(null)
    setNoteInput('')
    setToolMode('pan')
  }

  const sendAnnotationsToChat = (): void => {
    if (annotations.length === 0) return
    const unit = data?.unitLabel ?? 'mm'
    const lines = annotations.map(
      (a, idx) =>
        `${idx + 1}. 图纸框选区域 --bbox ${Math.round(a.x0)},${Math.round(a.y0)},${Math.round(a.x1)},${Math.round(a.y1)} (${unit})：${a.note}`
    )
    onAttachAnnotations({
      title,
      path: filePath,
      count: annotations.length,
      text: lines.join('\n')
    })
  }

  if (loading) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center gap-2 text-xs text-zinc-500">
        <LoaderCircle className="w-5 h-5 animate-spin text-brand" />
        <span>正在转换并解析 CAD 图纸几何与图层…</span>
      </div>
    )
  }

  if (!data?.ok) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center p-6 text-center gap-2">
        <p className="text-xs text-rose-600 font-medium">{data?.error || '图纸解析失败'}</p>
        <p className="text-[11px] text-zinc-400">可点击右上角调用本机 AutoCAD 打开查看</p>
      </div>
    )
  }

  const measureInfo =
    measurePts.length === 2
      ? {
          dx: Math.abs(measurePts[1][0] - measurePts[0][0]),
          dy: Math.abs(measurePts[1][1] - measurePts[0][1]),
          dist: Math.hypot(
            measurePts[1][0] - measurePts[0][0],
            measurePts[1][1] - measurePts[0][1]
          )
        }
      : null

  // 面积测量：按 shoelace 公式算多边形面积，周长按闭合边累加
  const areaInfo = (() => {
    if (areaPts.length < 3) return null
    let twice = 0
    let perimeter = 0
    for (let i = 0; i < areaPts.length; i++) {
      const [x1, y1] = areaPts[i]
      const [x2, y2] = areaPts[(i + 1) % areaPts.length]
      twice += x1 * y2 - x2 * y1
      perimeter += Math.hypot(x2 - x1, y2 - y1)
    }
    return { area: Math.abs(twice) / 2, perimeter }
  })()

  return (
    <div className="flex-1 min-h-0 flex flex-col gap-2">
      {/* CAD 交互工具条 */}
      <CadToolbar
        data={data}
        toolMode={toolMode}
        setToolMode={setToolMode}
        setMeasurePts={setMeasurePts}
        setAreaPts={setAreaPts}
        setAreaClosed={setAreaClosed}
        snapEnabled={snapEnabled}
        setSnapEnabled={setSnapEnabled}
        fitView={fitView}
        searchOpen={searchOpen}
        setSearchOpen={setSearchOpen}
        layerPanelOpen={layerPanelOpen}
        setLayerPanelOpen={setLayerPanelOpen}
        setInspectedEntity={setInspectedEntity}
      />

      {/* 外部参照 / 缺失块告警：图面不完整必须说清楚，不能静默少画 */}
      {(() => {
        const missing = data.xrefsMissing ?? data.xrefs ?? []
        const loaded = data.xrefsLoaded ?? []
        const unresolved = data.unresolvedBlocks ?? []
        if (!missing.length && !unresolved.length) return null
        const names = [...missing, ...unresolved]
        return (
          <div className="px-2.5 py-1.5 rounded-lg bg-amber-500/15 border border-amber-500/50 text-[11px] text-amber-400 flex items-start gap-1.5">
            <Info className="w-3.5 h-3.5 shrink-0 mt-0.5" />
            <span>
              {loaded.length ? `已加载 ${loaded.length} 个外部参照；` : ''}
              {missing.length ? `${missing.length} 个外部参照未加载` : ''}
              {missing.length && unresolved.length ? '，' : ''}
              {unresolved.length ? `${unresolved.length} 个块引用缺少定义` : ''}
              ：{names.slice(0, 5).join('、')}
              {names.length > 5 ? ' 等' : ''}
              。图面可能不完整，请用本机 CAD 打开核对。
            </span>
          </div>
        )
      })()}

      {/* 图元截断告警横幅 */}
      {data.truncated && (
        <div className="px-2.5 py-1.5 rounded-lg bg-amber-500/15 border border-amber-500/50 text-[11px] text-amber-400 flex items-center gap-1.5">
          <Info className="w-3.5 h-3.5 shrink-0" />
          <span>图元超过 65000，仅显示部分内容，完整图纸请用本机 AutoCAD 打开查看</span>
        </div>
      )}

      {/* 主画布容器 */}
      <div
        ref={containerRef}
        className="relative flex-1 min-h-[320px] rounded-xl overflow-hidden border border-zinc-800 bg-[#141619]"
      >
        <canvas
          ref={canvasRef}
          onWheel={handleWheel}
          onMouseDown={handleMouseDown}
          onMouseMove={handleMouseMove}
          onMouseUp={handleMouseUp}
          className={clsx(
            'w-full h-full block',
            toolMode === 'pan' ? 'cursor-grab active:cursor-grabbing' : 'cursor-crosshair'
          )}
        />

        {/* 左下角实时坐标与捕捉提示 */}
        <div className="absolute left-2.5 bottom-2 px-2 py-0.5 rounded bg-black/65 text-[10px] font-mono text-zinc-300 pointer-events-none flex items-center gap-2">
          {cursorWorld && (
            <span>
              X:{Math.round(cursorWorld[0])} Y:{Math.round(cursorWorld[1])} {data.unitLabel}
            </span>
          )}
          {hoverSnap && (
            <span className="text-emerald-400">● {SNAP_LABELS[hoverSnap.kind]}</span>
          )}
        </div>

        {/* 文字搜索浮层 */}
        {searchOpen && (
          <div className="absolute right-2.5 top-2.5 z-10 w-64 rounded-lg bg-zinc-900/95 border border-zinc-700 shadow-lg text-[11px]">
            <div className="flex items-center gap-1 px-2 py-1.5 border-b border-zinc-800">
              <Search className="w-3 h-3 text-zinc-500" />
              <input
                autoFocus
                value={textQuery}
                onChange={(e) => setTextQuery(e.target.value)}
                placeholder="搜索图纸文字"
                className="flex-1 min-w-0 bg-transparent outline-none text-zinc-200 placeholder:text-zinc-500"
              />
              <button
                type="button"
                onClick={() => {
                  setSearchOpen(false)
                  setTextQuery('')
                }}
                className="text-zinc-400 hover:text-white cursor-pointer"
              >
                ×
              </button>
            </div>
            <div className="max-h-56 overflow-y-auto">
              {!textQuery.trim() ? (
                <div className="px-2 py-1.5 text-zinc-500">输入关键词后列出匹配文字</div>
              ) : textMatches.length === 0 ? (
                <div className="px-2 py-1.5 text-zinc-500">没有匹配文字</div>
              ) : (
                textMatches.map((m, idx) => (
                  <button
                    key={`${m.x}-${m.y}-${idx}`}
                    type="button"
                    onClick={() => focusOn(m.x, m.y, m.height)}
                    className="w-full text-left px-2 py-1 hover:bg-zinc-800 cursor-pointer flex items-center justify-between gap-2"
                  >
                    <span className="truncate text-zinc-200">{m.text}</span>
                    <span className="text-zinc-500 shrink-0">{m.layer}</span>
                  </button>
                ))
              )}
            </div>
          </div>
        )}

        {/* 面积测量结果浮窗 */}
        {toolMode === 'area' && areaInfo && (
          <div className="absolute left-2.5 top-2.5 rounded-lg bg-zinc-900/95 border border-emerald-500/50 px-3 py-2 text-[11px] text-zinc-100 shadow-lg space-y-0.5">
            <div className="font-semibold text-emerald-400">
              面积：{areaInfo.area.toFixed(1)} {data.unitLabel}²
            </div>
            <div className="text-zinc-300 font-mono text-[10px]">
              周长：{areaInfo.perimeter.toFixed(1)} {data.unitLabel} · {areaPts.length} 点
              {areaClosed ? ' · 已闭合' : ''}
            </div>
            {!areaClosed && <div className="text-zinc-500 text-[10px]">双击闭合 · 单击继续加点</div>}
          </div>
        )}

        {/* MeasureCard 测量结果浮窗 */}
        {measureInfo && (
          <div className="absolute left-2.5 top-2.5 rounded-lg bg-zinc-900/95 border border-orange-500/50 px-3 py-2 text-[11px] text-zinc-100 shadow-lg space-y-0.5">
            <div className="font-semibold text-orange-400">
              距离：{measureInfo.dist.toFixed(1)} {data.unitLabel}
            </div>
            <div className="text-zinc-400 font-mono text-[10px]">
              ΔX: {measureInfo.dx.toFixed(1)} · ΔY: {measureInfo.dy.toFixed(1)}
            </div>
          </div>
        )}

        {/* 图元属性检视浮窗 */}
        {toolMode === 'inspect' && inspectedEntity && (
          <div className="absolute left-2.5 top-2.5 rounded-xl bg-zinc-900/95 border border-indigo-500/50 px-3 py-2 text-[11px] text-zinc-100 shadow-lg max-w-64 space-y-1">
            <div className="flex items-center justify-between gap-2 text-indigo-300 font-semibold">
              <span>图元属性 ({inspectedEntity.kind})</span>
              <button
                type="button"
                onClick={() => setInspectedEntity(null)}
                className="text-zinc-400 hover:text-white cursor-pointer"
              >
                ×
              </button>
            </div>
            <div>图层：{inspectedEntity.layer}</div>
            {inspectedEntity.kind === 'text' && (
              <div className="text-zinc-300">文本：{inspectedEntity.text}</div>
            )}
            {(inspectedEntity.kind === 'circle' || inspectedEntity.kind === 'arc') && (
              <div className="font-mono text-[10px] text-zinc-300">
                半径 R={inspectedEntity.r.toFixed(1)} · 圆心({Math.round(inspectedEntity.cx)}, {Math.round(inspectedEntity.cy)})
              </div>
            )}
            {inspectedEntity.kind === 'polyline' && (
              <div className="font-mono text-[10px] text-zinc-300">
                顶点数：{inspectedEntity.pts.length} · {inspectedEntity.closed ? '闭合' : '开放'}
              </div>
            )}
          </div>
        )}

        {/* 待确认框选批注输入浮层 */}
        {pendingBox && (
          <div className="absolute inset-x-3 bottom-9 rounded-xl bg-zinc-900/95 border border-teal-500/60 p-2.5 shadow-xl space-y-2">
            <div className="text-[11px] text-teal-300 font-medium">
              输入该框选图纸区域的修改或审查要求：
            </div>
            <div className="flex items-center gap-1.5">
              <input
                type="text"
                autoFocus
                value={noteInput}
                onChange={(e) => setNoteInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') addBoxAnnotation()
                }}
                placeholder="例如：把这面非承重墙拆改后与客厅打通…"
                className="flex-1 px-2.5 py-1.5 rounded-lg bg-zinc-800 border border-zinc-700 text-xs text-white outline-none focus:border-teal-400"
              />
              <button
                type="button"
                onClick={() => setPendingBox(null)}
                className="px-2 py-1.5 rounded-lg text-xs text-zinc-400 hover:text-white cursor-pointer"
              >
                取消
              </button>
              <button
                type="button"
                onClick={addBoxAnnotation}
                className="px-3 py-1.5 rounded-lg bg-brand text-white text-xs font-medium hover:bg-brand-hover cursor-pointer"
              >
                添加
              </button>
            </div>
          </div>
        )}

        <CadLayerPanel
          data={data}
          layerPanelOpen={layerPanelOpen}
          layerVis={layerVis}
          setLayerVis={setLayerVis}
          layerSearch={layerSearch}
          setLayerSearch={setLayerSearch}
        />
      </div>

      {/* 底部已添加的图纸批注条与“加入对话”按钮 */}
      {annotations.length > 0 && (
        <div className="rounded-xl border border-brand-border bg-brand-soft p-2.5 space-y-1.5">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-brand-deep">
              已标记 {annotations.length} 处图纸批注
            </span>
            <button
              type="button"
              onClick={sendAnnotationsToChat}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-brand text-white text-xs font-medium hover:bg-brand-hover cursor-pointer"
            >
              <MessageSquarePlus className="w-3.5 h-3.5" />
              <span>加入对话</span>
            </button>
          </div>
          <div className="space-y-1 max-h-24 overflow-y-auto">
            {annotations.map((a, idx) => (
              <div key={a.id} className="flex items-center justify-between gap-2 text-[11px] text-zinc-700">
                <span className="truncate">
                  <strong className="text-brand">#{idx + 1}</strong> {a.note}
                </span>
                <button
                  type="button"
                  onClick={() => setAnnotations((prev) => prev.filter((x) => x.id !== a.id))}
                  className="text-zinc-400 hover:text-rose-600 cursor-pointer shrink-0"
                >
                  <Trash2 className="w-3 h-3" />
                </button>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}
