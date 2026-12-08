import React, { useCallback, useEffect, useRef, useState } from 'react'
import type { EyedropperCapturePayload } from '@shared/ipc'

const SAMPLE = 11
const ZOOM = 12
const MAG_SIZE = SAMPLE * ZOOM

function toHex(r: number, g: number, b: number): string {
  return (
    '#' +
    [r, g, b]
      .map((v) => v.toString(16).padStart(2, '0'))
      .join('')
      .toUpperCase()
  )
}

/**
 * 全局取色器的覆盖层：主进程截好屏幕后打开本窗口，这里只负责显示、放大与采样。
 * 采样走隐藏 canvas 的真实像素，显示按逻辑像素铺满，因此高 DPI 下也能取准。
 */
export const EyedropperOverlay: React.FC = () => {
  const [capture, setCapture] = useState<EyedropperCapturePayload | null>(null)
  const [hex, setHex] = useState('#000000')
  const [pos, setPos] = useState({ x: 0, y: 0 })
  // 放大镜里「实际采样像素」在 11×11 窗口内的位置：贴边时窗口会被夹紧，十字中心不再居中
  const [center, setCenter] = useState({ x: Math.floor(SAMPLE / 2), y: Math.floor(SAMPLE / 2) })
  const [ready, setReady] = useState(false)
  const [picked, setPicked] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const sourceRef = useRef<HTMLCanvasElement | null>(null)
  const magRef = useRef<HTMLCanvasElement | null>(null)

  const sampleAt = useCallback(
    (x: number, y: number) => {
      const src = sourceRef.current
      const mag = magRef.current
      if (!src || !mag || !capture || src.width === 0 || src.height === 0) return
      const ctx = src.getContext('2d', { willReadFrequently: true })
      const magCtx = mag.getContext('2d')
      if (!ctx || !magCtx) return

      const ratioX = src.width / capture.display.width
      const ratioY = src.height / capture.display.height
      const px = Math.min(src.width - 1, Math.max(0, Math.round(x * ratioX)))
      const py = Math.min(src.height - 1, Math.max(0, Math.round(y * ratioY)))
      const half = Math.floor(SAMPLE / 2)
      const sx = Math.min(Math.max(px - half, 0), Math.max(src.width - SAMPLE, 0))
      const sy = Math.min(Math.max(py - half, 0), Math.max(src.height - SAMPLE, 0))
      const data = ctx.getImageData(sx, sy, SAMPLE, SAMPLE).data

      const cx = px - sx
      const cy = py - sy
      const center = (cy * SAMPLE + cx) * 4
      setHex(toHex(data[center], data[center + 1], data[center + 2]))
      setCenter({ x: cx, y: cy })

      magCtx.imageSmoothingEnabled = false
      magCtx.clearRect(0, 0, MAG_SIZE, MAG_SIZE)
      for (let yy = 0; yy < SAMPLE; yy++) {
        for (let xx = 0; xx < SAMPLE; xx++) {
          const j = (yy * SAMPLE + xx) * 4
          magCtx.fillStyle = `rgb(${data[j]}, ${data[j + 1]}, ${data[j + 2]})`
          magCtx.fillRect(xx * ZOOM, yy * ZOOM, ZOOM, ZOOM)
        }
      }
      // 准星落在真实采样像素的中心（边缘处 px/py 被夹紧，直接用光标坐标会与取到的颜色错位）
      setPos({ x: (px + 0.5) / ratioX, y: (py + 0.5) / ratioY })
    },
    [capture]
  )

  useEffect(() => {
    let cancelled = false
    // 截图失败/超时不能一直黑屏：4 秒还没拿到截图就提示并关闭覆盖层
    const timeout = window.setTimeout(() => {
      if (cancelled) return
      setError('未能获取屏幕截图（可能是系统录屏权限被拒绝），已退出取色')
      // 先让提示可见再关闭，否则窗口立即销毁、用户只看到一闪黑屏
      window.setTimeout(() => void window.designAgent.eyedropper.cancel(), 1500)
    }, 4000)
    void window.designAgent.eyedropper.capture().then((data) => {
      if (cancelled) return
      window.clearTimeout(timeout)
      if (!data) {
        setError('未能获取屏幕截图（可能是系统录屏权限被拒绝），已退出取色')
        window.setTimeout(() => void window.designAgent.eyedropper.cancel(), 1500)
        return
      }
      setCapture(data)
      setPos(data.cursor)
    })
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault()
        void window.designAgent.eyedropper.cancel()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => {
      cancelled = true
      window.clearTimeout(timeout)
      window.removeEventListener('keydown', onKey)
    }
  }, [])

  useEffect(() => {
    if (!capture) return
    const img = new Image()
    img.onload = () => {
      const canvas = sourceRef.current
      if (!canvas) return
      canvas.width = img.naturalWidth
      canvas.height = img.naturalHeight
      canvas.getContext('2d', { willReadFrequently: true })?.drawImage(img, 0, 0)
      setReady(true)
      sampleAt(capture.cursor.x, capture.cursor.y)
    }
    img.src = capture.dataUrl
  }, [capture, sampleAt])

  if (!capture) {
    return (
      <div className="fixed inset-0 grid place-items-center bg-black text-xs text-white/70">
        {error ?? '正在准备屏幕截图…'}
      </div>
    )
  }

  const width = capture.display.width
  const height = capture.display.height
  const magLeft = pos.x + MAG_SIZE + 36 < width ? pos.x + 18 : Math.max(8, pos.x - MAG_SIZE - 18)
  const magTop = pos.y + MAG_SIZE + 80 < height ? pos.y + 18 : Math.max(8, pos.y - MAG_SIZE - 18)
  const valueTop = magTop + MAG_SIZE + 8 > height - 32 ? magTop - 36 : magTop + MAG_SIZE + 8

  const pick = (): void => {
    if (picked || !ready) return
    const lockedHex = hex
    setPicked(true)
    window.setTimeout(() => void window.designAgent.eyedropper.pick(lockedHex), 260)
  }

  return (
    <div
      className="fixed inset-0 select-none"
      style={{
        cursor: 'none',
        backgroundImage: `url(${capture.dataUrl})`,
        backgroundSize: '100% 100%',
        backgroundRepeat: 'no-repeat'
      }}
      onMouseMove={(e) => {
        if (!picked) sampleAt(e.clientX, e.clientY)
      }}
      onMouseDown={(e) => {
        if (e.button === 0) {
          e.preventDefault()
          pick()
        }
      }}
      onContextMenu={(e) => {
        e.preventDefault()
        void window.designAgent.eyedropper.cancel()
      }}
    >
      <canvas ref={sourceRef} style={{ display: 'none' }} />

      {/* 十字线 */}
      <div
        className="pointer-events-none absolute inset-x-0"
        style={{ top: pos.y, height: 1, background: 'rgba(255,255,255,0.6)', mixBlendMode: 'difference' }}
      />
      <div
        className="pointer-events-none absolute inset-y-0"
        style={{ left: pos.x, width: 1, background: 'rgba(255,255,255,0.6)', mixBlendMode: 'difference' }}
      />

      {/* 放大镜 */}
      <div
        className="pointer-events-none absolute overflow-hidden rounded-lg border border-white/70 shadow-xl"
        style={{ left: magLeft, top: magTop, width: MAG_SIZE, height: MAG_SIZE, background: '#000' }}
      >
        <canvas
          ref={magRef}
          width={MAG_SIZE}
          height={MAG_SIZE}
          style={{ width: MAG_SIZE, height: MAG_SIZE, imageRendering: 'pixelated' }}
        />
        <div
          className="absolute h-4 w-4 rounded-full border-2 border-white"
          style={{
            // 准星对准真实采样像素：贴边时采样窗口被夹紧，不能固定居中
            left: center.x * ZOOM + ZOOM / 2 - 8,
            top: center.y * ZOOM + ZOOM / 2 - 8,
            boxShadow: '0 0 0 1px rgba(0,0,0,0.65)'
          }}
        />
      </div>

      {/* 颜色值 */}
      <div
        className="pointer-events-none absolute flex items-center gap-2 rounded-lg bg-black/70 px-3 py-2 text-xs text-white shadow-lg"
        style={{ left: magLeft, top: valueTop }}
      >
        <span className="inline-block h-4 w-4 rounded border border-white/60" style={{ background: hex }} />
        <span className="font-mono tracking-wide">{hex}</span>
      </div>

      {/* 顶部提示 */}
      <div className="pointer-events-none absolute left-1/2 top-6 -translate-x-1/2 rounded-full bg-black/70 px-4 py-2 text-xs text-white shadow-lg">
        Alt+F2 取色 · 点击复制颜色 · Esc 取消
      </div>

      {picked && (
        <div className="pointer-events-none absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 rounded-xl bg-black/80 px-5 py-3 text-sm text-white shadow-2xl">
          已复制 {hex}
        </div>
      )}

      {!ready && (
        <div className="pointer-events-none absolute inset-0 grid place-items-center text-xs text-white/70">
          正在准备屏幕截图…
        </div>
      )}
    </div>
  )
}
