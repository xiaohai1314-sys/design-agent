import React, { useEffect, useMemo, useRef, useState } from 'react'
import * as THREE from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import { previewUrlFor } from '@shared/previewOrigin'
import {
  clearSceneGroup,
  computePresetCameraOffset,
  createStudioEnvironment,
  disposeSceneResources,
  extractNodeLayer,
  formatMeasureDistance,
  makeAnnotationBadgeSprite,
  MODEL_VIEW_PRESETS,
  type MeasureUnit,
  type ModelViewPreset
} from './modelViewerScene'
import {
  Box,
  Camera,
  Grid3X3,
  Info,
  ListTree,
  LoaderCircle,
  MapPinPlus,
  MessageSquarePlus,
  RotateCcw,
  Ruler,
  Scissors,
  Search,
  SunMedium,
  Trash2
} from 'lucide-react'
import clsx from 'clsx'
import type { AgentAttachment, ModelAnnotationRef } from '@shared/protocol'

interface ModelPointAnnotation {
  id: string
  objectName: string
  point: [number, number, number]
  note: string
}

interface TreeNodeItem {
  uuid: string
  name: string
  layer: string
  visible: boolean
}

interface ModelViewerPanelProps {
  filePath: string
  title: string
  rootDir?: string
  onAttachAnnotations: (ref: ModelAnnotationRef) => void
  onAttachScreenshot?: (att: AgentAttachment) => void
}

export const ModelViewerPanel: React.FC<ModelViewerPanelProps> = ({
  filePath,
  title,
  rootDir,
  onAttachAnnotations,
  onAttachScreenshot
}) => {
  const [loading, setLoading] = useState(true)
  const [sceneLoading, setSceneLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [retryTick, setRetryTick] = useState(0)
  const [modelSource, setModelSource] = useState<{ url: string } | null>(null)

  const [wireframe, setWireframe] = useState(false)
  const [showGrid, setShowGrid] = useState(true)
  const [iblEnabled, setIblEnabled] = useState(true)
  const [orthoMode, setOrthoMode] = useState(false)
  const [measureUnit, setMeasureUnit] = useState<MeasureUnit>('auto')
  // 源单位：GLB 无单位元数据，auto 按包围盒猜；猜错时（米制大模型 >100）可手动指定
  const [measureSourceUnit, setMeasureSourceUnit] = useState<MeasureUnit>('auto')
  const [annotateMode, setAnnotateMode] = useState(false)
  const [measureMode, setMeasureMode] = useState(false)
  const [clipEnabled, setClipEnabled] = useState(false)
  const [clipAxis, setClipAxis] = useState<'x' | 'y' | 'z'>('y')
  const [clipFlip, setClipFlip] = useState(false)
  const [clipOffset, setClipOffset] = useState(0)
  const [measurePts, setMeasurePts] = useState<Array<[number, number, number]>>([])
  const [treeOpen, setTreeOpen] = useState(false)
  const [treeSearch, setTreeSearch] = useState('')
  const [selectedUuid, setSelectedUuid] = useState<string | null>(null)
  const [infoOpen, setInfoOpen] = useState(false)
  const [capturingShot, setCapturingShot] = useState(false)

  const [treeNodes, setTreeNodes] = useState<TreeNodeItem[]>([])
  const [stats, setStats] = useState<{
    meshes: number
    triangles: number
    size: [number, number, number]
  } | null>(null)

  const [pendingPin, setPendingPin] = useState<{
    objectName: string
    point: [number, number, number]
  } | null>(null)
  const [pinNote, setPinNote] = useState('')
  const [annotations, setAnnotations] = useState<ModelPointAnnotation[]>([])

  const mountRef = useRef<HTMLDivElement | null>(null)
  const sceneRef = useRef<THREE.Scene | null>(null)
  const rendererRef = useRef<THREE.WebGLRenderer | null>(null)
  const envTexRef = useRef<{ texture: THREE.Texture; dispose: () => void } | null>(null)
  const sceneObjectsMapRef = useRef<Map<string, THREE.Object3D>>(new Map())
  const gridRef = useRef<THREE.GridHelper | null>(null)
  const resetCamRef = useRef<((preset?: ModelViewPreset) => void) | null>(null)
  const focusObjRef = useRef<((uuid: string) => void) | null>(null)
  const switchOrthoRef = useRef<((ortho: boolean) => void) | null>(null)
  const captureShotRef = useRef<(() => string | null) | null>(null)
  const markersGroupRef = useRef<THREE.Group | null>(null)
  const measureGroupRef = useRef<THREE.Group | null>(null)
  const clipPlaneRef = useRef<THREE.Plane>(new THREE.Plane(new THREE.Vector3(0, -1, 0), 10000))
  const modelBoundsRef = useRef<{ center: [number, number, number]; size: [number, number, number] } | null>(null)
  const annotateModeRef = useRef(annotateMode)
  annotateModeRef.current = annotateMode
  const measureModeRef = useRef(measureMode)
  measureModeRef.current = measureMode
  const iblEnabledRef = useRef(iblEnabled)
  iblEnabledRef.current = iblEnabled
  const wireframeRef = useRef(wireframe)
  wireframeRef.current = wireframe
  const showGridRef = useRef(showGrid)
  showGridRef.current = showGrid
  const clipStateRef = useRef({ clipEnabled, clipAxis, clipFlip, clipOffset })
  clipStateRef.current = { clipEnabled, clipAxis, clipFlip, clipOffset }
  const clipEnabledRef = useRef(clipEnabled)
  clipEnabledRef.current = clipEnabled
  const renderDirtyRef = useRef(true)

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setError(null)
    setModelSource(null)
    setAnnotations([])
    setPendingPin(null)
    setMeasurePts([])
    setWireframe(false)
    setClipEnabled(false)
    setShowGrid(true)
    setIblEnabled(true)
    setOrthoMode(false)
    setMeasureUnit('auto')
    setMeasureSourceUnit('auto')
    setAnnotateMode(false)
    setMeasureMode(false)
    setSelectedUuid(null)
    setTreeNodes([])
    setStats(null)
    setSceneLoading(false)

    window.designAgent.modelPreview
      .prepare(filePath)
      .then((res) => {
        if (cancelled) return
        setLoading(false)
        if (!res.ok || !res.glbPath) {
          setError(res.error || '无法生成三维预览')
        } else {
          setSceneLoading(true)
          setModelSource({ url: previewUrlFor(res.glbPath) })
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : String(err))
          setLoading(false)
        }
      })

    return () => {
      cancelled = true
    }
  }, [filePath, retryTick])

  useEffect(() => {
    const container = mountRef.current
    if (!container || !modelSource) return
    let disposed = false

    const scene = new THREE.Scene()
    scene.background = new THREE.Color('#181a1f')
    sceneRef.current = scene

    const w0 = Math.max(1, container.clientWidth)
    const h0 = Math.max(1, container.clientHeight)
    const aspect0 = w0 / h0
    const perspCam = new THREE.PerspectiveCamera(45, aspect0, 0.01, 100000)
    const orthoCam = new THREE.OrthographicCamera(-10 * aspect0, 10 * aspect0, 10, -10, 0.01, 100000)
    let activeCam: THREE.PerspectiveCamera | THREE.OrthographicCamera = perspCam

    const renderer = new THREE.WebGLRenderer({ antialias: true })
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2))
    renderer.setSize(w0, h0)
    renderer.outputColorSpace = THREE.SRGBColorSpace
    renderer.localClippingEnabled = clipEnabledRef.current
    rendererRef.current = renderer
    container.innerHTML = ''
    container.appendChild(renderer.domElement)

    const env = createStudioEnvironment(renderer)
    envTexRef.current = env
    scene.environment = iblEnabledRef.current ? env.texture : null

    const controls = new OrbitControls(activeCam as THREE.Camera, renderer.domElement)
    controls.enableDamping = true
    controls.dampingFactor = 0.08

    const hemiLight = new THREE.HemisphereLight(0xffffff, 0x444455, 0.95)
    scene.add(hemiLight)
    const dirLight1 = new THREE.DirectionalLight(0xffffff, 1.1)
    dirLight1.position.set(10, 20, 15)
    scene.add(dirLight1)
    const dirLight2 = new THREE.DirectionalLight(0xdbeafe, 0.5)
    dirLight2.position.set(-12, -8, -10)
    scene.add(dirLight2)

    const markersGroup = new THREE.Group()
    scene.add(markersGroup)
    markersGroupRef.current = markersGroup
    const measureGroup = new THREE.Group()
    scene.add(measureGroup)
    measureGroupRef.current = measureGroup

    const loader = new GLTFLoader()
    let modelRoot: THREE.Group | null = null

    const syncOrthoFrustum = (camPos: THREE.Vector3, target: THREE.Vector3, resetZoom = true): void => {
      const dist = Math.max(0.1, camPos.distanceTo(target))
      const halfH = dist * Math.tan(THREE.MathUtils.degToRad(perspCam.fov / 2))
      const w = Math.max(1, container.clientWidth)
      const h = Math.max(1, container.clientHeight)
      const asp = w / h
      orthoCam.left = -halfH * asp
      orthoCam.right = halfH * asp
      orthoCam.top = halfH
      orthoCam.bottom = -halfH
      orthoCam.near = perspCam.near
      orthoCam.far = perspCam.far
      if (resetZoom) orthoCam.zoom = 1
      orthoCam.position.copy(camPos)
      orthoCam.lookAt(target)
      orthoCam.updateProjectionMatrix()
    }

    switchOrthoRef.current = (useOrtho: boolean) => {
      const target = controls.target.clone()
      if (useOrtho) {
        syncOrthoFrustum(perspCam.position, target)
        activeCam = orthoCam
      } else {
        perspCam.position.copy(orthoCam.position)
        perspCam.lookAt(target)
        perspCam.updateProjectionMatrix()
        activeCam = perspCam
      }
      controls.object = activeCam
      controls.update()
      renderDirtyRef.current = true
    }

    captureShotRef.current = () => {
      renderer.render(scene, activeCam)
      return renderer.domElement.toDataURL('image/png')
    }

    const onLoaded = (gltf: { scene: THREE.Group }) => {
      if (disposed) {
        disposeSceneResources(gltf.scene)
        return
      }
      modelRoot = gltf.scene
      scene.add(modelRoot)

      const box = new THREE.Box3().setFromObject(modelRoot)
      const size = box.getSize(new THREE.Vector3())
      const center = box.getCenter(new THREE.Vector3())
      const maxDim = Math.max(size.x, size.y, size.z, 0.1)

      const gridSize = Math.pow(10, Math.ceil(Math.log10(maxDim * 2)))
      const grid = new THREE.GridHelper(gridSize, 20, 0x4b5563, 0x27272a)
      grid.position.set(center.x, box.min.y, center.z)
      scene.add(grid)
      gridRef.current = grid

      const applyPreset = (preset: ModelViewPreset = 'iso'): void => {
        const dist = maxDim * 1.75
        const [ox, oy, oz] = computePresetCameraOffset(preset, dist)
        perspCam.near = Math.max(0.001, maxDim / 2000)
        perspCam.far = Math.max(1000, maxDim * 100)
        perspCam.position.set(center.x + ox, center.y + oy, center.z + oz)
        perspCam.updateProjectionMatrix()
        controls.target.copy(center)
        if (activeCam === orthoCam) syncOrthoFrustum(perspCam.position, center)
        controls.update()
        renderDirtyRef.current = true
      }
      applyPreset('iso')
      resetCamRef.current = applyPreset
      modelBoundsRef.current = {
        center: [center.x, center.y, center.z],
        size: [size.x, size.y, size.z]
      }
      focusObjRef.current = (uuid: string) => {
        const obj = sceneObjectsMapRef.current.get(uuid)
        if (!obj) return
        const ob = new THREE.Box3().setFromObject(obj)
        const oc = ob.getCenter(new THREE.Vector3())
        const os = ob.getSize(new THREE.Vector3())
        const d = Math.max(os.x, os.y, os.z, 0.2) * 2.2
        activeCam.position.set(oc.x + d, oc.y + d * 0.75, oc.z + d)
        controls.target.copy(oc)
        if (activeCam === orthoCam) syncOrthoFrustum(activeCam.position, oc)
        controls.update()
        renderDirtyRef.current = true
      }

      let meshCount = 0
      let triCount = 0
      const objMap = new Map<string, THREE.Object3D>()
      const nodes: TreeNodeItem[] = []

      modelRoot.traverse((obj) => {
        if ((obj as THREE.Mesh).isMesh) {
          meshCount++
          const mesh = obj as THREE.Mesh
          const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material]
          for (const m of mats) {
            if (m) {
              m.clippingPlanes = [clipPlaneRef.current]
              m.clipShadows = true
            }
          }
          const geom = mesh.geometry
          if (geom.index) triCount += geom.index.count / 3
          else if (geom.attributes.position) triCount += geom.attributes.position.count / 3
          objMap.set(mesh.uuid, mesh)
          nodes.push({
            uuid: mesh.uuid,
            name: mesh.name || `构件_${meshCount}`,
            layer: extractNodeLayer(mesh),
            visible: mesh.visible
          })
        }
      })

      sceneObjectsMapRef.current = objMap
      const matsToApply = [...objMap.values()].flatMap((obj) => {
        const mesh = obj as THREE.Mesh
        const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material]
        return mats.filter(Boolean)
      })
      for (const mat of matsToApply) (mat as THREE.MeshStandardMaterial).wireframe = wireframeRef.current
      if (gridRef.current) gridRef.current.visible = showGridRef.current
      const clip = clipStateRef.current
      if (clip.clipEnabled) {
        const sign = clip.clipFlip ? 1 : -1
        const normal =
          clip.clipAxis === 'x' ? new THREE.Vector3(sign, 0, 0)
            : clip.clipAxis === 'y' ? new THREE.Vector3(0, sign, 0)
              : new THREE.Vector3(0, 0, sign)
        const idx = clip.clipAxis === 'x' ? 0 : clip.clipAxis === 'y' ? 1 : 2
        const c = modelBoundsRef.current.center[idx]
        const s = Math.max(modelBoundsRef.current.size[idx], 0.5)
        clipPlaneRef.current.set(normal, -sign * (c + clip.clipOffset * (s * 0.55)))
      }
      setTreeNodes(nodes)
      setStats({
        meshes: meshCount,
        triangles: Math.round(triCount),
        size: [Number(size.x.toFixed(2)), Number(size.y.toFixed(2)), Number(size.z.toFixed(2))]
      })
      setSceneLoading(false)
    }

    const onLoadError = (err: unknown): void => {
      if (disposed) return
      const msg = err instanceof Error
        ? err.message
        : typeof err === 'string'
          ? err
          : (err as { message?: string; type?: string })?.message ||
            (err as { type?: string })?.type ||
            '未知加载错误'
      setError(`GLB 渲染解析失败：${msg}`)
      setSceneLoading(false)
      setModelSource(null)
    }
    if (modelSource.url) {
      loader.load(modelSource.url, onLoaded, undefined, onLoadError)
    } else {
      onLoadError(new Error('模型预览缺少可用的 GLB 来源'))
    }

    const raycaster = new THREE.Raycaster()
    let downPos = { x: 0, y: 0 }
    const onPointerDown = (e: PointerEvent): void => {
      downPos = { x: e.clientX, y: e.clientY }
    }
    const onPointerUp = (e: PointerEvent): void => {
      if (!modelRoot) return
      if (Math.hypot(e.clientX - downPos.x, e.clientY - downPos.y) > 4) return
      const rect = renderer.domElement.getBoundingClientRect()
      const ndc = new THREE.Vector2(
        ((e.clientX - rect.left) / rect.width) * 2 - 1,
        -((e.clientY - rect.top) / rect.height) * 2 + 1
      )
      raycaster.setFromCamera(ndc, activeCam)
      const hits = raycaster.intersectObject(modelRoot, true).filter((hit) => {
        let obj: THREE.Object3D | null = hit.object
        while (obj) {
          if (!obj.visible) return false
          obj = obj.parent
        }
        const mat = (hit.object as THREE.Mesh).material as THREE.Material | THREE.Material[] | undefined
        const mats = Array.isArray(mat) ? mat : mat ? [mat] : []
        if (!clipEnabledRef.current) return true
        return !mats.some((m) =>
          m.clippingPlanes?.some((plane) => plane.distanceToPoint(hit.point) < 0)
        )
      })
      if (hits.length > 0) {
        const hit = hits[0]
        const p = hit.point
        const pt: [number, number, number] = [
          Number(p.x.toFixed(3)),
          Number(p.y.toFixed(3)),
          Number(p.z.toFixed(3))
        ]
        if (measureModeRef.current) {
          setMeasurePts((prev) => (prev.length >= 2 ? [pt] : [...prev, pt]))
        } else if (annotateModeRef.current) {
          setPendingPin({ objectName: hit.object.name || '未命名构件', point: pt })
        } else {
          setSelectedUuid(hit.object.uuid)
        }
      } else if (!measureModeRef.current && !annotateModeRef.current) {
        setSelectedUuid(null)
      }
    }

    renderer.domElement.addEventListener('pointerdown', onPointerDown)
    renderer.domElement.addEventListener('pointerup', onPointerUp)

    const ro = new ResizeObserver(() => {
      if (!container) return
      const w = Math.max(1, container.clientWidth)
      const h = Math.max(1, container.clientHeight)
      perspCam.aspect = w / h
      perspCam.updateProjectionMatrix()
      if (activeCam === orthoCam) syncOrthoFrustum(orthoCam.position, controls.target, false)
      renderer.setSize(w, h)
      renderDirtyRef.current = true
    })
    ro.observe(container)

    let rafId = 0
    const animate = (): void => {
      rafId = requestAnimationFrame(animate)
      if (controls.update() || renderDirtyRef.current) {
        renderDirtyRef.current = false
        renderer.render(scene, activeCam)
      }
    }
    animate()

    return () => {
      cancelAnimationFrame(rafId)
      ro.disconnect()
      renderer.domElement.removeEventListener('pointerdown', onPointerDown)
      renderer.domElement.removeEventListener('pointerup', onPointerUp)
      disposed = true
      scene.environment = null
      env.dispose()
      envTexRef.current = null
      sceneRef.current = null
      disposeSceneResources(scene)
      controls.dispose()
      renderer.dispose()
      if (rendererRef.current === renderer) rendererRef.current = null
    }
  }, [modelSource])

  // IBL 环境光开关
  useEffect(() => {
    if (sceneRef.current) {
      sceneRef.current.environment = iblEnabled ? envTexRef.current?.texture ?? null : null
      renderDirtyRef.current = true
    }
  }, [iblEnabled])

  // 正交 / 透视切换
  useEffect(() => {
    switchOrthoRef.current?.(orthoMode)
  }, [orthoMode])

  // 构件选中高亮
  useEffect(() => {
    const saved: Array<{ mat: THREE.MeshStandardMaterial; prev: number }> = []
    if (selectedUuid) {
      const obj = sceneObjectsMapRef.current.get(selectedUuid) as THREE.Mesh | undefined
      if (obj) {
        const mats = Array.isArray(obj.material) ? obj.material : [obj.material]
        for (const m of mats) {
          const std = m as THREE.MeshStandardMaterial
          if (std && std.emissive) {
            saved.push({ mat: std, prev: std.emissive.getHex() })
            std.emissive.setHex(0x1f7a8c)
          }
        }
      }
    }
    renderDirtyRef.current = true
    return () => {
      for (const s of saved) s.mat.emissive.setHex(s.prev)
      renderDirtyRef.current = true
    }
  }, [selectedUuid])

  useEffect(() => {
    for (const obj of sceneObjectsMapRef.current.values()) {
      const mesh = obj as THREE.Mesh
      const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material]
      for (const m of mats) {
        if (m && 'wireframe' in m) (m as THREE.MeshStandardMaterial).wireframe = wireframe
      }
    }
    renderDirtyRef.current = true
  }, [wireframe])

  useEffect(() => {
    if (gridRef.current) gridRef.current.visible = showGrid
    renderDirtyRef.current = true
  }, [showGrid])

  useEffect(() => {
    const plane = clipPlaneRef.current
    if (rendererRef.current) rendererRef.current.localClippingEnabled = clipEnabled
    if (!clipEnabled || !modelBoundsRef.current) {
      plane.set(new THREE.Vector3(0, -1, 0), 1e6)
      renderDirtyRef.current = true
      return
    }
    const sign = clipFlip ? 1 : -1
    const normal =
      clipAxis === 'x'
        ? new THREE.Vector3(sign, 0, 0)
        : clipAxis === 'y'
          ? new THREE.Vector3(0, sign, 0)
          : new THREE.Vector3(0, 0, sign)
    const idx = clipAxis === 'x' ? 0 : clipAxis === 'y' ? 1 : 2
    const c = modelBoundsRef.current.center[idx]
    const s = Math.max(modelBoundsRef.current.size[idx], 0.5)
    plane.set(normal, -sign * (c + clipOffset * (s * 0.55)))
    if (rendererRef.current) rendererRef.current.localClippingEnabled = true
    renderDirtyRef.current = true
  }, [clipEnabled, clipAxis, clipFlip, clipOffset, modelSource, stats])

  useEffect(() => {
    const mg = measureGroupRef.current
    if (!mg) return
    clearSceneGroup(mg)
    renderDirtyRef.current = true
    if (measurePts.length === 0) return
    const r = stats ? Math.max(...stats.size) * 0.012 : 0.08
    const sphereGeo = new THREE.SphereGeometry(Math.max(0.015, r), 12, 12)
    const sphereMat = new THREE.MeshBasicMaterial({ color: 0xf97316 })
    for (const pt of measurePts) {
      const sp = new THREE.Mesh(sphereGeo, sphereMat)
      sp.position.set(pt[0], pt[1], pt[2])
      mg.add(sp)
    }
    if (measurePts.length === 2) {
      const pts = [new THREE.Vector3(...measurePts[0]), new THREE.Vector3(...measurePts[1])]
      mg.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), new THREE.LineBasicMaterial({ color: 0xf97316 })))
    }
  }, [measurePts, stats])

  useEffect(() => {
    const group = markersGroupRef.current
    if (!group) return
    clearSceneGroup(group)
    renderDirtyRef.current = true
    if (annotations.length === 0) return
    const radius = Math.max(0.02, stats ? Math.max(...stats.size) * 0.015 : 0.1)
    const geom = new THREE.SphereGeometry(radius, 16, 16)
    const mat = new THREE.MeshBasicMaterial({ color: 0x3b82f6 })
    annotations.forEach((ann, idx) => {
      const sp = new THREE.Mesh(geom, mat)
      sp.position.set(ann.point[0], ann.point[1], ann.point[2])
      group.add(sp)
      const badge = makeAnnotationBadgeSprite(idx + 1, radius)
      badge.position.set(ann.point[0], ann.point[1] + radius * 2.2, ann.point[2])
      group.add(badge)
    })
  }, [annotations, stats])

  const groupedTree = useMemo(() => {
    const q = treeSearch.trim().toLowerCase()
    const filtered = q
      ? treeNodes.filter((n) => n.name.toLowerCase().includes(q) || n.layer.toLowerCase().includes(q))
      : treeNodes
    const groups = new Map<string, TreeNodeItem[]>()
    for (const item of filtered.slice(0, 400)) {
      const list = groups.get(item.layer) ?? []
      list.push(item)
      groups.set(item.layer, list)
    }
    return { total: filtered.length, shown: Math.min(filtered.length, 400), entries: [...groups.entries()] }
  }, [treeNodes, treeSearch])

  const confirmPinAnnotation = (): void => {
    if (!pendingPin || !pinNote.trim()) return
    setAnnotations((prev) => [
      ...prev,
      { id: `3d_ann_${Date.now()}`, objectName: pendingPin.objectName, point: pendingPin.point, note: pinNote.trim() }
    ])
    setPendingPin(null)
    setPinNote('')
    setAnnotateMode(false)
  }

  const attachToChat = (): void => {
    if (annotations.length === 0) return
    const lines = annotations.map(
      (a, i) => `${i + 1}. 构件「${a.objectName}」三维坐标 (${a.point[0]}, ${a.point[1]}, ${a.point[2]})：${a.note}`
    )
    onAttachAnnotations({ title, path: filePath, count: annotations.length, text: lines.join('\n') })
  }

  const captureToChat = async (): Promise<void> => {
    if (!onAttachScreenshot || !captureShotRef.current || capturingShot) return
    setCapturingShot(true)
    try {
      const dataUrl = captureShotRef.current()
      const base64 = dataUrl?.replace(/^data:image\/png;base64,/i, '')
      if (!base64) return
      const res = await window.designAgent.agent.writeTempImage({
        base64,
        name: `3d_shot_${Date.now()}.png`,
        rootDir
      })
      onAttachScreenshot({ path: res.path, name: res.name, kind: 'image' })
    } finally {
      setCapturingShot(false)
    }
  }

  if (loading) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center gap-2 text-xs text-zinc-500">
        <LoaderCircle className="w-5 h-5 animate-spin text-brand" />
        <span>正在转换三维模型网格并构建 WebGL 场景…</span>
      </div>
    )
  }

  if (error) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center p-6 text-center gap-3">
        <p className="text-xs text-rose-600 font-medium">{error}</p>
        <button
          type="button"
          onClick={() => setRetryTick((n) => n + 1)}
          className="px-3 py-1.5 rounded-lg border border-line-strong bg-surface text-secondary-ink text-xs hover:bg-surface-hover cursor-pointer"
        >
          重试
        </button>
      </div>
    )
  }

  return (
    <div className="flex-1 min-h-0 flex flex-col gap-2">
      {/* 顶部三维工具条 */}
      <div className="flex flex-wrap items-center justify-between gap-1 px-2 py-1.5 rounded-xl bg-zinc-900 text-zinc-200 text-[11px]">
        <div className="flex flex-wrap items-center gap-1">
          <button
            type="button"
            onClick={() => { setMeasureMode(false); setAnnotateMode(!annotateMode) }}
            className={clsx('inline-flex items-center gap-1 px-2 py-1 rounded-md cursor-pointer', annotateMode ? 'bg-brand text-white' : 'hover:bg-zinc-800')}
          >
            <MapPinPlus className="w-3.5 h-3.5" />
            <span>批注</span>
          </button>
          <button
            type="button"
            onClick={() => { setAnnotateMode(false); setMeasureMode(!measureMode); setMeasurePts([]) }}
            className={clsx('inline-flex items-center gap-1 px-2 py-1 rounded-md cursor-pointer', measureMode ? 'bg-orange-600 text-white' : 'hover:bg-zinc-800')}
          >
            <Ruler className="w-3.5 h-3.5" />
            <span>测距</span>
          </button>
          <button
            type="button"
            onClick={() => setClipEnabled(!clipEnabled)}
            className={clsx('inline-flex items-center gap-1 px-2 py-1 rounded-md cursor-pointer', clipEnabled ? 'bg-amber-600 text-white' : 'hover:bg-zinc-800')}
          >
            <Scissors className="w-3.5 h-3.5" />
            <span>剖切</span>
          </button>
          <button
            type="button"
            onClick={() => setWireframe(!wireframe)}
            className={clsx('inline-flex items-center gap-1 px-2 py-1 rounded-md cursor-pointer', wireframe ? 'bg-zinc-700 text-white' : 'hover:bg-zinc-800')}
          >
            <Box className="w-3.5 h-3.5" />
            <span>线框</span>
          </button>
          <button
            type="button"
            onClick={() => setIblEnabled(!iblEnabled)}
            className={clsx('inline-flex items-center gap-1 px-2 py-1 rounded-md cursor-pointer', iblEnabled ? 'text-amber-300 bg-zinc-800' : 'text-zinc-400 hover:bg-zinc-800')}
            title="IBL 环境光照（金属/玻璃反射）"
          >
            <SunMedium className="w-3.5 h-3.5" />
            <span>IBL</span>
          </button>
          <button
            type="button"
            onClick={() => setShowGrid(!showGrid)}
            className={clsx('inline-flex items-center gap-1 px-2 py-1 rounded-md cursor-pointer', showGrid ? 'text-emerald-400 bg-zinc-800' : 'text-zinc-400 hover:bg-zinc-800')}
          >
            <Grid3X3 className="w-3.5 h-3.5" />
            <span>网格</span>
          </button>
          <button
            type="button"
            onClick={() => setOrthoMode(!orthoMode)}
            className={clsx('px-2 py-1 rounded-md cursor-pointer', orthoMode ? 'bg-indigo-600 text-white' : 'hover:bg-zinc-800')}
            title="透视 / 正交相机切换"
          >
            {orthoMode ? '正交' : '透视'}
          </button>
          {onAttachScreenshot && (
            <button
              type="button"
              disabled={capturingShot}
              onClick={() => void captureToChat()}
              className="inline-flex items-center gap-1 px-2 py-1 rounded-md hover:bg-zinc-800 cursor-pointer disabled:opacity-50"
              title="截图送入左侧对话"
            >
              <Camera className="w-3.5 h-3.5" />
              <span>截图</span>
            </button>
          )}
        </div>

        <div className="flex items-center gap-1">
          {MODEL_VIEW_PRESETS.map((vp) => (
            <button
              key={vp.id}
              type="button"
              onClick={() => resetCamRef.current?.(vp.id)}
              className="px-1.5 py-0.5 rounded hover:bg-zinc-800 text-zinc-300 cursor-pointer"
              title={`切换至${vp.label}视角`}
            >
              {vp.label}
            </button>
          ))}
          <button
            type="button"
            onClick={() => setTreeOpen(!treeOpen)}
            className={clsx('inline-flex items-center gap-1 px-2 py-1 rounded-md cursor-pointer', treeOpen ? 'bg-zinc-700 text-white' : 'hover:bg-zinc-800')}
          >
            <ListTree className="w-3.5 h-3.5" />
            <span>构件</span>
          </button>
          <button
            type="button"
            onClick={() => setInfoOpen(!infoOpen)}
            className="p-1 rounded-md hover:bg-zinc-800 cursor-pointer"
            title="模型尺寸与面数统计"
          >
            <Info className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => resetCamRef.current?.('iso')}
            className="p-1 rounded-md hover:bg-zinc-800 cursor-pointer"
            title="重置视角"
          >
            <RotateCcw className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Three.js 视口 */}
      <div className="relative flex-1 min-h-[320px] rounded-xl overflow-hidden border border-zinc-800 bg-[#181a1f]">
        <div ref={mountRef} className={clsx('w-full h-full', annotateMode ? 'cursor-crosshair' : 'cursor-grab')} />

        {sceneLoading && (
          <div className="absolute inset-0 flex items-center justify-center gap-2 bg-[#181a1f]/70 text-xs text-zinc-300 pointer-events-none">
            <LoaderCircle className="w-4 h-4 animate-spin text-brand" />
            <span>正在加载网格并构建场景…</span>
          </div>
        )}

        {annotateMode && !pendingPin && (
          <div className="absolute left-2.5 top-2.5 px-2.5 py-1 rounded-lg bg-brand/90 text-white text-[11px] pointer-events-none">
            请直接点击三维模型表面添加批注点
          </div>
        )}

        {measureMode && (
          <div className="absolute left-2.5 top-2.5 rounded-lg bg-zinc-900/95 border border-orange-500/60 px-2.5 py-1.5 text-[11px] text-orange-200 flex items-center gap-2">
            {measurePts.length === 0 ? (
              <span>在模型表面依次点击两个点进行测距</span>
            ) : measurePts.length === 1 ? (
              <span>已选第 1 点，请点击第 2 点</span>
            ) : (
              <>
                <span className="font-semibold text-orange-400">
                  直线距离：{formatMeasureDistance(Math.hypot(measurePts[1][0] - measurePts[0][0], measurePts[1][1] - measurePts[0][1], measurePts[1][2] - measurePts[0][2]), measureUnit, stats ? Math.max(...stats.size) : undefined, measureSourceUnit)}
                </span>
                <button
                  type="button"
                  onClick={() => setMeasurePts([])}
                  className="text-[10px] underline text-zinc-300 cursor-pointer"
                >
                  重测
                </button>
              </>
            )}
            <select
              value={measureUnit}
              onChange={(e) => setMeasureUnit(e.target.value as MeasureUnit)}
              className="bg-zinc-800 border border-zinc-700 rounded px-1 py-0.5 text-[10px] text-zinc-200 outline-none"
            >
              <option value="auto">自动</option>
              <option value="m">m</option>
              <option value="mm">mm</option>
            </select>
            <select
              value={measureSourceUnit}
              onChange={(e) => setMeasureSourceUnit(e.target.value as MeasureUnit)}
              title="模型源单位：GLB 无单位元数据，自动=按包围盒猜；米制大模型被误判时手动指定"
              className="bg-zinc-800 border border-zinc-700 rounded px-1 py-0.5 text-[10px] text-zinc-200 outline-none"
            >
              <option value="auto">源单位 自动</option>
              <option value="m">源 米</option>
              <option value="mm">源 毫米</option>
            </select>
          </div>
        )}

        {clipEnabled && (
          <div className="absolute left-2.5 bottom-2.5 rounded-xl bg-zinc-900/95 border border-amber-500/50 px-3 py-2 text-[11px] text-zinc-200 shadow-lg flex items-center gap-2">
            <span className="text-amber-400 font-semibold">剖切轴</span>
            {(['x', 'y', 'z'] as const).map((ax) => (
              <button
                key={ax}
                type="button"
                onClick={() => setClipAxis(ax)}
                className={clsx('px-1.5 py-0.5 rounded uppercase font-mono cursor-pointer', clipAxis === ax ? 'bg-amber-600 text-white' : 'bg-zinc-800 text-zinc-400')}
              >
                {ax}
              </button>
            ))}
            <input
              type="range"
              min={-1}
              max={1}
              step={0.02}
              value={clipOffset}
              onChange={(e) => setClipOffset(Number(e.target.value))}
              className="w-24 accent-amber-500"
            />
            <button
              type="button"
              onClick={() => setClipFlip(!clipFlip)}
              className="px-1.5 py-0.5 rounded bg-zinc-800 hover:bg-zinc-700 text-[10px] cursor-pointer"
            >
              翻转
            </button>
          </div>
        )}

        {infoOpen && stats && (
          <div
            className={clsx(
              'absolute left-2.5 rounded-xl bg-zinc-900/95 border border-zinc-700 p-2.5 text-[11px] text-zinc-200 space-y-1 shadow-lg',
              clipEnabled ? 'bottom-14' : 'bottom-2.5'
            )}
          >
            <div>构件数量：{stats.meshes}</div>
            <div>三角面数：{stats.triangles.toLocaleString()}</div>
            <div className="font-mono text-[10px] text-zinc-400">
              尺寸：{stats.size[0]} × {stats.size[1]} × {stats.size[2]}
            </div>
          </div>
        )}

        {treeOpen && (
          <div className="absolute right-2 top-2 bottom-2 w-60 rounded-xl bg-zinc-900/95 border border-zinc-700 p-2 flex flex-col shadow-xl">
            <div className="flex items-center justify-between text-[11px] font-semibold text-zinc-300 pb-1.5 mb-1.5 border-b border-zinc-800">
              <span>
                模型构件 ({groupedTree.total}
                {groupedTree.total > groupedTree.shown ? ` · 显示前 ${groupedTree.shown}` : ''})
              </span>
              <button
                type="button"
                onClick={() => {
                  for (const obj of sceneObjectsMapRef.current.values()) obj.visible = true
                  setTreeNodes((prev) => prev.map((x) => ({ ...x, visible: true })))
                  renderDirtyRef.current = true
                }}
                className="text-[10px] text-teal-400 hover:underline font-normal cursor-pointer"
              >
                全部显示
              </button>
            </div>
            <div className="relative mb-1.5">
              <Search className="w-3 h-3 text-zinc-500 absolute left-2 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={treeSearch}
                onChange={(e) => setTreeSearch(e.target.value)}
                placeholder="搜索构件或图层…"
                className="w-full pl-6 pr-2 py-1 rounded bg-zinc-800 border border-zinc-700 text-[11px] text-zinc-100 placeholder:text-zinc-500 outline-none focus:border-teal-400"
              />
            </div>
            <div className="flex-1 overflow-y-auto space-y-2">
              {groupedTree.entries.map(([layer, list]) => (
                <div key={layer} className="space-y-0.5">
                  <div className="px-1 text-[10px] font-medium text-zinc-400 truncate">{layer} ({list.length})</div>
                  {list.map((n) => (
                    <div
                      key={n.uuid}
                      onClick={() => setSelectedUuid(n.uuid)}
                      className={clsx(
                        'group flex items-center gap-1.5 px-1.5 py-1 rounded text-[11px] cursor-pointer',
                        selectedUuid === n.uuid
                          ? 'bg-teal-900/60 text-teal-200'
                          : 'text-zinc-200 hover:bg-zinc-800'
                      )}
                    >
                      <input
                        type="checkbox"
                        checked={n.visible}
                        onClick={(e) => e.stopPropagation()}
                        onChange={(e) => {
                          const obj = sceneObjectsMapRef.current.get(n.uuid)
                          if (obj) obj.visible = e.target.checked
                          renderDirtyRef.current = true
                          setTreeNodes((prev) =>
                            prev.map((x) => (x.uuid === n.uuid ? { ...x, visible: e.target.checked } : x))
                          )
                        }}
                      />
                      <span
                        className="truncate flex-1"
                        onDoubleClick={() => focusObjRef.current?.(n.uuid)}
                      >
                        {n.name}
                      </span>
                      <button
                        type="button"
                        title="单独显示并聚焦"
                        onClick={(e) => {
                          e.stopPropagation()
                          for (const [uid, obj] of sceneObjectsMapRef.current.entries()) obj.visible = uid === n.uuid
                          setTreeNodes((prev) => prev.map((x) => ({ ...x, visible: x.uuid === n.uuid })))
                          setSelectedUuid(n.uuid)
                          focusObjRef.current?.(n.uuid)
                        }}
                        className="opacity-0 group-hover:opacity-100 text-[10px] text-teal-400 hover:underline cursor-pointer shrink-0"
                      >
                        聚焦
                      </button>
                    </div>
                  ))}
                </div>
              ))}
            </div>
          </div>
        )}

        {pendingPin && (
          <div className="absolute inset-x-3 bottom-3 rounded-xl bg-zinc-900/95 border border-teal-500/60 p-2.5 shadow-xl space-y-2">
            <div className="text-[11px] text-teal-300">
              构件「{pendingPin.objectName}」坐标 ({pendingPin.point.join(', ')})：
            </div>
            <div className="flex items-center gap-1.5">
              <input
                type="text"
                autoFocus
                value={pinNote}
                onChange={(e) => setPinNote(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter') confirmPinAnnotation() }}
                placeholder="输入针对该构件的修改意见…"
                className="flex-1 px-2.5 py-1.5 rounded-lg bg-zinc-800 border border-zinc-700 text-xs text-white outline-none focus:border-teal-400"
              />
              <button type="button" onClick={() => setPendingPin(null)} className="px-2 py-1.5 text-xs text-zinc-400 hover:text-white cursor-pointer">
                取消
              </button>
              <button type="button" onClick={confirmPinAnnotation} className="px-3 py-1.5 rounded-lg bg-brand text-white text-xs font-medium hover:bg-brand-hover cursor-pointer">
                确定
              </button>
            </div>
          </div>
        )}
      </div>

      {annotations.length > 0 && (
        <div className="rounded-xl border border-brand-border bg-brand-soft p-2.5 space-y-1.5">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-brand-deep">已标记 {annotations.length} 处三维模型批注</span>
            <button
              type="button"
              onClick={attachToChat}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-brand text-white text-xs font-medium hover:bg-brand-hover cursor-pointer"
            >
              <MessageSquarePlus className="w-3.5 h-3.5" />
              <span>加入对话</span>
            </button>
          </div>
          <div className="space-y-1 max-h-24 overflow-y-auto">
            {annotations.map((a, idx) => (
              <div key={a.id} className="flex items-center justify-between gap-2 text-[11px] text-zinc-700">
                <span className="truncate"><strong className="text-brand">#{idx + 1}</strong> [{a.objectName}] {a.note}</span>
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
