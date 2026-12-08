import type { BrushStroke, LocalEditSelection, NormRect } from '../../localEdit'

/** 局部修改的选区绘制与贴回合成（从 CanvasLocalEdit 外移，控制文件行数） */
/** 下一个落笔序号：矩形与笔刷共用 */
export const nextSeq = (sel: LocalEditSelection): number =>
  1 + Math.max(0, ...sel.rects.map((r) => r.seq ?? 0), ...sel.strokes.map((s) => s.seq ?? 0))

/**
 * 在任意尺度的 ctx 上按时间顺序画选区形状（归一化坐标 → 目标画布宽高换算）。
 * 画笔与橡皮按笔画先后逐条应用（per-stroke 合成模式），否则「先擦后画」的新笔画
 * 会被最后统一回放的旧橡皮轨迹抹掉。
 */
export function paintShapes(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  rects: NormRect[],
  strokes: BrushStroke[],
  ops: { paint: GlobalCompositeOperation; erase: GlobalCompositeOperation }
): void {
  // 矩形与笔刷合入同一条时间线（seq 升序，稳定排序；旧数据缺 seq 时矩形在前）
  const items: Array<{ seq: number; r?: NormRect; s?: BrushStroke }> = [
    ...rects.map((r) => ({ seq: r.seq ?? 0, r })),
    ...strokes.map((s) => ({ seq: s.seq ?? 0, s }))
  ].sort((a, b) => a.seq - b.seq)
  for (const it of items) {
    if (it.r) {
      ctx.globalCompositeOperation = ops.paint
      ctx.fillRect(it.r.x * w, it.r.y * h, it.r.w * w, it.r.h * h)
      continue
    }
    const s = it.s!
    ctx.globalCompositeOperation = s.erase ? ops.erase : ops.paint
    if (s.points.length === 0) continue
    ctx.lineWidth = Math.max(1, s.radius * 2 * w)
    ctx.lineCap = 'round'
    ctx.lineJoin = 'round'
    ctx.beginPath()
    s.points.forEach((p, i) => {
      if (i === 0) ctx.moveTo(p.x * w, p.y * h)
      else ctx.lineTo(p.x * w, p.y * h)
    })
    if (s.points.length === 1) {
      ctx.lineTo(s.points[0].x * w + 0.1, s.points[0].y * h + 0.1)
    }
    ctx.stroke()
  }
  ctx.globalCompositeOperation = 'source-over'
}

/** 选区 Alpha 的非透明像素包围盒（考虑橡皮擦除后的真实形状）；全透明返回 null */
export function alphaBBox(
  c: HTMLCanvasElement,
  within: { x: number; y: number; w: number; h: number }
): { x: number; y: number; w: number; h: number } | null {
  const cx = c.getContext('2d')
  if (!cx) return within
  const { data } = cx.getImageData(within.x, within.y, within.w, within.h)
  let minX = Infinity
  let minY = Infinity
  let maxX = -1
  let maxY = -1
  for (let y = 0; y < within.h; y++) {
    for (let x = 0; x < within.w; x++) {
      if (data[(y * within.w + x) * 4 + 3] > 8) {
        if (x < minX) minX = x
        if (x > maxX) maxX = x
        if (y < minY) minY = y
        if (y > maxY) maxY = y
      }
    }
  }
  if (maxX < 0) return null
  return { x: within.x + minX, y: within.y + minY, w: maxX - minX + 1, h: maxY - minY + 1 }
}

/**
 * 带选区形状的贴回：编辑图按 p 等比放进 bbox，再用选区 Alpha（模糊羽化）裁形，
 * 只替换真正涂抹/框选（且未被橡皮擦掉）的区域，其余像素保留原图。
 */
export function drawMaskedFeatheredEdit(
  ctx: CanvasRenderingContext2D,
  editImg: HTMLImageElement,
  maskImg: HTMLImageElement,
  bbox: { x: number; y: number; w: number; h: number },
  p: { dx: number; dy: number; dw: number; dh: number }
): void {
  const w = Math.max(1, bbox.w)
  const h = Math.max(1, bbox.h)
  const tmp = document.createElement('canvas')
  tmp.width = w
  tmp.height = h
  const tctx = tmp.getContext('2d')
  if (!tctx) return
  tctx.drawImage(editImg, p.dx - bbox.x, p.dy - bbox.y, p.dw, p.dh)
  const feather = Math.min(16, Math.max(8, Math.round(Math.min(w, h) * 0.04)))
  const mask = document.createElement('canvas')
  mask.width = w
  mask.height = h
  const mctx = mask.getContext('2d')
  if (!mctx) return
  mctx.filter = `blur(${feather / 2}px)`
  mctx.drawImage(maskImg, 0, 0, w, h)
  // contain 留白处没有编辑像素，再与编辑图实际落点求交，避免留白透出黑边
  mctx.filter = 'none'
  mctx.globalCompositeOperation = 'destination-in'
  mctx.fillRect(p.dx - bbox.x, p.dy - bbox.y, p.dw, p.dh)
  tctx.globalCompositeOperation = 'destination-in'
  tctx.drawImage(mask, 0, 0)
  ctx.drawImage(tmp, bbox.x, bbox.y)
}

/** 把编辑结果按 p 贴回原图：等比尺寸 + 边缘羽化，避免硬边接缝与拉伸畸变 */
export function drawFeatheredEdit(
  ctx: CanvasRenderingContext2D,
  editImg: HTMLImageElement,
  p: { dx: number; dy: number; dw: number; dh: number }
): void {
  const w = Math.max(1, Math.round(p.dw))
  const h = Math.max(1, Math.round(p.dh))
  const tmp = document.createElement('canvas')
  tmp.width = w
  tmp.height = h
  const tctx = tmp.getContext('2d')
  if (!tctx) return
  tctx.drawImage(editImg, 0, 0, w, h)
  const feather = Math.max(2, Math.round(Math.min(w, h) * 0.04))
  const mask = document.createElement('canvas')
  mask.width = w
  mask.height = h
  const mctx = mask.getContext('2d')
  if (!mctx) return
  mctx.filter = `blur(${feather}px)`
  mctx.fillStyle = '#fff'
  mctx.fillRect(feather, feather, Math.max(1, w - feather * 2), Math.max(1, h - feather * 2))
  tctx.globalCompositeOperation = 'destination-in'
  tctx.drawImage(mask, 0, 0)
  ctx.drawImage(tmp, p.dx, p.dy)
}
