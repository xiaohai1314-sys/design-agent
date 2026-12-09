import React, { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import * as THREE from 'three'
import { X } from 'lucide-react'
import { clampFov, clampPitch, normalizeYaw } from '../panorama'

/**
 * 轻量全景查看器（功能三）：复用仓库既有依赖 three（与 ModelViewerPanel 同一库，
 * 不新增依赖）。把等距圆柱投影图贴到球体内侧，拖动环视、滚轮缩放。
 * 图片经 files.readPreview 取 dataUrl 后由宿主传入（本组件只负责渲染与交互）。
 */
export const PanoramaViewer: React.FC<{
  dataUrl: string
  title?: string
  onClose: () => void
}> = ({ dataUrl, title, onClose }) => {
  const mountRef = useRef<HTMLDivElement>(null)
  // 图片解码失败时球面会一直全黑：显式给出提示，不让用户对着黑屏猜
  const [loadError, setLoadError] = useState<string | null>(null)
  // 效果只随 dataUrl 重建；Escape 关闭走 ref，避免 onClose 换引用导致整场景重建
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose

  useEffect(() => {
    const mount = mountRef.current
    if (!mount) return
    let disposed = false
    setLoadError(null)
    const renderer = new THREE.WebGLRenderer({ antialias: true })
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2))
    renderer.setSize(mount.clientWidth, mount.clientHeight)
    mount.appendChild(renderer.domElement)

    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera(
      70,
      mount.clientWidth / Math.max(1, mount.clientHeight),
      0.1,
      100
    )
    const state = { yaw: 0, pitch: 0, fov: 70 }

    const texture = new THREE.TextureLoader().load(
      dataUrl,
      () => {
        if (!disposed) render()
      },
      undefined,
      () => {
        if (!disposed) setLoadError('全景图加载失败：图片可能已损坏或格式不受支持')
      }
    )
    texture.colorSpace = THREE.SRGBColorSpace
    const geometry = new THREE.SphereGeometry(50, 48, 32)
    // 相机在球内看 BackSide 时贴图是水平镜像的：必须把几何 X 轴翻转，
    // 否则所有室内空间左右反置、文字反写。注意 scale(-1,1,1) 会把三角面
    // 绕序一起翻转（原本朝外的面变成朝内），所以材质必须用 FrontSide——
    // 继续用 BackSide 会剔除球内全部可见面，画面纯黑。
    geometry.scale(-1, 1, 1)
    const sphere = new THREE.Mesh(
      geometry,
      new THREE.MeshBasicMaterial({ map: texture, side: THREE.FrontSide })
    )
    scene.add(sphere)

    const render = (): void => {
      const yawRad = THREE.MathUtils.degToRad(normalizeYaw(state.yaw))
      const pitchRad = THREE.MathUtils.degToRad(clampPitch(state.pitch))
      const target = new THREE.Vector3(
        Math.sin(yawRad) * Math.cos(pitchRad),
        Math.sin(pitchRad),
        -Math.cos(yawRad) * Math.cos(pitchRad)
      )
      camera.lookAt(target)
      camera.fov = clampFov(state.fov)
      camera.updateProjectionMatrix()
      renderer.render(scene, camera)
    }
    render()

    let dragging = false
    let lastX = 0
    let lastY = 0
    const el = renderer.domElement
    el.style.cursor = 'grab'
    el.style.touchAction = 'none'
    const onDown = (e: PointerEvent): void => {
      dragging = true
      lastX = e.clientX
      lastY = e.clientY
      el.setPointerCapture(e.pointerId)
      el.style.cursor = 'grabbing'
    }
    const onMove = (e: PointerEvent): void => {
      if (!dragging) return
      const dx = e.clientX - lastX
      const dy = e.clientY - lastY
      lastX = e.clientX
      lastY = e.clientY
      state.yaw -= dx * 0.12
      state.pitch += dy * 0.12
      state.pitch = clampPitch(state.pitch)
      render()
    }
    const onUp = (): void => {
      dragging = false
      el.style.cursor = 'grab'
    }
    const onWheel = (e: WheelEvent): void => {
      e.preventDefault()
      state.fov = clampFov(state.fov + Math.sign(e.deltaY) * 4)
      render()
    }
    const onResize = (): void => {
      const w = mount.clientWidth
      const h = Math.max(1, mount.clientHeight)
      renderer.setSize(w, h)
      camera.aspect = w / h
      camera.updateProjectionMatrix()
      render()
    }
    el.addEventListener('pointerdown', onDown)
    el.addEventListener('pointermove', onMove)
    el.addEventListener('pointerup', onUp)
    el.addEventListener('pointercancel', onUp)
    el.addEventListener('wheel', onWheel, { passive: false })
    window.addEventListener('resize', onResize)
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onCloseRef.current()
    }
    window.addEventListener('keydown', onKey)

    return () => {
      disposed = true
      el.removeEventListener('pointerdown', onDown)
      el.removeEventListener('pointermove', onMove)
      el.removeEventListener('pointerup', onUp)
      el.removeEventListener('pointercancel', onUp)
      el.removeEventListener('wheel', onWheel)
      window.removeEventListener('resize', onResize)
      window.removeEventListener('keydown', onKey)
      texture.dispose()
      sphere.geometry.dispose()
      ;(sphere.material as THREE.Material).dispose()
      renderer.dispose()
      mount.removeChild(el)
    }
  }, [dataUrl])

  // createPortal 到 document.body：否则 fixed 定位被画布卡片的 transform+overflow-hidden
  // 捕获（transform 会让 fixed 相对该祖先定位），全景被裁切死锁在 280×200 卡片里
  return createPortal(
    <div
      className="fixed inset-0 z-[95] flex items-center justify-center bg-black/60 p-4"
      // Portal 的 React 事件仍会沿 React 树冒泡回画布卡片：不拦截的话在全景里拖动
      // 会连带拖动背后的画布节点
      onPointerDown={(e) => e.stopPropagation()}
      onPointerUp={(e) => e.stopPropagation()}
      onPointerMove={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      onWheel={(e) => e.stopPropagation()}
    >
      <div className="w-[min(960px,95vw)] rounded-modal border border-line bg-surface shadow-modal overflow-hidden">
        <div className="flex items-center gap-2 px-4 py-2.5 border-b border-line">
          <span className="text-sm font-semibold text-ink">全景预览</span>
          {title && <span className="text-xs text-subtle-ink truncate">{title}</span>}
          <span className="text-[11px] text-subtle-ink">拖动环视 · 滚轮缩放</span>
          <div className="flex-1" />
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-control text-muted-ink hover:text-ink hover:bg-surface-hover cursor-pointer"
            title="关闭"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
        <div className="relative">
          <div ref={mountRef} className="h-[62vh] w-full bg-black" />
          {loadError && (
            <div className="absolute inset-0 flex items-center justify-center bg-black/70 px-6 text-center text-sm text-rose-200">
              {loadError}
            </div>
          )}
        </div>
      </div>
    </div>,
    document.body
  )
}

/** 宿主辅助：读图片 dataUrl 后打开全景查看器（state 由调用方持有） */
export async function loadPanoramaDataUrl(path: string): Promise<string> {
  const res = await window.designAgent.files.readPreview(path)
  if (res.kind !== 'image' || !res.content) throw new Error('该文件不是图片，无法全景预览')
  return res.content
}
