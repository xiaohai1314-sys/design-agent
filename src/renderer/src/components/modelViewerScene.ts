import * as THREE from 'three'
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js'

export type ModelViewPreset = 'iso' | 'front' | 'back' | 'left' | 'right' | 'top'
export type MeasureUnit = 'auto' | 'm' | 'mm'

export const MODEL_VIEW_PRESETS: Array<{ id: ModelViewPreset; label: string }> = [
  { id: 'iso', label: '轴测' },
  { id: 'front', label: '前' },
  { id: 'back', label: '后' },
  { id: 'left', label: '左' },
  { id: 'right', label: '右' },
  { id: 'top', label: '顶' }
]

/** 释放场景里所有几何/材质/纹理，避免切换模型时显存泄漏（Sprite 的共享几何不释放） */
export function disposeSceneResources(root: THREE.Object3D): void {
  root.traverse((obj) => {
    const sprite = obj as THREE.Sprite
    const node = obj as THREE.Mesh & THREE.Line & THREE.Points
    if (!sprite.isSprite) node.geometry?.dispose?.()
    const material = node.material
    const materials = Array.isArray(material) ? material : material ? [material] : []
    for (const m of materials) {
      for (const value of Object.values(m as unknown as Record<string, unknown>)) {
        const tex = value as THREE.Texture | null
        if (tex && typeof tex === 'object' && tex.isTexture) tex.dispose()
      }
      m.dispose()
    }
  })
}

/** 清空一个分组前先释放子节点的几何/材质，避免反复重绘时显存只增不减 */
export function clearSceneGroup(group: THREE.Object3D): void {
  disposeSceneResources(group)
  group.clear()
}

/** 生成 IBL 室内环境贴图（金属/玻璃材质真实反射），返回贴图供卸载时 dispose */
export function createStudioEnvironment(
  renderer: THREE.WebGLRenderer
): { texture: THREE.Texture; dispose: () => void } {
  const pmrem = new THREE.PMREMGenerator(renderer)
  const room = new RoomEnvironment()
  const target = pmrem.fromScene(room, 0.04)
  disposeSceneResources(room)
  ;(room as { dispose?: () => void }).dispose?.()
  pmrem.dispose()
  return { texture: target.texture, dispose: () => target.dispose() }
}

/** 创建批注序号牌 Sprite（#1 / #2 …） */
export function makeAnnotationBadgeSprite(
  index: number,
  radius: number
): THREE.Sprite {
  const canvas = document.createElement('canvas')
  canvas.width = 64
  canvas.height = 64
  const ctx = canvas.getContext('2d')
  if (ctx) {
    ctx.fillStyle = '#1F4E5F'
    ctx.beginPath()
    ctx.arc(32, 32, 26, 0, Math.PI * 2)
    ctx.fill()
    ctx.strokeStyle = '#ffffff'
    ctx.lineWidth = 4
    ctx.stroke()
    ctx.fillStyle = '#ffffff'
    ctx.font = 'bold 26px sans-serif'
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.fillText(`#${index}`, 32, 34)
  }
  const tex = new THREE.CanvasTexture(canvas)
  tex.colorSpace = THREE.SRGBColorSpace
  const mat = new THREE.SpriteMaterial({ map: tex, depthTest: false })
  const sprite = new THREE.Sprite(mat)
  const scale = Math.max(0.08, radius * 3.2)
  sprite.scale.set(scale, scale, 1)
  sprite.renderOrder = 10
  return sprite
}

/**
 * raw 为 GLB 坐标（通常单位为米）。GLB 没有单位元数据，`auto` 只能按包围盒猜：
 * maxDim >= 100 视为毫米建模，先折算成米再显示。猜错时（如 120m 建筑恰好 >100）
 * 用户可用 sourceUnit 显式指定源单位，显示单位与源单位相互独立。
 */
export function formatMeasureDistance(
  raw: number,
  unit: MeasureUnit,
  maxDim?: number,
  sourceUnit: MeasureUnit = 'auto'
): string {
  const isMmSource =
    sourceUnit === 'mm'
      ? true
      : sourceUnit === 'm'
        ? false
        : maxDim !== undefined
          ? maxDim >= 100
          : raw >= 100
  const meters = isMmSource ? raw / 1000 : raw
  const asMm = (): string => `${(meters * 1000).toFixed(0)} mm（≈${meters.toFixed(3)} m）`
  if (unit === 'mm') return asMm()
  if (unit === 'm') return `${meters.toFixed(3)} m`
  return meters < 1 ? asMm() : `${meters.toFixed(3)} m`
}

export function computePresetCameraOffset(preset: ModelViewPreset, dist: number): [number, number, number] {
  switch (preset) {
    case 'front':
      return [0, 0, dist]
    case 'back':
      return [0, 0, -dist]
    case 'left':
      return [-dist, 0, 0]
    case 'right':
      return [dist, 0, 0]
    case 'top':
      return [0, dist, 0.001]
    default:
      return [dist, dist * 0.75, dist]
  }
}

export function extractNodeLayer(obj: THREE.Object3D): string {
  const ud = obj.userData as { layer?: unknown; extras?: { layer?: unknown } } | undefined
  const direct = ud?.layer ?? ud?.extras?.layer
  if (typeof direct === 'string' && direct.trim()) return direct.trim()
  let cur: THREE.Object3D | null = obj.parent
  while (cur) {
    const pud = cur.userData as { layer?: unknown; extras?: { layer?: unknown } } | undefined
    const pl = pud?.layer ?? pud?.extras?.layer
    if (typeof pl === 'string' && pl.trim()) return pl.trim()
    if (cur.name && cur.parent) return cur.name
    cur = cur.parent
  }
  return '默认图层'
}
