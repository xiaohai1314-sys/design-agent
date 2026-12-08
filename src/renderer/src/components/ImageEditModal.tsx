import React, { useCallback, useEffect, useRef, useState } from 'react'
import { Brush, Check, Eraser, RotateCcw, Square, Undo2, X, ZoomIn, ZoomOut } from 'lucide-react'
import clsx from 'clsx'
import { Button } from './ui/Button'

interface ImageEditModalProps {
  hint: string
  imagePath: string
  rootDir?: string
  onConfirm: (result: { imagePath: string; maskPath?: string }) => Promise<void>
  onCancel: () => Promise<void>
}

/** 归一化坐标（0..1）的标注图形：与原图分辨率解耦，导出时按原图尺寸重绘 */
type AnnotationShape =
  | { type: 'brush'; size: number; points: Array<{ x: number; y: number }>; erase?: boolean }
  | { type: 'rect'; x0: number; y0: number; x1: number; y1: number }

const PREVIEW_BRUSH = 'rgba(239, 68, 68, 0.78)'
const PREVIEW_RECT_FILL = 'rgba(239, 68, 68, 0.22)'
const PREVIEW_RECT_STROKE = 'rgba(239, 68, 68, 0.95)'

/**
 * 把归一化图形画到任意尺寸的画布。
 * preview=true 用半透明红笔（供人眼/看图确认选区）；false 用全不透明白（供 mask 抠除透明区）。
 * 橡皮笔画是「反向」图形：预览时从选区里擦掉（destination-out），导出 mask 时把白色补回（source-over）。
 */
function paintAnnotationShapes(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  shapes: AnnotationShape[],
  preview: boolean
): void {
  ctx.save()
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'
  ctx.globalAlpha = 1
  for (const s of shapes) {
    const erase = s.type === 'brush' && s.erase === true
    // 预览：正常图形 source-over、橡皮 destination-out；mask：正常图形 destination-out、橡皮 source-over
    ctx.globalCompositeOperation = preview
      ? erase
        ? 'destination-out'
        : 'source-over'
      : erase
        ? 'source-over'
        : 'destination-out'
    if (s.type === 'brush') {
      if (s.points.length === 0) continue
      const stroke = preview ? (erase ? '#ffffff' : PREVIEW_BRUSH) : '#ffffff'
      const lw = Math.max(1, s.size * w)
      ctx.strokeStyle = stroke
      ctx.fillStyle = stroke
      ctx.lineWidth = lw
      if (s.points.length === 1) {
        ctx.beginPath()
        ctx.arc(s.points[0].x * w, s.points[0].y * h, lw / 2, 0, Math.PI * 2)
        ctx.fill()
        continue
      }
      ctx.beginPath()
      ctx.moveTo(s.points[0].x * w, s.points[0].y * h)
      for (let i = 1; i < s.points.length; i++) ctx.lineTo(s.points[i].x * w, s.points[i].y * h)
      ctx.stroke()
    } else {
      const x = Math.min(s.x0, s.x1) * w
      const y = Math.min(s.y0, s.y1) * h
      const rw = Math.abs(s.x1 - s.x0) * w
      const rh = Math.abs(s.y1 - s.y0) * h
      if (preview) {
        ctx.fillStyle = PREVIEW_RECT_FILL
        ctx.fillRect(x, y, rw, rh)
        ctx.strokeStyle = PREVIEW_RECT_STROKE
        ctx.lineWidth = Math.max(1, 0.004 * w)
        ctx.strokeRect(x, y, rw, rh)
      } else {
        ctx.fillStyle = '#ffffff'
        ctx.fillRect(x, y, rw, rh)
      }
    }
  }
  ctx.restore()
}

export const ImageEditModal: React.FC<ImageEditModalProps> = ({
  hint,
  imagePath,
  rootDir,
  onConfirm,
  onCancel
}) => {
  const [baseDataUrl, setBaseDataUrl] = useState<string | null>(null)
  const [mode, setMode] = useState<'brush' | 'rect' | 'erase'>('brush')
  const [brushSize, setBrushSize] = useState(18)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [zoom, setZoom] = useState(1)
  const [pan, setPan] = useState({ x: 0, y: 0 })
  /** 已落笔图形数：撤销按钮可用性与状态刷新用 */
  const [shapeCount, setShapeCount] = useState(0)

  const baseCanvasRef = useRef<HTMLCanvasElement | null>(null)
  const drawCanvasRef = useRef<HTMLCanvasElement | null>(null)
  const baseImgRef = useRef<HTMLImageElement | null>(null)
  const shapesRef = useRef<AnnotationShape[]>([])
  const activeShapeRef = useRef<AnnotationShape | null>(null)
  const drawingRef = useRef<{ active: boolean }>({ active: false })
  const panningRef = useRef<{
    active: boolean
    startX: number
    startY: number
    originX: number
    originY: number
  } | null>(null)

  useEffect(() => {
    let cancelled = false
    window.designAgent.files
      .readPreview(imagePath)
      .then((res) => {
        if (!cancelled) {
          if (res.kind === 'image' && res.content) setBaseDataUrl(res.content)
          else setError('无法读取底图进行标注')
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err))
      })
    return () => {
      cancelled = true
    }
  }, [imagePath])

  useEffect(() => {
    if (!baseDataUrl) return
    const img = new Image()
    img.onload = () => {
      const bCanvas = baseCanvasRef.current
      const dCanvas = drawCanvasRef.current
      if (!bCanvas || !dCanvas) return
      baseImgRef.current = img
      const maxW = 820
      const maxH = 520
      const ratio = Math.min(1, maxW / img.width, maxH / img.height)
      const w = Math.max(1, Math.round(img.width * ratio))
      const h = Math.max(1, Math.round(img.height * ratio))
      bCanvas.width = w
      bCanvas.height = h
      dCanvas.width = w
      dCanvas.height = h
      const bCtx = bCanvas.getContext('2d')
      bCtx?.drawImage(img, 0, 0, w, h)
    }
    img.src = baseDataUrl
  }, [baseDataUrl])

  const redrawOverlay = (): void => {
    const dCanvas = drawCanvasRef.current
    const ctx = dCanvas?.getContext('2d')
    if (!dCanvas || !ctx) return
    ctx.clearRect(0, 0, dCanvas.width, dCanvas.height)
    const shapes = activeShapeRef.current
      ? [...shapesRef.current, activeShapeRef.current]
      : shapesRef.current
    paintAnnotationShapes(ctx, dCanvas.width, dCanvas.height, shapes, true)
  }

  const clearOverlay = (): void => {
    shapesRef.current = []
    activeShapeRef.current = null
    drawingRef.current.active = false
    setShapeCount(0)
    redrawOverlay()
  }

  /** 撤销上一笔（橡皮笔画也按一笔回退） */
  const undoLast = useCallback((): void => {
    if (shapesRef.current.length === 0) return
    shapesRef.current.pop()
    activeShapeRef.current = null
    drawingRef.current.active = false
    setShapeCount(shapesRef.current.length)
    const dCanvas = drawCanvasRef.current
    const ctx = dCanvas?.getContext('2d')
    if (!dCanvas || !ctx) return
    ctx.clearRect(0, 0, dCanvas.width, dCanvas.height)
    paintAnnotationShapes(ctx, dCanvas.width, dCanvas.height, shapesRef.current, true)
  }, [])

  // Esc 关闭、Ctrl/⌘+Z 撤销
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.preventDefault()
        if (!submitting) void onCancel()
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault()
        undoLast()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onCancel, submitting, undoLast])

  const clampZoom = (z: number): number => Math.min(4, Math.max(1, z))

  const onWheel = (e: React.WheelEvent<HTMLDivElement>): void => {
    // 滚轮缩放；缩回 1× 时顺带归位平移
    e.preventDefault()
    const next = clampZoom(zoom * (e.deltaY < 0 ? 1.15 : 1 / 1.15))
    setZoom(next)
    if (next === 1) setPan({ x: 0, y: 0 })
  }

  const getNormalizedCoords = (
    e: React.MouseEvent<HTMLCanvasElement>
  ): { x: number; y: number } => {
    const c = e.currentTarget
    const rect = c.getBoundingClientRect()
    return {
      x: (e.clientX - rect.left) / rect.width,
      y: (e.clientY - rect.top) / rect.height
    }
  }

  const onMouseDown = (e: React.MouseEvent<HTMLCanvasElement>): void => {
    const dCanvas = drawCanvasRef.current
    if (!dCanvas) return
    // 中键拖拽平移（缩放后浏览大图）
    if (e.button === 1) {
      e.preventDefault()
      panningRef.current = {
        active: true,
        startX: e.clientX,
        startY: e.clientY,
        originX: pan.x,
        originY: pan.y
      }
      return
    }
    if (e.button !== 0) return
    const p = getNormalizedCoords(e)
    drawingRef.current = { active: true }
    if (mode === 'rect') {
      activeShapeRef.current = { type: 'rect', x0: p.x, y0: p.y, x1: p.x, y1: p.y }
    } else {
      activeShapeRef.current = {
        type: 'brush',
        size: brushSize / Math.max(1, dCanvas.width),
        points: [p],
        ...(mode === 'erase' ? { erase: true } : {})
      }
    }
    redrawOverlay()
  }

  const onMouseMove = (e: React.MouseEvent<HTMLCanvasElement>): void => {
    const panning = panningRef.current
    if (panning?.active) {
      setPan({
        x: panning.originX + (e.clientX - panning.startX),
        y: panning.originY + (e.clientY - panning.startY)
      })
      return
    }
    if (!drawingRef.current.active) return
    const active = activeShapeRef.current
    if (!active) return
    const p = getNormalizedCoords(e)
    if (active.type === 'brush') {
      active.points.push(p)
    } else {
      active.x1 = p.x
      active.y1 = p.y
    }
    redrawOverlay()
  }

  const onMouseUp = (): void => {
    if (panningRef.current?.active) {
      panningRef.current = null
      return
    }
    if (!drawingRef.current.active) return
    drawingRef.current.active = false
    const active = activeShapeRef.current
    activeShapeRef.current = null
    if (!active) return
    const hasArea =
      active.type === 'brush'
        ? active.points.length > 0
        : Math.abs(active.x1 - active.x0) > 0.002 && Math.abs(active.y1 - active.y0) > 0.002
    if (hasArea) {
      shapesRef.current.push(active)
      setShapeCount(shapesRef.current.length)
    }
    redrawOverlay()
  }

  const handleConfirm = async (): Promise<void> => {
    const img = baseImgRef.current
    const shapes = shapesRef.current
    if (!img || !img.naturalWidth) {
      setError('底图尚未加载完成')
      return
    }
    setSubmitting(true)
    try {
      const W = img.naturalWidth
      const H = img.naturalHeight
      // 1) 原分辨率标注预览图（原图 + 半透明红笔），供 agent 看图确认选区
      const merged = document.createElement('canvas')
      merged.width = W
      merged.height = H
      const mCtx = merged.getContext('2d')!
      mCtx.drawImage(img, 0, 0, W, H)
      paintAnnotationShapes(mCtx, W, H, shapes, true)
      const dataUrl = merged.toDataURL('image/png')
      // 2) 原分辨率独立透明 mask：全不透明白底，把选区抠成透明（OpenAI 约定：透明区=待编辑区）
      let maskDataUrl: string | undefined
      if (shapes.length > 0) {
        const mask = document.createElement('canvas')
        mask.width = W
        mask.height = H
        const kCtx = mask.getContext('2d')!
        kCtx.fillStyle = '#ffffff'
        kCtx.fillRect(0, 0, W, H)
        kCtx.globalCompositeOperation = 'destination-out'
        paintAnnotationShapes(kCtx, W, H, shapes, false)
        kCtx.globalCompositeOperation = 'source-over'
        maskDataUrl = mask.toDataURL('image/png')
      }
      const saved = await window.designAgent.agent.saveAnnotatedImage({
        sourcePath: imagePath,
        dataUrl,
        ...(maskDataUrl ? { maskDataUrl } : {}),
        rootDir
      })
      await onConfirm(saved)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
      setSubmitting(false)
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4">
      <div className="da-modal-enter rounded-modal bg-surface border border-line shadow-modal overflow-hidden flex flex-col max-w-4xl w-full max-h-[90vh]">
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-line bg-surface-muted/70">
          <div>
            <div className="text-xs font-semibold text-brand">图片局部涂抹 / 框选标注</div>
            <div className="text-sm font-semibold text-ink mt-0.5">{hint}</div>
          </div>
          <button
            type="button"
            onClick={() => void onCancel()}
            className="p-1.5 rounded-lg text-muted-ink hover:text-ink hover:bg-surface-hover cursor-pointer transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex items-center justify-between px-4 py-2 border-b border-line text-xs">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setMode('brush')}
              className={clsx(
                'inline-flex items-center gap-1.5 px-3 py-1 rounded-control font-medium cursor-pointer transition-colors',
                mode === 'brush' ? 'bg-shade-strong text-white' : 'bg-surface-hover text-secondary-ink'
              )}
            >
              <Brush className="w-3.5 h-3.5" />
              <span>画笔涂抹</span>
            </button>
            <button
              type="button"
              onClick={() => setMode('rect')}
              className={clsx(
                'inline-flex items-center gap-1.5 px-3 py-1 rounded-control font-medium cursor-pointer transition-colors',
                mode === 'rect' ? 'bg-shade-strong text-white' : 'bg-surface-hover text-secondary-ink'
              )}
            >
              <Square className="w-3.5 h-3.5" />
              <span>矩形框选</span>
            </button>
            <button
              type="button"
              onClick={() => setMode('erase')}
              className={clsx(
                'inline-flex items-center gap-1.5 px-3 py-1 rounded-control font-medium cursor-pointer transition-colors',
                mode === 'erase' ? 'bg-shade-strong text-white' : 'bg-surface-hover text-secondary-ink'
              )}
            >
              <Eraser className="w-3.5 h-3.5" />
              <span>橡皮擦</span>
            </button>
            {mode !== 'rect' && (
              <label className="flex items-center gap-2 ml-2 text-muted-ink">
                <span>笔刷大小</span>
                <input
                  type="range"
                  min={6}
                  max={48}
                  value={brushSize}
                  onChange={(e) => setBrushSize(Number(e.target.value))}
                  className="w-24"
                />
              </label>
            )}
          </div>

          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={undoLast}
              disabled={shapeCount === 0}
              title="撤销上一笔（Ctrl+Z）"
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-control text-muted-ink hover:bg-surface-hover cursor-pointer transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
            >
              <Undo2 className="w-3.5 h-3.5" />
              <span>撤销</span>
            </button>
            <button
              type="button"
              onClick={clearOverlay}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-control text-muted-ink hover:bg-surface-hover cursor-pointer transition-colors"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>清空重画</span>
            </button>
            <span className="w-px h-4 bg-line mx-1" />
            <button
              type="button"
              onClick={() => setZoom((z) => clampZoom(z / 1.25))}
              title="缩小（滚轮也可缩放）"
              className="p-1.5 rounded-control text-muted-ink hover:bg-surface-hover cursor-pointer transition-colors"
            >
              <ZoomOut className="w-3.5 h-3.5" />
            </button>
            <span className="text-muted-ink tabular-nums w-10 text-center">{Math.round(zoom * 100)}%</span>
            <button
              type="button"
              onClick={() => setZoom((z) => clampZoom(z * 1.25))}
              title="放大（滚轮也可缩放）"
              className="p-1.5 rounded-control text-muted-ink hover:bg-surface-hover cursor-pointer transition-colors"
            >
              <ZoomIn className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        <div
          className="flex-1 min-h-0 overflow-hidden bg-zinc-900 p-4 flex items-center justify-center"
          onWheel={onWheel}
        >
          {error ? (
            <div className="text-xs text-rose-400">{error}</div>
          ) : (
            <div
              className="relative inline-block shadow-lg"
              style={{
                transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
                transformOrigin: 'center center'
              }}
            >
              <canvas ref={baseCanvasRef} className="block rounded" />
              <canvas
                ref={drawCanvasRef}
                onMouseDown={onMouseDown}
                onMouseMove={onMouseMove}
                onMouseUp={onMouseUp}
                onMouseLeave={onMouseUp}
                onContextMenu={(e) => e.preventDefault()}
                className={clsx(
                  'absolute inset-0 rounded',
                  zoom > 1 ? 'cursor-move' : 'cursor-crosshair'
                )}
              />
            </div>
          )}
        </div>

        <div className="flex items-center justify-between gap-2.5 px-5 py-3 border-t border-line bg-surface-muted/70">
          <span className="text-[11px] text-subtle-ink">
            滚轮缩放 · 中键拖拽平移 · Ctrl+Z 撤销 · Esc 取消
          </span>
          <div className="flex items-center gap-2.5">
            <Button variant="secondary" size="sm" onClick={() => void onCancel()}>
              取消标注
            </Button>
            <Button
              variant="primary"
              size="sm"
              disabled={submitting || Boolean(error)}
              onClick={() => void handleConfirm()}
            >
              <Check className="w-3.5 h-3.5" />
              <span>{submitting ? '正在提交…' : '确认提交标注'}</span>
            </Button>
          </div>
        </div>
      </div>
    </div>
  )
}
