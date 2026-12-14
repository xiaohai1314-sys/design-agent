import { useEffect } from 'react'
import type { CadPreviewResult } from '@shared/ipc'
import type { CadBoxAnnotation, CadToolMode, DynamicSnapPoint } from './cadViewerTypes'
import { cadScreenToWorld, cadWorldToScreen, type CadViewTransform } from './cadViewport'

interface UseCadCanvasRendererParams {
  filePath: string
  data: CadPreviewResult | null
  layerVis: Record<string, boolean>
  layerColorMap: Map<string, string>
  layerStyleKey: string
  renderTick: number
  annotations: CadBoxAnnotation[]
  pendingBox: { x0: number; y0: number; x1: number; y1: number } | null
  dragStartWorld: [number, number] | null
  cursorWorld: [number, number] | null
  measurePts: Array<[number, number]>
  areaPts: Array<[number, number]>
  areaClosed: boolean
  hoverSnap: DynamicSnapPoint | null
  toolMode: CadToolMode
  snapEnabled: boolean
  canvasRef: { current: HTMLCanvasElement | null }
  containerRef: { current: HTMLDivElement | null }
  staticCanvasRef: { current: HTMLCanvasElement | null }
  staticKeyRef: { current: string }
  viewRef: { current: CadViewTransform }
  panDragRef: {
    current: { startX: number; startY: number; origCX: number; origCY: number } | null
  }
  dataVersionRef: { current: number }
}

export function useCadCanvasRenderer({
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
}: UseCadCanvasRendererParams): void {
  const screenToWorld = (sx: number, sy: number): [number, number] =>
    cadScreenToWorld(canvasRef.current, viewRef.current, sx, sy)
  const worldToScreen = (wx: number, wy: number, w: number, h: number): [number, number] =>
    cadWorldToScreen(viewRef.current, wx, wy, w, h)

  // Canvas 主渲染循环
  useEffect(() => {
    const canvas = canvasRef.current
    const container = containerRef.current
    if (!canvas || !container || !data?.ok || !data.entities) return

    const dpr = window.devicePixelRatio || 1
    const w = container.clientWidth
    const h = container.clientHeight
    if (w <= 0 || h <= 0) return

    // 只在尺寸变化时重设缓冲：每帧重设 canvas.width 会重新分配整块缓冲
    const nextW = Math.floor(w * dpr)
    const nextH = Math.floor(h * dpr)
    if (canvas.width !== nextW || canvas.height !== nextH) {
      canvas.width = nextW
      canvas.height = nextH
    }
    const ctx = canvas.getContext('2d')
    if (!ctx) return

    // ---- 静态图纸层：按「视口 + 图层可见性 + 数据版本」缓存到离屏 canvas ----
    // 大图每次鼠标移动都全量重绘 65k 图元会卡死；叠层（批注/测量/捕捉/十字线）
    // 每次重画，图元只在缩放/平移/图层切换/数据更新时重绘
    const { scale } = viewRef.current
    const [vpMinX, vpMaxY] = screenToWorld(-40, -40)
    const [vpMaxX, vpMinY] = screenToWorld(w + 40, h + 40)
    const staticKey = `${filePath}|${dataVersionRef.current}|${w}x${h}@${dpr}|${viewRef.current.centerX},${viewRef.current.centerY},${scale}|${layerStyleKey}`
    let staticCanvas = staticCanvasRef.current
    if (!staticCanvas || staticKeyRef.current !== staticKey) {
      const off = document.createElement('canvas')
      off.width = canvas.width
      off.height = canvas.height
      const octx = off.getContext('2d')
      if (!octx) return
      octx.setTransform(dpr, 0, 0, dpr, 0, 0)
      octx.fillStyle = '#141619'
      octx.fillRect(0, 0, w, h)
      octx.lineWidth = 1

      for (const ent of data.entities) {
        if (layerVis[ent.layer] === false) continue
        const stroke = ent.color ?? layerColorMap.get(ent.layer) ?? '#e4e4e7'

        if (ent.kind === 'polyline') {
          if (ent.pts.length < 2) continue
          // 视口裁剪：折线包围盒完全在视口外（含 40px 余量）跳过，避免大图全量重绘
          let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
          for (const [px, py] of ent.pts) {
            if (px < minX) minX = px
            if (px > maxX) maxX = px
            if (py < minY) minY = py
            if (py > maxY) maxY = py
          }
          if (maxX < vpMinX || minX > vpMaxX || maxY < vpMinY || minY > vpMaxY) continue
          octx.strokeStyle = stroke
          if (ent.dashed) octx.setLineDash([6, 4])
          else octx.setLineDash([])

          octx.beginPath()
          const [sx0, sy0] = worldToScreen(ent.pts[0][0], ent.pts[0][1], w, h)
          octx.moveTo(sx0, sy0)
          for (let k = 1; k < ent.pts.length; k++) {
            const [sx, sy] = worldToScreen(ent.pts[k][0], ent.pts[k][1], w, h)
            octx.lineTo(sx, sy)
          }
          if (ent.closed) octx.closePath()
          octx.stroke()
        } else if (ent.kind === 'circle') {
          const sr = ent.r * scale
          if (sr < 0.4) continue
          const [cx, cy] = worldToScreen(ent.cx, ent.cy, w, h)
          if (cx + sr < 0 || cx - sr > w || cy + sr < 0 || cy - sr > h) continue
          octx.setLineDash([])
          octx.strokeStyle = stroke
          octx.beginPath()
          octx.arc(cx, cy, sr, 0, Math.PI * 2)
          octx.stroke()
        } else if (ent.kind === 'arc') {
          const sr = ent.r * scale
          if (sr < 0.4) continue
          const [cx, cy] = worldToScreen(ent.cx, ent.cy, w, h)
          // 弧的包围盒取圆包围盒（半径 + 2px 余量），足够保守的视口裁剪
          if (cx + sr + 2 < 0 || cx - sr - 2 > w || cy + sr + 2 < 0 || cy - sr - 2 > h) continue
          octx.setLineDash([])
          octx.strokeStyle = stroke
          octx.beginPath()
          // Canvas Y 轴向下，DXF 逆时针角度映射为负角逆时针绘制
          octx.arc(cx, cy, sr, -ent.startAngle, -ent.endAngle, true)
          octx.stroke()
        } else if (ent.kind === 'text') {
          const pxH = ent.height * scale
          if (pxH < 5 || pxH > 200) continue
          const [tx, ty] = worldToScreen(ent.x, ent.y, w, h)
          if (tx < -150 || tx > w + 150 || ty < -60 || ty > h + 60) continue
          octx.save()
          octx.translate(tx, ty)
          if (ent.rotation) octx.rotate((-ent.rotation * Math.PI) / 180)
          octx.fillStyle = stroke
          octx.font = `${Math.min(28, Math.max(8, Math.round(pxH)))}px sans-serif`
          octx.fillText(ent.text, 0, 0)
          octx.restore()
        }
      }

      octx.setLineDash([])
      staticCanvasRef.current = off
      staticKeyRef.current = staticKey
      staticCanvas = off
    }
    // 主画布：先贴静态层（设备像素 1:1），再在 CSS 像素坐标系画交互叠层
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.drawImage(staticCanvas, 0, 0)
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.lineWidth = 1

    // 绘制已保存的批注框
    annotations.forEach((ann, idx) => {
      const [sx0, sy0] = worldToScreen(ann.x0, ann.y0, w, h)
      const [sx1, sy1] = worldToScreen(ann.x1, ann.y1, w, h)
      const left = Math.min(sx0, sx1)
      const top = Math.min(sy0, sy1)
      const bw = Math.abs(sx1 - sx0)
      const bh = Math.abs(sy1 - sy0)
      ctx.fillStyle = 'rgba(59, 130, 246, 0.16)'
      ctx.strokeStyle = '#60a5fa'
      ctx.lineWidth = 1.5
      ctx.fillRect(left, top, bw, bh)
      ctx.strokeRect(left, top, bw, bh)

      ctx.fillStyle = '#2563eb'
      ctx.fillRect(left, top - 18, 22, 18)
      ctx.fillStyle = '#ffffff'
      ctx.font = 'bold 11px sans-serif'
      ctx.fillText(`#${idx + 1}`, left + 4, top - 5)
    })

    // 绘制正在拉框的待填批注区域
    const boxToDraw =
      pendingBox ??
      (dragStartWorld && cursorWorld
        ? {
            x0: dragStartWorld[0],
            y0: dragStartWorld[1],
            x1: cursorWorld[0],
            y1: cursorWorld[1]
          }
        : null)

    if (boxToDraw) {
      const [sx0, sy0] = worldToScreen(boxToDraw.x0, boxToDraw.y0, w, h)
      const [sx1, sy1] = worldToScreen(boxToDraw.x1, boxToDraw.y1, w, h)
      ctx.strokeStyle = '#fbbf24'
      ctx.lineWidth = 1.5
      ctx.setLineDash([5, 3])
      ctx.strokeRect(
        Math.min(sx0, sx1),
        Math.min(sy0, sy1),
        Math.abs(sx1 - sx0),
        Math.abs(sy1 - sy0)
      )
      ctx.setLineDash([])
    }

    // 绘制测量线
    if (measurePts.length >= 1) {
      const p0 = measurePts[0]
      const p1 = measurePts[1] ?? (hoverSnap ? [hoverSnap.x, hoverSnap.y] : cursorWorld)
      const [sx0, sy0] = worldToScreen(p0[0], p0[1], w, h)
      ctx.fillStyle = '#f97316'
      ctx.beginPath()
      ctx.arc(sx0, sy0, 4, 0, Math.PI * 2)
      ctx.fill()

      if (p1) {
        const [sx1, sy1] = worldToScreen(p1[0], p1[1], w, h)
        ctx.strokeStyle = '#f97316'
        ctx.lineWidth = 1.5
        ctx.setLineDash([4, 3])
        ctx.beginPath()
        ctx.moveTo(sx0, sy0)
        ctx.lineTo(sx1, sy1)
        ctx.stroke()
        ctx.setLineDash([])

        ctx.beginPath()
        ctx.arc(sx1, sy1, 4, 0, Math.PI * 2)
        ctx.fill()
      }
    }

    // 绘制面积测量多边形
    if (toolMode === 'area' && areaPts.length > 0) {
      const pts = [...areaPts]
      if (!areaClosed) {
        const preview: [number, number] | null = hoverSnap
          ? [hoverSnap.x, hoverSnap.y]
          : cursorWorld
        if (preview) pts.push(preview)
      }
      if (pts.length >= 2) {
        ctx.beginPath()
        const [sx0, sy0] = worldToScreen(pts[0][0], pts[0][1], w, h)
        ctx.moveTo(sx0, sy0)
        for (let i = 1; i < pts.length; i++) {
          const [sx, sy] = worldToScreen(pts[i][0], pts[i][1], w, h)
          ctx.lineTo(sx, sy)
        }
        if (areaClosed || areaPts.length >= 3) ctx.closePath()
        if (areaPts.length >= 3) {
          ctx.fillStyle = 'rgba(16, 185, 129, 0.16)'
          ctx.fill()
        }
        ctx.strokeStyle = '#10b981'
        ctx.lineWidth = 1.5
        ctx.stroke()
      }
      for (const [px, py] of areaPts) {
        const [sx, sy] = worldToScreen(px, py, w, h)
        ctx.fillStyle = '#10b981'
        ctx.beginPath()
        ctx.arc(sx, sy, 3.5, 0, Math.PI * 2)
        ctx.fill()
      }
    }

    // 绘制捕捉特征点标记（端点方框 / 中点三角 / 圆心圆圈）
    if (hoverSnap && (toolMode === 'measure' || snapEnabled)) {
      const [hx, hy] = worldToScreen(hoverSnap.x, hoverSnap.y, w, h)
      ctx.lineWidth = 2
      if (hoverSnap.kind === 'endpoint') {
        ctx.strokeStyle = '#22c55e'
        ctx.strokeRect(hx - 5, hy - 5, 10, 10)
      } else if (hoverSnap.kind === 'midpoint') {
        ctx.strokeStyle = '#06b6d4'
        ctx.beginPath()
        ctx.moveTo(hx, hy - 6)
        ctx.lineTo(hx - 6, hy + 5)
        ctx.lineTo(hx + 6, hy + 5)
        ctx.closePath()
        ctx.stroke()
      } else if (hoverSnap.kind === 'intersection') {
        // 交点用叉号，和圆心圆圈区分开
        ctx.strokeStyle = '#f472b6'
        ctx.beginPath()
        ctx.moveTo(hx - 5, hy - 5)
        ctx.lineTo(hx + 5, hy + 5)
        ctx.moveTo(hx + 5, hy - 5)
        ctx.lineTo(hx - 5, hy + 5)
        ctx.stroke()
      } else {
        ctx.strokeStyle = '#eab308'
        ctx.beginPath()
        ctx.arc(hx, hy, 5, 0, Math.PI * 2)
        ctx.stroke()
      }
    }

    // 十字光标叠层：贯穿画布的十字线 + 中心拾取框
    if (cursorWorld && !panDragRef.current) {
      const [cx, cy] = worldToScreen(cursorWorld[0], cursorWorld[1], w, h)
      ctx.save()
      ctx.lineWidth = 1
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.45)'
      ctx.beginPath()
      ctx.moveTo(0, cy)
      ctx.lineTo(w, cy)
      ctx.moveTo(cx, 0)
      ctx.lineTo(cx, h)
      ctx.stroke()
      // 拾取框：开捕捉时略大，便于对齐
      const box = snapEnabled ? 9 : 6
      ctx.strokeStyle = 'rgba(226, 232, 240, 0.85)'
      ctx.strokeRect(cx - box, cy - box, box * 2, box * 2)
      ctx.restore()
    }

    // UCS 坐标轴图标：二维视图不旋转，X 恒朝右、Y 恒朝上
    {
      const ox = 36
      const oy = h - 36
      const len = 24
      ctx.save()
      ctx.lineWidth = 2
      ctx.strokeStyle = '#ef4444'
      ctx.beginPath()
      ctx.moveTo(ox, oy)
      ctx.lineTo(ox + len, oy)
      ctx.stroke()
      ctx.strokeStyle = '#22c55e'
      ctx.beginPath()
      ctx.moveTo(ox, oy)
      ctx.lineTo(ox, oy - len)
      ctx.stroke()
      ctx.font = '11px ui-sans-serif, system-ui, sans-serif'
      ctx.fillStyle = '#ef4444'
      ctx.fillText('X', ox + len + 4, oy + 4)
      ctx.fillStyle = '#22c55e'
      ctx.fillText('Y', ox - 5, oy - len - 5)
      ctx.restore()
    }
  }, [
    data,
    layerVis,
    layerColorMap,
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
    snapEnabled
  ])
}
