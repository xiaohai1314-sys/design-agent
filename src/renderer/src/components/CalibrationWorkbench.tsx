import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import clsx from 'clsx'
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  BookmarkPlus,
  Building2,
  Check,
  CheckCircle2,
  Compass,
  FileDown,
  FolderOpen,
  Info,
  Layers,
  Loader2,
  Maximize,
  Plus,
  RefreshCw,
  Send,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Upload,
  XCircle
} from 'lucide-react'
import type {
  CalibrationBuildResult,
  CalibrationBuildingReport,
  CalibrationDecisionPayload,
  CalibrationFrameInfo,
  CalibrationInspectResult,
  CalibrationLayerPreviewResult,
  CalibrationLayerTemplate
} from '@shared/ipc'
import { LAYER_ROLES } from './planReviewModel'
import { PlanReviewModal } from './PlanReviewModal'
import { ModelViewerPanel } from './ModelViewerPanel'

/** 2D 叠图配色：基准层 / 对比层。图例色块与 SVG 描边共用，避免两处各写一个色值后漂移。 */
const OVERLAY_BASE_COLOR = '#2563eb'
const OVERLAY_CMP_COLOR = '#f97316'

export interface CalibrationWorkbenchProps {
  rootDir?: string
  onBackToChat: () => void
  onSendToModeling: (payload: { outputPath: string; isBuilding: boolean; summary: string }) => void
}

interface FrameSelectionItem {
  key: string
  file: string
  fileName: string
  info: CalibrationFrameInfo
  selected: boolean
  kind: 'plan' | 'elevation' | 'section' | 'ignore'
  level: number | 'roof'
}

type WizardStep = 1 | 2 | 3 | 4

const STEPS: Array<{ id: WizardStep; title: string; subtitle: string }> = [
  { id: 1, title: '1. 体检分幅', subtitle: '导图排雷与选定平立剖' },
  { id: 2, title: '2. 图层映射', subtitle: '悬停红线高亮与模板复用' },
  { id: 3, title: '3. 平立剖校准', subtitle: '冲突裁决与多层 2D 叠图' },
  { id: 4, title: '4. 异常精修', subtitle: '定位修正与场地屋顶补全' }
]

const BUILDING_TYPES = [
  { value: '', label: '自动识别' },
  { value: 'residential', label: '住宅 / 家装' },
  { value: 'education', label: '教育建筑' },
  { value: 'office', label: '办公建筑' },
  { value: 'commercial', label: '商业建筑' },
  { value: 'medical', label: '医疗建筑' }
]

export const CalibrationWorkbench: React.FC<CalibrationWorkbenchProps> = ({
  rootDir,
  onBackToChat,
  onSendToModeling
}) => {
  const [step, setStep] = useState<WizardStep>(1)
  const [busyText, setBusyText] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [toast, setToast] = useState<string | null>(null)
  const [dragOver, setDragOver] = useState(false)

  // Step 1: 体检与分幅
  const [inspectedFiles, setInspectedFiles] = useState<CalibrationInspectResult[]>([])
  const [frames, setFrames] = useState<FrameSelectionItem[]>([])
  const [thumbs, setThumbs] = useState<Record<string, string>>({})

  // Step 2: 图层预览、悬停高亮与模板
  const [templates, setTemplates] = useState<CalibrationLayerTemplate[]>([])
  const [previewFrameKey, setPreviewFrameKey] = useState<string | null>(null)
  const [layerPreview, setLayerPreview] = useState<CalibrationLayerPreviewResult | null>(null)
  const [previewBackdrop, setPreviewBackdrop] = useState<string | null>(null)
  const [previewOpacity, setPreviewOpacity] = useState(0.72)
  const [previewView, setPreviewView] = useState({ x: 0, y: -10000, w: 10000, h: 10000 })
  const [layerRoles, setLayerRoles] = useState<Record<string, string>>({})
  const [hoveredLayer, setHoveredLayer] = useState<string | null>(null)
  const [pinnedLayer, setPinnedLayer] = useState<string | null>(null)
  const [fullLayerVectors, setFullLayerVectors] = useState<Record<string, { segments: Array<[number, number, number, number]>; total: number }>>({})
  const [loadingFullLayer, setLoadingFullLayer] = useState<string | null>(null)
  const [newTplName, setNewTplName] = useState('')
  const [defaultHeight, setDefaultHeight] = useState(2800)
  const [buildingType, setBuildingType] = useState('')
  const previewDragRef = useRef<{ sx: number; sy: number; vx: number; vy: number } | null>(null)
  const previewSvgRef = useRef<SVGSVGElement | null>(null)

  // Step 3: 平立剖校准与 2D 多层叠图
  const [buildResult, setBuildResult] = useState<CalibrationBuildResult | null>(null)
  const [report, setReport] = useState<CalibrationBuildingReport | null>(null)
  const [draftHeights, setDraftHeights] = useState<Record<string, string>>({})
  const [draftOffsets, setDraftOffsets] = useState<Record<string, [string, string]>>({})
  const [draftParapet, setDraftParapet] = useState<string>('')
  const [draftGroundElev, setDraftGroundElev] = useState<string>('')
  const [conflictChoices, setConflictChoices] = useState<Record<string, 'plan' | 'elev'>>({})
  const [overlayBaseLevel, setOverlayBaseLevel] = useState<number | null>(null)
  const [overlayCmpLevel, setOverlayCmpLevel] = useState<number | null>(null)

  // Step 4: 精修楼层与相邻层叠看
  const [activeReviewLevel, setActiveReviewLevel] = useState<number | null>(null)
  const [reviewOverlayLevel, setReviewOverlayLevel] = useState<number | 'none'>('none')
  const [reviewReloadKey, setReviewReloadKey] = useState(0)

  // 内置 3D GLB 预览弹窗
  const [glbPreview, setGlbPreview] = useState<{
    path: string
    name: string
    triangles: number
    bytes: number
  } | null>(null)

  const flashToast = useCallback((msg: string) => {
    setToast(msg)
    window.setTimeout(() => setToast((cur) => (cur === msg ? null : cur)), 2800)
  }, [])

  // 初始载入图层模板
  useEffect(() => {
    void window.designAgent.calibration.listTemplates().then(setTemplates).catch(() => {})
  }, [])

  // 异步载入图幅缩略图
  useEffect(() => {
    let cancelled = false
    const missing = frames.filter((f) => f.info.thumb && !thumbs[f.key])
    if (missing.length === 0) return
    void Promise.all(
      missing.map(async (f) => {
        try {
          const res = await window.designAgent.files.readThumb(f.info.thumb!)
          if (!cancelled && res.ok && res.dataUrl) {
            setThumbs((prev) => ({ ...prev, [f.key]: res.dataUrl! }))
          }
        } catch {
          // ignore
        }
      })
    )
    return () => {
      cancelled = true
    }
  }, [frames, thumbs])

  // ---------------- Step 1: 导入并体检图纸 ----------------

  const inspectPaths = useCallback(
    async (filePaths: string[]) => {
      const cadPaths = filePaths.filter((p) => /\.(dwg|dxf)$/i.test(p))
      if (cadPaths.length === 0) {
        setError('请选择或拖入 .dwg / .dxf 格式的 CAD 图纸')
        return
      }
      setError(null)
      setBusyText(`正在体检与分幅解析 ${cadPaths.length} 份图纸…`)
      try {
        const nextInspected: CalibrationInspectResult[] = []
        for (const fp of cadPaths) {
          const res = await window.designAgent.calibration.inspect({ filePath: fp, rootDir })
          nextInspected.push(res)
        }
        setInspectedFiles((prev) => {
          const byFile = new Map(prev.map((x) => [x.file, x]))
          for (const item of nextInspected) byFile.set(item.file, item)
          return [...byFile.values()]
        })
        setFrames((prev) => {
          const existing = new Map(prev.map((x) => [x.key, x]))
          let nextAutoLv = 1
          for (const res of nextInspected) {
            for (const f of res.frames) {
              const key = `${res.file}::${f.frame}`
              const lv: number | 'roof' =
                f.level === 'roof'
                  ? 'roof'
                  : typeof f.level === 'number'
                    ? f.level
                    : f.kind === 'plan'
                      ? nextAutoLv++
                      : 1
              existing.set(key, {
                key,
                file: res.file,
                fileName: res.name,
                info: f,
                selected: f.kind !== 'ignore',
                kind: f.kind,
                level: lv
              })
            }
          }
          return [...existing.values()]
        })
        flashToast(`已完成 ${nextInspected.length} 份图纸体检与分幅`)
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err))
      } finally {
        setBusyText(null)
      }
    },
    [rootDir, flashToast]
  )

  const handlePickFiles = async (): Promise<void> => {
    const picked = await window.designAgent.calibration.pickFiles()
    if (picked.length > 0) {
      await inspectPaths(picked.map((p) => p.path))
    }
  }

  const handleDrop = async (e: React.DragEvent<HTMLDivElement>): Promise<void> => {
    e.preventDefault()
    setDragOver(false)
    const dropped = Array.from(e.dataTransfer.files)
    const paths: string[] = []
    for (const file of dropped) {
      try {
        const p = await window.designAgent.app?.getPathForFile(file)
        if (p) paths.push(p)
      } catch {
        // ignore
      }
    }
    if (paths.length > 0) await inspectPaths(paths)
  }

  const removeFile = (filePath: string): void => {
    setInspectedFiles((prev) => prev.filter((x) => x.file !== filePath))
    setFrames((prev) => prev.filter((x) => x.file !== filePath))
  }

  const selectedPlans = useMemo(
    () => frames.filter((f) => f.selected && f.kind === 'plan'),
    [frames]
  )
  const selectedElevs = useMemo(
    () => frames.filter((f) => f.selected && (f.kind === 'elevation' || f.kind === 'section')),
    [frames]
  )

  // ---------------- Step 2: 载入图层底图 + 60fps 悬停高亮 ----------------

  const loadLayerPreviewFor = useCallback(
    async (item: FrameSelectionItem) => {
      setError(null)
      setPreviewFrameKey(item.key)
      setHoveredLayer(null)
      setPinnedLayer(null)
      setFullLayerVectors({})
      setLoadingFullLayer(null)
      setBusyText(`正在生成「${item.info.label}」底图与图层矢量索引…`)
      try {
        const res = await window.designAgent.calibration.layerPreview({
          filePath: item.file,
          frame: item.info.frame,
          rootDir
        })
        setLayerPreview(res)
        const [ex0, ey0, ex1, ey1] = res.extent
        setPreviewView({ x: ex0, y: -ey1, w: Math.max(100, ex1 - ex0), h: Math.max(100, ey1 - ey0) })
        // 合并已有映射（保留用户已改过的，未填的用自动初猜）
        setLayerRoles((prev) => {
          const next = { ...prev }
          for (const l of res.layers) {
            if (next[l.name] === undefined) next[l.name] = l.role || ''
          }
          return next
        })
        const imgRes = await window.designAgent.files.readPreview(res.image)
        if (imgRes.kind === 'image' && imgRes.content && imgRes.mime) {
          // readPreview 返回的 content 已经是完整 data URL，这里不能再包一层
          setPreviewBackdrop(imgRes.content)
        } else {
          setPreviewBackdrop(null)
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err))
      } finally {
        setBusyText(null)
      }
    },
    [rootDir]
  )

  const goToStep2 = async (): Promise<void> => {
    if (selectedPlans.length === 0) {
      setError('请至少勾选 1 个平面图幅')
      return
    }
    setStep(2)
    const target = selectedPlans.find((p) => p.key === previewFrameKey) ?? selectedPlans[0]
    if (!layerPreview || layerPreview.file !== target.file || layerPreview.frame !== target.info.frame) {
      await loadLayerPreviewFor(target)
    }
  }

  const applyTemplateToRoles = (tpl: CalibrationLayerTemplate): void => {
    const upperMap = new Map(Object.entries(tpl.roles).map(([k, v]) => [k.toUpperCase(), v]))
    const currentNames = layerPreview?.layers.map((l) => l.name) ?? Object.keys(layerRoles)
    let hitCount = 0
    setLayerRoles((prev) => {
      const next = { ...prev }
      for (const name of currentNames) {
        const hit = tpl.roles[name] ?? upperMap.get(name.toUpperCase())
        if (hit) {
          next[name] = hit
          hitCount++
        }
      }
      return next
    })
    flashToast(`已套用模板「${tpl.name}」（命中 ${hitCount} 个图层）`)
  }

  const handleSaveTemplate = async (name: string, roles: Record<string, string>): Promise<void> => {
    const clean: Record<string, string> = {}
    for (const [k, v] of Object.entries(roles)) {
      if (v) clean[k] = v
    }
    const nextList = await window.designAgent.calibration.saveTemplate({ name, roles: clean })
    setTemplates(nextList)
    flashToast(`已保存图层模板「${name}」`)
  }

  const handleDeleteTemplate = async (id: string): Promise<void> => {
    const nextList = await window.designAgent.calibration.deleteTemplate(id)
    setTemplates(nextList)
    flashToast('已删除自定义模板')
  }

  const fetchFullLayerVectors = useCallback(
    async (layerName: string) => {
      if (!layerPreview || fullLayerVectors[layerName] || loadingFullLayer === layerName) return
      setLoadingFullLayer(layerName)
      try {
        const res = await window.designAgent.calibration.layerVectors({
          filePath: layerPreview.file,
          frame: layerPreview.frame,
          layer: layerName,
          rootDir
        })
        setFullLayerVectors((prev) => ({
          ...prev,
          [layerName]: { segments: res.segments, total: res.total }
        }))
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err))
      } finally {
        setLoadingFullLayer((cur) => (cur === layerName ? null : cur))
      }
    },
    [layerPreview, fullLayerVectors, loadingFullLayer, rootDir]
  )

  const activePreviewHighlightLayer = hoveredLayer ?? pinnedLayer
  const previewHighlightMeta = useMemo(() => {
    if (!activePreviewHighlightLayer || !layerPreview) return null
    const full = fullLayerVectors[activePreviewHighlightLayer]
    const segs = full?.segments ?? layerPreview.layer_vectors?.[activePreviewHighlightLayer]
    if (!segs?.length) return null
    const total = full?.total ?? layerPreview.layer_vector_totals?.[activePreviewHighlightLayer] ?? segs.length
    const parts: string[] = []
    for (let i = 0; i < segs.length; i++) {
      const [x0, y0, x1, y1] = segs[i]
      parts.push(`M${x0} ${-y0}L${x1} ${-y1}`)
    }
    return {
      layer: activePreviewHighlightLayer,
      path: parts.join(''),
      shown: segs.length,
      total,
      isSampled: total > segs.length,
      isFullLoaded: Boolean(full)
    }
  }, [activePreviewHighlightLayer, layerPreview, fullLayerVectors])
  const previewHighlightPath = previewHighlightMeta?.path ?? ''

  const fitPreviewView = (): void => {
    if (!layerPreview) return
    const [ex0, ey0, ex1, ey1] = layerPreview.extent
    setPreviewView({ x: ex0, y: -ey1, w: Math.max(100, ex1 - ex0), h: Math.max(100, ey1 - ey0) })
  }

  // ---------------- Step 2 → Step 3: 提取并整楼校准 ----------------

  const syncDraftsFromReport = useCallback((rep: CalibrationBuildingReport) => {
    const hs: Record<string, string> = {}
    const offs: Record<string, [string, string]> = {}
    for (const fl of rep.floors) {
      hs[String(fl.level)] = String(Math.round(fl.height))
      offs[String(fl.level)] = ['0', '0']
    }
    setDraftHeights(hs)
    setDraftOffsets(offs)
    setDraftParapet(rep.facade.parapet_height != null ? String(Math.round(rep.facade.parapet_height)) : '')
    setDraftGroundElev(rep.facade.ground_elevation != null ? String(Math.round(rep.facade.ground_elevation)) : '')
    const cc: Record<string, 'plan' | 'elev'> = {}
    for (const c of rep.conflicts) {
      cc[c.id] = c.current_choice === 'plan' ? 'plan' : 'elev'
    }
    setConflictChoices(cc)
    if (rep.floors.length > 0) {
      setOverlayBaseLevel(rep.floors[0].level)
      setOverlayCmpLevel(rep.floors.length > 1 ? rep.floors[1].level : null)
    }
  }, [])

  const runBuildAndDiagnose = async (): Promise<void> => {
    if (selectedPlans.length === 0) {
      setError('请至少保留 1 个平面图幅')
      return
    }
    setError(null)
    setBusyText(`正在提取 ${selectedPlans.length} 个楼层并执行平立剖联动校准…`)
    try {
      const res = await window.designAgent.calibration.build({
        rootDir,
        planEntries: selectedPlans.map((p) => ({
          file: p.file,
          frame: p.info.frame,
          level: p.level,
          label: p.info.label
        })),
        elevEntries: selectedElevs.map((e) => ({
          file: e.file,
          frame: e.info.frame,
          kind: e.kind === 'section' ? 'section' : 'elevation'
        })),
        layerRoles,
        defaultHeight,
        buildingType: buildingType || undefined
      })
      setBuildResult(res)
      setReport(res.report)
      syncDraftsFromReport(res.report)
      if (res.floorPlans.length > 0) {
        setActiveReviewLevel(res.floorPlans[0].level)
        setReviewOverlayLevel(res.floorPlans.length > 1 ? res.floorPlans[1].level : 'none')
      }
      setStep(3)
      flashToast(`提取完成：共 ${res.report.floors.length} 层，发现 ${res.report.conflicts.length} 条校准/冲突提示`)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusyText(null)
    }
  }

  // ---------------- Step 3: 应用裁决并进入第 4 步 ----------------

  const handleApplyDecisions = async (goStep4: boolean): Promise<void> => {
    if (!buildResult || !report) return
    setError(null)
    setBusyText('正在应用层高、对齐与平立剖裁决…')
    try {
      const decisions: CalibrationDecisionPayload = {
        floor_heights: {},
        floor_offsets: {},
        opening_overrides: []
      }
      for (const fl of report.floors) {
        const lk = String(fl.level)
        const nh = Number(draftHeights[lk])
        if (Number.isFinite(nh) && nh >= 1800 && Math.abs(nh - fl.height) > 0.5) {
          decisions.floor_heights![lk] = nh
        }
        const [dxS, dyS] = draftOffsets[lk] ?? ['0', '0']
        const dx = Number(dxS) || 0
        const dy = Number(dyS) || 0
        if (Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5) {
          decisions.floor_offsets![lk] = [dx, dy]
        }
      }
      if (draftParapet.trim() !== '' && Number.isFinite(Number(draftParapet))) {
        decisions.parapet_height = Number(draftParapet)
      }
      if (draftGroundElev.trim() !== '' && Number.isFinite(Number(draftGroundElev))) {
        decisions.ground_elevation = Number(draftGroundElev)
      }
      // 冲突单条裁决（如：选择「采纳平面 900mm 窗台」回退立面校准）
      for (const c of report.conflicts) {
        const chosen = conflictChoices[c.id]
        if (c.category === 'window_sill' && chosen === 'plan' && c.level != null) {
          decisions.opening_overrides!.push({ level: c.level, only_calibrated: true, sill: 900 })
        } else if (c.category === 'parapet' && chosen === 'plan') {
          decisions.parapet_height = 1100
        }
      }
      const nextReport = await window.designAgent.calibration.applyDecisions({
        outputPath: buildResult.outputPath,
        decisions
      })
      setReport(nextReport)
      syncDraftsFromReport(nextReport)
      setReviewReloadKey((k) => k + 1)
      flashToast('平立剖校准已写回文件')
      if (goStep4) setStep(4)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusyText(null)
    }
  }

  // Step 3 2D 多层叠图 SVG 数据
  const overlaySvgData = useMemo(() => {
    if (!report) return null
    const baseFl = report.floors.find((f) => f.level === overlayBaseLevel) ?? report.floors[0]
    const cmpFl = overlayCmpLevel != null && overlayCmpLevel !== baseFl?.level
      ? report.floors.find((f) => f.level === overlayCmpLevel) ?? null
      : null
    if (!baseFl) return null
    const [dxBase, dyBase] = draftOffsets[String(baseFl.level)]?.map((v) => Number(v) || 0) ?? [0, 0]
    const [dxCmp, dyCmp] = cmpFl ? (draftOffsets[String(cmpFl.level)]?.map((v) => Number(v) || 0) ?? [0, 0]) : [0, 0]

    let minX = Infinity
    let minY = Infinity
    let maxX = -Infinity
    let maxY = -Infinity
    const toPath = (segs: Array<[number, number, number, number]>, dx: number, dy: number): string => {
      const parts: string[] = []
      for (const [x0, y0, x1, y1] of segs) {
        const ax = x0 + dx
        const ay = y0 + dy
        const bx = x1 + dx
        const by = y1 + dy
        minX = Math.min(minX, ax, bx)
        minY = Math.min(minY, ay, by)
        maxX = Math.max(maxX, ax, bx)
        maxY = Math.max(maxY, ay, by)
        parts.push(`M${ax} ${-ay}L${bx} ${-by}`)
      }
      return parts.join('')
    }
    const basePath = toPath(baseFl.wall_segments, dxBase, dyBase)
    const cmpPath = cmpFl ? toPath(cmpFl.wall_segments, dxCmp, dyCmp) : ''
    if (!Number.isFinite(minX)) {
      minX = 0
      minY = 0
      maxX = 10000
      maxY = 10000
    }
    const pad = Math.max(maxX - minX, maxY - minY) * 0.08 + 500
    return {
      baseFl,
      cmpFl,
      basePath,
      cmpPath,
      viewBox: `${minX - pad} ${-(maxY + pad)} ${maxX - minX + pad * 2} ${maxY - minY + pad * 2}`,
      strokeW: Math.max((maxX - minX) / 280, 35)
    }
  }, [report, overlayBaseLevel, overlayCmpLevel, draftOffsets])

  // Step 4 当前精修楼层 + 叠看相邻层墙线
  const activeReviewFloor = useMemo(() => {
    if (!buildResult) return null
    return buildResult.floorPlans.find((f) => f.level === activeReviewLevel) ?? buildResult.floorPlans[0] ?? null
  }, [buildResult, activeReviewLevel])

  const reviewOverlaySegments = useMemo(() => {
    if (!report || reviewOverlayLevel === 'none' || reviewOverlayLevel === activeReviewFloor?.level) return undefined
    return report.floors.find((f) => f.level === reviewOverlayLevel)?.wall_segments
  }, [report, reviewOverlayLevel, activeReviewFloor])

  const reviewOverlayLabel = useMemo(() => {
    if (!report || reviewOverlayLevel === 'none') return undefined
    const fl = report.floors.find((f) => f.level === reviewOverlayLevel)
    return fl ? `叠看 ${fl.name}` : undefined
  }, [report, reviewOverlayLevel])

  /** 导出标准分层 DXF：给团队其他软件接手用（图层名是 1F-WALL / 2F-DOOR 这种，喂回 plan_extract 也能认出来） */
  const handleExportDxf = async (): Promise<void> => {
    if (!buildResult) return
    setBusyText('正在导出标准分层 DXF…')
    try {
      const res = await window.designAgent.calibration.exportDxf({ outputPath: buildResult.outputPath })
      const name = res.path.split(/[\\/]/).pop() ?? res.path
      flashToast(`已导出 ${name}（${res.layers.length} 个图层）`)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusyText(null)
    }
  }

  /** 无 SketchUp 兜底：纯 Python 零依赖一键导出标准 glTF 2.0 (.glb) 三维白模并在内置 3D 视口直接预览 */
  const handleExportGlb = async (): Promise<void> => {
    if (!buildResult) return
    setBusyText('正在生成标准 GLB 三维白模…')
    try {
      const res = await window.designAgent.calibration.exportGlb({ sourcePath: buildResult.outputPath })
      const name = res.path.split(/[\\/]/).pop() ?? res.path
      setGlbPreview({ path: res.path, name, triangles: res.triangles, bytes: res.bytes })
      flashToast(`已生成 ${name}（${res.triangles} 面 · ${(res.bytes / 1024).toFixed(0)} KB）`)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusyText(null)
    }
  }

  const handleSendToAI = (): void => {
    if (!buildResult || !report) return
    const floorDesc = report.floors.map((f) => `${f.name}(标高${f.elevation}mm/层高${f.height}mm)`).join('、')
    const summary = buildResult.isBuilding
      ? `已完成 ${report.floors.length} 层整楼校准（${floorDesc}），请直接基于校准好的 building.json 调用 SketchUp 建模并执行 plan_verify 核对。`
      : `已完成单层平面校准（${floorDesc}），请直接基于校准好的 plan.json 调用 SketchUp 建模并执行 plan_verify 核对。`
    onSendToModeling({
      outputPath: buildResult.outputPath,
      isBuilding: buildResult.isBuilding,
      summary
    })
  }

  return (
    <div className="flex-1 min-w-0 h-full flex flex-col bg-[#f6f7f9] text-ink overflow-hidden select-none">
      {/* 顶部全屏工作台导航条 */}
      <header className="h-13 shrink-0 px-4 bg-surface border-b border-line flex items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 min-w-0">
          <button
            type="button"
            onClick={onBackToChat}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs text-muted-ink hover:text-ink hover:bg-surface-hover cursor-pointer shrink-0"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>返回对话</span>
          </button>
          <div className="h-4 w-px bg-line shrink-0" />
          <div className="flex items-center gap-2 min-w-0">
            <div className="w-7 h-7 rounded-lg bg-brand text-white flex items-center justify-center shrink-0">
              <Compass className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <div className="text-xs font-semibold text-ink truncate">图纸校准台 · AI 建模前处理</div>
              <div className="text-[10px] text-subtle-ink truncate">把原始 CAD 洗成毫米级精准数据包，再交由 AI / SketchUp 一键建模</div>
            </div>
          </div>
        </div>

        {/* 4 步进度条 */}
        <nav className="hidden lg:flex items-center gap-1 bg-surface-hover/90 p-1 rounded-xl">
          {STEPS.map((s) => {
            const enabled =
              s.id === 1 ||
              (s.id === 2 && selectedPlans.length > 0) ||
              ((s.id === 3 || s.id === 4) && Boolean(buildResult))
            const active = step === s.id
            const done = step > s.id && enabled
            return (
              <button
                key={s.id}
                type="button"
                disabled={!enabled}
                onClick={() => {
                  if (s.id === 2) void goToStep2()
                  else setStep(s.id)
                }}
                className={clsx(
                  'px-3 py-1.5 rounded-lg text-xs transition-all flex items-center gap-1.5',
                  active
                    ? 'bg-surface text-brand font-semibold shadow-2xs'
                    : enabled
                      ? 'text-secondary-ink hover:bg-surface/70 cursor-pointer'
                      : 'text-subtle-ink cursor-not-allowed'
                )}
              >
                {done && <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />}
                <span>{s.title}</span>
              </button>
            )
          })}
        </nav>

        {/* 右侧产出操作 */}
        <div className="flex items-center gap-2 shrink-0">
          {buildResult && (
            <>
              <button
                type="button"
                onClick={() => void window.designAgent.shell.showItemInFolder(buildResult.outputPath)}
                title={buildResult.outputPath}
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-line bg-surface text-xs text-secondary-ink hover:bg-surface-hover cursor-pointer"
              >
                <FolderOpen className="w-3.5 h-3.5" />
                <span>定位标准包</span>
              </button>
              <button
                type="button"
                onClick={() => void handleExportDxf()}
                title="按 1F-WALL / 2F-DOOR 这样的标准图层导出 DXF，方便给其他软件接手"
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-line bg-surface text-xs text-secondary-ink hover:bg-surface-hover cursor-pointer"
              >
                <FileDown className="w-3.5 h-3.5" />
                <span>导出 DXF</span>
              </button>
              <button
                type="button"
                onClick={() => void handleExportGlb()}
                title="无需安装 SketchUp，生成标准 glTF 2.0 (.glb) 三维白模并在内置 3D 预览器中 360° 旋转、剖切检查"
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-line bg-surface text-xs text-secondary-ink hover:bg-surface-hover cursor-pointer"
              >
                <Building2 className="w-3.5 h-3.5" />
                <span>3D 预览 / GLB</span>
              </button>
              <button
                type="button"
                onClick={handleSendToAI}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-brand text-white text-xs font-medium hover:bg-brand-hover shadow-2xs cursor-pointer"
              >
                <Send className="w-3.5 h-3.5" />
                <span>发送到 AI 建模</span>
              </button>
            </>
          )}
        </div>
      </header>

      {/* 全局错误与 Toast 条 */}
      {error && (
        <div className="px-4 py-2 bg-rose-50 border-b border-rose-200 text-xs text-rose-700 flex items-center justify-between gap-2 shrink-0">
          <span className="truncate">{error}</span>
          <button type="button" onClick={() => setError(null)} className="text-rose-500 hover:text-rose-800 cursor-pointer">
            关闭
          </button>
        </div>
      )}
      {toast && (
        <div className="fixed bottom-5 right-5 z-50 px-3.5 py-2 rounded-xl bg-shade-strong text-white text-xs shadow-lg">
          {toast}
        </div>
      )}
      {busyText && (
        <div className="px-4 py-1.5 bg-brand-soft border-b border-brand-border text-xs text-brand flex items-center gap-2 shrink-0">
          <Loader2 className="w-3.5 h-3.5 animate-spin" />
          <span>{busyText}</span>
        </div>
      )}

      {/* ================================================================ STEP 1: 体检与分幅 */}
      {step === 1 && (
        <div
          className="flex-1 min-h-0 flex flex-col overflow-hidden"
          onDragOver={(e) => {
            e.preventDefault()
            setDragOver(true)
          }}
          onDragLeave={() => setDragOver(false)}
          onDrop={(e) => void handleDrop(e)}
        >
          <div className="flex-1 min-h-0 overflow-y-auto p-5 space-y-5">
            {/* 导入区 */}
            <div
              className={clsx(
                'rounded-2xl border-2 border-dashed p-6 transition-all bg-surface flex flex-col sm:flex-row items-center justify-between gap-4',
                dragOver ? 'border-brand bg-brand-soft/60' : 'border-line-strong'
              )}
            >
              <div className="flex items-center gap-3.5">
                <div className="w-11 h-11 rounded-xl bg-brand-soft text-brand flex items-center justify-center shrink-0">
                  <Upload className="w-5 h-5" />
                </div>
                <div>
                  <div className="text-sm font-semibold text-ink">
                    拖入或选择 DWG / DXF 施工图（支持单文件多图幅，或一次选入多层 + 立面/剖面）
                  </div>
                  <div className="text-xs text-subtle-ink mt-0.5">
                    自动完成天正对象排雷、单位换算、图幅缩略图切分与平立剖分类；天正原图请先导出 T3 版本。
                  </div>
                </div>
              </div>
              <button
                type="button"
                disabled={Boolean(busyText)}
                onClick={() => void handlePickFiles()}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-shade-strong text-white text-xs font-medium hover:bg-shade-raised disabled:opacity-40 cursor-pointer shrink-0"
              >
                <Plus className="w-4 h-4" />
                <span>添加 CAD 图纸</span>
              </button>
            </div>

            {/* 体检诊断报告 */}
            {inspectedFiles.length > 0 && (
              <section className="space-y-2.5">
                <div className="text-xs font-semibold text-secondary-ink flex items-center gap-2">
                  <span>图纸体检报告</span>
                  <span className="text-subtle-ink font-normal">已导入 {inspectedFiles.length} 份文件</span>
                </div>
                <div className="grid grid-cols-1 xl:grid-cols-2 gap-3">
                  {inspectedFiles.map((file) => (
                    <div key={file.file} className="rounded-xl border border-line bg-surface p-3.5 space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <div className="min-w-0">
                          <div className="text-xs font-semibold text-ink truncate" title={file.file}>
                            {file.name}
                          </div>
                          <div className="text-[11px] text-subtle-ink">
                            单位：{file.units} · 图幅 {file.frames.length} 个
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => removeFile(file.file)}
                          className="p-1 rounded-md text-subtle-ink hover:text-rose-600 hover:bg-rose-50 cursor-pointer"
                          title="移除该图纸"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                      <div className="space-y-1.5">
                        {file.checks.map((chk, idx) => (
                          <div
                            key={`${chk.code}-${idx}`}
                            className={clsx(
                              'rounded-lg px-2.5 py-1.5 text-[11px] flex items-start gap-2',
                              chk.severity === 'error'
                                ? 'bg-rose-50 text-rose-800 border border-rose-200'
                                : chk.severity === 'warn'
                                  ? 'bg-amber-50 text-amber-800 border border-amber-200'
                                  : chk.severity === 'info'
                                    ? 'bg-sky-50 text-sky-800 border border-sky-200'
                                    : 'bg-emerald-50 text-emerald-800 border border-emerald-200'
                            )}
                          >
                            {chk.severity === 'error' ? (
                              <XCircle className="w-3.5 h-3.5 shrink-0 mt-0.5 text-rose-600" />
                            ) : chk.severity === 'warn' ? (
                              <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5 text-amber-600" />
                            ) : chk.severity === 'info' ? (
                              <Info className="w-3.5 h-3.5 shrink-0 mt-0.5 text-sky-600" />
                            ) : (
                              <CheckCircle2 className="w-3.5 h-3.5 shrink-0 mt-0.5 text-emerald-600" />
                            )}
                            <div className="min-w-0">
                              <div className="font-medium">{chk.title}</div>
                              <div className="opacity-85 leading-relaxed">{chk.detail}</div>
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              </section>
            )}

            {/* 图幅卡片网格 */}
            {frames.length > 0 && (
              <section className="space-y-2.5">
                <div className="flex items-center justify-between">
                  <div className="text-xs font-semibold text-secondary-ink">
                    候选图幅与角色分配（共 {frames.length} 幅 · 已选平面 {selectedPlans.length} 幅 · 立面/剖面 {selectedElevs.length} 幅）
                  </div>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3.5">
                  {frames.map((item) => (
                    <div
                      key={item.key}
                      className={clsx(
                        'rounded-xl border bg-surface overflow-hidden transition-all flex flex-col',
                        item.selected && item.kind !== 'ignore'
                          ? 'border-brand ring-1 ring-brand-border shadow-2xs'
                          : 'border-line opacity-70'
                      )}
                    >
                      <div className="h-36 bg-surface-muted border-b border-line flex items-center justify-center relative overflow-hidden p-2">
                        {thumbs[item.key] ? (
                          <img src={thumbs[item.key]} alt={item.info.label} className="max-w-full max-h-full object-contain" />
                        ) : (
                          <span className="text-[11px] text-subtle-ink">正在生成缩略图…</span>
                        )}
                        <label className="absolute top-2 left-2 inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-surface/95 border border-line text-[11px] font-medium cursor-pointer shadow-2xs">
                          <input
                            type="checkbox"
                            checked={item.selected}
                            onChange={(e) => {
                              const checked = e.target.checked
                              setFrames((prev) =>
                                prev.map((x) =>
                                  x.key === item.key
                                    ? { ...x, selected: checked, kind: checked && x.kind === 'ignore' ? 'plan' : x.kind }
                                    : x
                                )
                              )
                            }}
                          />
                          <span>{item.info.frame === '__full__' ? '整图' : item.info.frame}</span>
                        </label>
                        <span className="absolute bottom-1.5 right-2 px-1.5 py-0.5 rounded bg-shade-strong/75 text-white text-[10px]">
                          {(item.info.size_mm[0] / 1000).toFixed(1)}×{(item.info.size_mm[1] / 1000).toFixed(1)}m
                        </span>
                      </div>
                      <div className="p-3 space-y-2 flex-1 flex flex-col justify-between">
                        <div>
                          <div className="text-xs font-semibold text-ink truncate" title={item.info.label}>
                            {item.info.label}
                          </div>
                          <div className="text-[10px] text-subtle-ink truncate mt-0.5">
                            {item.fileName} · 图元 {item.info.entities} · 文字 {item.info.texts}
                          </div>
                        </div>
                        <div className="flex items-center gap-1.5">
                          <select
                            value={item.kind}
                            onChange={(e) => {
                              const nk = e.target.value as FrameSelectionItem['kind']
                              setFrames((prev) =>
                                prev.map((x) =>
                                  x.key === item.key ? { ...x, kind: nk, selected: nk !== 'ignore' } : x
                                )
                              )
                            }}
                            className="flex-1 px-2 py-1 rounded-lg border border-line-strong text-[11px] bg-surface"
                          >
                            <option value="plan">楼层平面</option>
                            <option value="elevation">立面图（校准）</option>
                            <option value="section">剖面图（校准）</option>
                            <option value="ignore">忽略（废稿/详图）</option>
                          </select>
                          {item.kind === 'plan' && (
                            <select
                              value={String(item.level)}
                              onChange={(e) => {
                                const v = e.target.value
                                const lv: number | 'roof' = v === 'roof' ? 'roof' : Number(v)
                                setFrames((prev) => prev.map((x) => (x.key === item.key ? { ...x, level: lv } : x)))
                              }}
                              className="w-20 px-1.5 py-1 rounded-lg border border-brand-border bg-brand-soft text-[11px] text-brand-deep font-medium"
                            >
                              {[-2, -1, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map((n) => (
                                <option key={n} value={String(n)}>
                                  {n < 0 ? `B${-n}` : `${n}F`}
                                </option>
                              ))}
                              <option value="roof">屋顶层</option>
                            </select>
                          )}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              </section>
            )}
          </div>

          <footer className="h-13 shrink-0 px-5 bg-surface border-t border-line flex items-center justify-between text-xs">
            <div className="text-subtle-ink">
              {frames.length === 0
                ? '请先拖入或选择 DWG / DXF 图纸'
                : `已选 ${selectedPlans.length} 个楼层平面 + ${selectedElevs.length} 张立面/剖面校准图`}
            </div>
            <button
              type="button"
              disabled={selectedPlans.length === 0 || Boolean(busyText)}
              onClick={() => void goToStep2()}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-brand text-white font-medium hover:bg-brand-hover disabled:opacity-40 cursor-pointer"
            >
              <span>下一步：图层映射与悬停高亮</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </footer>
        </div>
      )}

      {/* ================================================================ STEP 2: 图层映射 + 悬停高亮 + 模板 */}
      {step === 2 && (
        <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
          <div className="flex-1 min-h-0 flex overflow-hidden">
            {/* 左侧画布：PNG 底图 + 60fps 单层红线悬停高亮 */}
            <div className="flex-1 min-w-0 flex flex-col bg-surface-hover relative overflow-hidden">
              <div className="h-10 shrink-0 px-3 bg-surface border-b border-line flex items-center justify-between gap-2 text-xs">
                <div className="flex items-center gap-2 min-w-0">
                  <span className="text-subtle-ink shrink-0">预览图幅</span>
                  <select
                    value={previewFrameKey ?? ''}
                    onChange={(e) => {
                      const hit = selectedPlans.find((p) => p.key === e.target.value)
                      if (hit) void loadLayerPreviewFor(hit)
                    }}
                    className="px-2 py-1 rounded-lg border border-line-strong bg-surface text-xs max-w-60 truncate"
                  >
                    {selectedPlans.map((p) => (
                      <option key={p.key} value={p.key}>
                        {p.level === 'roof' ? '屋顶' : `${p.level}F`} · {p.info.label}
                      </option>
                    ))}
                  </select>
                  {previewHighlightMeta && (
                    <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-rose-100 text-rose-700 font-medium text-[11px]">
                      <span className="w-2 h-2 rounded-full bg-rose-600 shrink-0" />
                      <span>
                        {previewHighlightMeta.isSampled ? '高亮（示意）' : '高亮'}：{previewHighlightMeta.layer}（
                        {previewHighlightMeta.isSampled
                          ? `${previewHighlightMeta.shown} / 共 ${previewHighlightMeta.total} 段`
                          : `${previewHighlightMeta.shown} 段`}
                        ）
                      </span>
                      {previewHighlightMeta.isSampled && !previewHighlightMeta.isFullLoaded && (
                        <button
                          type="button"
                          disabled={loadingFullLayer === previewHighlightMeta.layer}
                          onClick={() => void fetchFullLayerVectors(previewHighlightMeta.layer)}
                          className="px-1.5 py-0.5 rounded bg-rose-600 text-white text-[10px] hover:bg-rose-700 disabled:opacity-50 cursor-pointer"
                        >
                          {loadingFullLayer === previewHighlightMeta.layer ? '拉取中…' : '拉全量'}
                        </button>
                      )}
                      {pinnedLayer && (
                        <button
                          type="button"
                          onClick={() => setPinnedLayer(null)}
                          className="ml-0.5 underline cursor-pointer"
                        >
                          取消锁定
                        </button>
                      )}
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-3 shrink-0">
                  <label className="flex items-center gap-1.5 text-muted-ink">
                    <span>底图</span>
                    <input
                      type="range"
                      min={0.1}
                      max={1}
                      step={0.05}
                      value={previewOpacity}
                      onChange={(e) => setPreviewOpacity(Number(e.target.value))}
                      className="w-20"
                    />
                  </label>
                  <button
                    type="button"
                    onClick={fitPreviewView}
                    title="适配全图"
                    className="p-1.5 rounded-lg hover:bg-surface-hover text-muted-ink cursor-pointer"
                  >
                    <Maximize className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              <div className="flex-1 min-h-0 relative">
                {layerPreview ? (
                  <svg
                    ref={previewSvgRef}
                    className="w-full h-full cursor-grab active:cursor-grabbing"
                    viewBox={`${previewView.x} ${previewView.y} ${previewView.w} ${previewView.h}`}
                    preserveAspectRatio="xMidYMid meet"
                    onWheel={(e) => {
                      e.preventDefault()
                      const factor = e.deltaY > 0 ? 1.15 : 0.87
                      const rect = previewSvgRef.current?.getBoundingClientRect()
                      if (!rect) return
                      const rx = (e.clientX - rect.left) / rect.width
                      const ry = (e.clientY - rect.top) / rect.height
                      setPreviewView((v) => {
                        const nw = v.w * factor
                        const nh = v.h * factor
                        return {
                          x: v.x + (v.w - nw) * rx,
                          y: v.y + (v.h - nh) * ry,
                          w: nw,
                          h: nh
                        }
                      })
                    }}
                    onPointerDown={(e) => {
                      if (e.button !== 0) return
                      previewDragRef.current = {
                        sx: e.clientX,
                        sy: e.clientY,
                        vx: previewView.x,
                        vy: previewView.y
                      }
                    }}
                    onPointerMove={(e) => {
                      if (!previewDragRef.current || !previewSvgRef.current) return
                      const rect = previewSvgRef.current.getBoundingClientRect()
                      const scale = Math.max(previewView.w / rect.width, previewView.h / rect.height)
                      const dx = (e.clientX - previewDragRef.current.sx) * scale
                      const dy = (e.clientY - previewDragRef.current.sy) * scale
                      setPreviewView((v) => ({
                        ...v,
                        x: previewDragRef.current!.vx - dx,
                        y: previewDragRef.current!.vy - dy
                      }))
                    }}
                    onPointerUp={() => {
                      previewDragRef.current = null
                    }}
                    onPointerLeave={() => {
                      previewDragRef.current = null
                    }}
                  >
                    <rect
                      x={layerPreview.extent[0]}
                      y={-layerPreview.extent[3]}
                      width={layerPreview.extent[2] - layerPreview.extent[0]}
                      height={layerPreview.extent[3] - layerPreview.extent[1]}
                      fill="#ffffff"
                    />
                    {previewBackdrop && (
                      <image
                        href={previewBackdrop}
                        x={layerPreview.extent[0]}
                        y={-layerPreview.extent[3]}
                        width={layerPreview.extent[2] - layerPreview.extent[0]}
                        height={layerPreview.extent[3] - layerPreview.extent[1]}
                        preserveAspectRatio="none"
                        opacity={previewOpacity}
                      />
                    )}
                    {previewHighlightPath && (
                      <g style={{ pointerEvents: 'none' }}>
                        <path
                          d={previewHighlightPath}
                          fill="none"
                          stroke="rgba(239,68,68,0.28)"
                          strokeWidth={Math.max(previewView.w / 200, 120)}
                          strokeLinecap="round"
                        />
                        <path
                          d={previewHighlightPath}
                          fill="none"
                          stroke="#ef4444"
                          strokeWidth={Math.max(previewView.w / 480, 45)}
                          strokeLinecap="round"
                        />
                      </g>
                    )}
                  </svg>
                ) : (
                  <div className="w-full h-full flex items-center justify-center text-xs text-subtle-ink">
                    正在准备图层底图…
                  </div>
                )}
              </div>
            </div>

            {/* 右侧：图层模板 + 悬停图层映射清单 */}
            <aside className="w-[360px] shrink-0 bg-surface border-l border-line flex flex-col overflow-hidden">
              <div className="p-3.5 border-b border-line space-y-2.5 bg-surface-muted/70">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-secondary-ink flex items-center gap-1.5">
                    <Layers className="w-3.5 h-3.5 text-brand" />
                    设计院图层映射模板
                  </span>
                </div>
                <div className="flex flex-wrap gap-1.5 max-h-24 overflow-y-auto">
                  {templates.map((tpl) => (
                    <div
                      key={tpl.id}
                      className="inline-flex items-center rounded-lg border border-line bg-surface overflow-hidden text-[11px]"
                    >
                      <button
                        type="button"
                        onClick={() => applyTemplateToRoles(tpl)}
                        title={tpl.description || tpl.name}
                        className="px-2 py-1 hover:bg-brand-soft hover:text-brand cursor-pointer"
                      >
                        {tpl.name}
                      </button>
                      {!tpl.builtin && (
                        <button
                          type="button"
                          onClick={() => void handleDeleteTemplate(tpl.id)}
                          title="删除模板"
                          className="px-1.5 py-1 text-subtle-ink hover:text-rose-600 hover:bg-rose-50 border-l border-line cursor-pointer"
                        >
                          ×
                        </button>
                      )}
                    </div>
                  ))}
                </div>
                <div className="flex items-center gap-1.5">
                  <input
                    value={newTplName}
                    onChange={(e) => setNewTplName(e.target.value)}
                    placeholder="将当前图层映射保存为模板（如 XX设计院）"
                    className="flex-1 min-w-0 px-2.5 py-1.5 rounded-lg border border-line-strong bg-surface text-[11px]"
                  />
                  <button
                    type="button"
                    disabled={!newTplName.trim()}
                    onClick={() => {
                      const n = newTplName.trim()
                      if (!n) return
                      void handleSaveTemplate(n, layerRoles).then(() => setNewTplName(''))
                    }}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-shade-strong text-white text-[11px] disabled:opacity-40 cursor-pointer shrink-0"
                  >
                    <BookmarkPlus className="w-3 h-3" />
                    <span>保存</span>
                  </button>
                </div>
              </div>

              <div className="px-3.5 py-2 border-b border-line text-[11px] text-subtle-ink flex items-center justify-between">
                <span>划过即时高亮；点击锁定并自动拉取全量线段</span>
                <span>共 {layerPreview?.layers.length ?? 0} 层</span>
              </div>

              <div className="flex-1 min-h-0 overflow-y-auto p-2.5 space-y-1">
                {(layerPreview?.layers ?? []).map((layer) => {
                  const hasVec = layer.vectorCount > 0
                  const totalVec = layer.totalVectors ?? layer.vectorCount
                  const isSampled = totalVec > layer.vectorCount && !fullLayerVectors[layer.name]
                  const isHi = activePreviewHighlightLayer === layer.name
                  const role = layerRoles[layer.name] ?? ''
                  return (
                    <div
                      key={layer.name}
                      onMouseEnter={() => hasVec && setHoveredLayer(layer.name)}
                      onMouseLeave={() => setHoveredLayer((cur) => (cur === layer.name ? null : cur))}
                      className={clsx(
                        'flex items-center gap-2 px-2 py-1.5 rounded-lg transition-colors',
                        isHi ? 'bg-rose-50 ring-1 ring-rose-300' : 'hover:bg-surface-hover'
                      )}
                    >
                      <button
                        type="button"
                        onClick={() => {
                          if (!hasVec) return
                          const nextPin = pinnedLayer === layer.name ? null : layer.name
                          setPinnedLayer(nextPin)
                          if (nextPin && isSampled) void fetchFullLayerVectors(nextPin)
                        }}
                        className={clsx(
                          'flex-1 min-w-0 text-left truncate text-xs cursor-pointer',
                          isHi ? 'text-rose-700 font-semibold' : 'text-secondary-ink'
                        )}
                        title={
                          isSampled
                            ? `${layer.name}（预览示意 ${layer.vectorCount}/${totalVec} 段，点击锁定并拉全量）`
                            : `${layer.name}（${layer.count} 个图元）`
                        }
                      >
                        {pinnedLayer === layer.name ? '● ' : ''}
                        {layer.name}
                      </button>
                      {isSampled && (
                        <span className="px-1 py-0.5 rounded bg-amber-100 text-amber-800 text-[9px] shrink-0">示意</span>
                      )}
                      <span className="text-[11px] text-subtle-ink w-10 text-right shrink-0">{layer.count}</span>
                      <select
                        value={role}
                        onChange={(e) => setLayerRoles((prev) => ({ ...prev, [layer.name]: e.target.value }))}
                        className={clsx(
                          'w-28 px-1.5 py-1 rounded-md border text-[11px]',
                          role ? 'border-brand-border bg-brand-soft text-brand-deep font-medium' : 'border-line text-subtle-ink'
                        )}
                      >
                        {LAYER_ROLES.map((r) => (
                          <option key={r.value} value={r.value}>
                            {r.label}
                          </option>
                        ))}
                      </select>
                    </div>
                  )
                })}
              </div>

              {/* 提取默认参数 */}
              <div className="p-3 border-t border-line bg-surface-muted/70 grid grid-cols-2 gap-2 text-xs">
                <label className="space-y-1">
                  <span className="text-[11px] text-subtle-ink">默认层高 (mm)</span>
                  <input
                    type="number"
                    value={defaultHeight}
                    onChange={(e) => setDefaultHeight(Number(e.target.value) || 2800)}
                    className="w-full px-2 py-1 rounded-lg border border-line-strong bg-surface text-xs"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-[11px] text-subtle-ink">建筑类型</span>
                  <select
                    value={buildingType}
                    onChange={(e) => setBuildingType(e.target.value)}
                    className="w-full px-2 py-1 rounded-lg border border-line-strong bg-surface text-xs"
                  >
                    {BUILDING_TYPES.map((bt) => (
                      <option key={bt.value} value={bt.value}>
                        {bt.label}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
            </aside>
          </div>

          <footer className="h-13 shrink-0 px-5 bg-surface border-t border-line flex items-center justify-between text-xs">
            <button
              type="button"
              onClick={() => setStep(1)}
              className="px-3.5 py-1.5 rounded-lg border border-line text-secondary-ink hover:bg-surface-hover cursor-pointer"
            >
              ← 返回选图幅
            </button>
            <button
              type="button"
              disabled={Boolean(busyText)}
              onClick={() => void runBuildAndDiagnose()}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-brand text-white font-medium hover:bg-brand-hover disabled:opacity-40 cursor-pointer"
            >
              <Sparkles className="w-3.5 h-3.5" />
              <span>提取全部楼层并执行平立剖校准 →</span>
            </button>
          </footer>
        </div>
      )}

      {/* ================================================================ STEP 3: 平立剖联动校准 + 2D 多层叠图 */}
      {step === 3 && report && buildResult && (
        <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
          <div className="flex-1 min-h-0 flex overflow-hidden">
            {/* 左侧：上 2D 多层半透明叠图 + 下层高与对齐偏移表 */}
            <div className="flex-1 min-w-0 flex flex-col overflow-hidden">
              {/* 2D 多层半透明叠图区 */}
              <div className="flex-1 min-h-[260px] flex flex-col bg-surface-hover border-b border-line overflow-hidden">
                <div className="h-10 shrink-0 px-4 bg-surface border-b border-line flex items-center justify-between gap-2 text-xs">
                  <div className="flex items-center gap-2">
                    <Building2 className="w-3.5 h-3.5 text-brand" />
                    <span className="font-semibold text-secondary-ink">2D 多层半透明叠图检查（一眼查轴网错位）</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="inline-flex items-center gap-1 text-[11px] text-brand">
                      <span className="w-2.5 h-0.5 inline-block" style={{ backgroundColor: OVERLAY_BASE_COLOR }} /> 基准层
                    </span>
                    <select
                      value={overlayBaseLevel ?? ''}
                      onChange={(e) => setOverlayBaseLevel(Number(e.target.value))}
                      className="px-2 py-0.5 rounded border border-brand-border bg-brand-soft text-[11px]"
                    >
                      {report.floors.map((fl) => (
                        <option key={fl.level} value={fl.level}>
                          {fl.name} ({fl.level}F)
                        </option>
                      ))}
                    </select>
                    <span className="inline-flex items-center gap-1 text-[11px] text-orange-700 ml-1">
                      <span className="w-2.5 h-0.5 bg-orange-500 inline-block" /> 叠加对比层
                    </span>
                    <select
                      value={overlayCmpLevel ?? ''}
                      onChange={(e) => setOverlayCmpLevel(e.target.value === '' ? null : Number(e.target.value))}
                      className="px-2 py-0.5 rounded border border-orange-300 bg-orange-50 text-[11px]"
                    >
                      <option value="">不叠加</option>
                      {report.floors.map((fl) => (
                        <option key={fl.level} value={fl.level}>
                          {fl.name} ({fl.level}F)
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
                <div className="flex-1 min-h-0 p-3 flex items-center justify-center">
                  {overlaySvgData ? (
                    <svg className="w-full h-full bg-surface rounded-xl border border-line" viewBox={overlaySvgData.viewBox} preserveAspectRatio="xMidYMid meet">
                      <path
                        d={overlaySvgData.basePath}
                        fill="none"
                        stroke={OVERLAY_BASE_COLOR}
                        strokeWidth={overlaySvgData.strokeW}
                        strokeLinecap="round"
                      />
                      {overlaySvgData.cmpPath && (
                        <path
                          d={overlaySvgData.cmpPath}
                          fill="none"
                          stroke={OVERLAY_CMP_COLOR}
                          strokeWidth={overlaySvgData.strokeW * 1.05}
                          strokeOpacity={0.72}
                          strokeDasharray={`${overlaySvgData.strokeW * 4} ${overlaySvgData.strokeW * 2.5}`}
                          strokeLinecap="round"
                        />
                      )}
                    </svg>
                  ) : (
                    <div className="text-xs text-subtle-ink">暂无墙体数据</div>
                  )}
                </div>
              </div>

              {/* 楼层层高链 + 对齐偏移微调表 */}
              <div className="h-[260px] shrink-0 overflow-y-auto bg-surface p-4 space-y-3">
                <div className="flex items-center justify-between flex-wrap gap-2">
                  <div className="text-xs font-semibold text-secondary-ink flex items-center gap-1.5">
                    <SlidersHorizontal className="w-3.5 h-3.5 text-brand" />
                    <span>各层标高链与对齐偏移微调</span>
                  </div>
                  <div className="flex items-center gap-3 text-[11px]">
                    <label className="flex items-center gap-1.5">
                      <span className="text-subtle-ink">屋面女儿墙 (mm)</span>
                      <input
                        value={draftParapet}
                        onChange={(e) => setDraftParapet(e.target.value)}
                        placeholder="自动"
                        className="w-20 px-2 py-0.5 rounded border border-line-strong text-right"
                      />
                    </label>
                    <label className="flex items-center gap-1.5">
                      <span className="text-subtle-ink">室外地坪标高 (mm)</span>
                      <input
                        value={draftGroundElev}
                        onChange={(e) => setDraftGroundElev(e.target.value)}
                        placeholder="无/0"
                        className="w-20 px-2 py-0.5 rounded border border-line-strong text-right"
                      />
                    </label>
                  </div>
                </div>

                <table className="w-full text-xs border-collapse">
                  <thead>
                    <tr className="border-b border-line text-[11px] text-subtle-ink text-left">
                      <th className="py-1.5 pr-2">楼层</th>
                      <th className="py-1.5 pr-2">楼面标高</th>
                      <th className="py-1.5 pr-2">本层层高 (mm)</th>
                      <th className="py-1.5 pr-2">对齐微调 ΔX / ΔY (mm)</th>
                      <th className="py-1.5 pr-2">构件统计</th>
                      <th className="py-1.5">状态</th>
                    </tr>
                  </thead>
                  <tbody>
                    {report.floors.map((fl) => {
                      const lk = String(fl.level)
                      const off = draftOffsets[lk] ?? ['0', '0']
                      return (
                        <tr key={fl.level} className="border-b border-line">
                          <td className="py-2 pr-2 font-medium text-ink">
                            {fl.name} <span className="text-[10px] text-subtle-ink">({fl.level}F)</span>
                          </td>
                          <td className="py-2 pr-2 font-mono text-muted-ink">{(fl.elevation / 1000).toFixed(3)} m</td>
                          <td className="py-2 pr-2">
                            <input
                              type="number"
                              value={draftHeights[lk] ?? String(fl.height)}
                              onChange={(e) => setDraftHeights((p) => ({ ...p, [lk]: e.target.value }))}
                              className="w-24 px-2 py-0.5 rounded border border-line-strong text-right"
                            />
                          </td>
                          <td className="py-2 pr-2">
                            <div className="flex items-center gap-1">
                              <input
                                type="number"
                                value={off[0]}
                                onChange={(e) => setDraftOffsets((p) => ({ ...p, [lk]: [e.target.value, off[1]] }))}
                                className="w-16 px-1.5 py-0.5 rounded border border-line-strong text-right"
                                title="向右平移毫米"
                              />
                              <input
                                type="number"
                                value={off[1]}
                                onChange={(e) => setDraftOffsets((p) => ({ ...p, [lk]: [off[0], e.target.value] }))}
                                className="w-16 px-1.5 py-0.5 rounded border border-line-strong text-right"
                                title="向上平移毫米"
                              />
                            </div>
                          </td>
                          <td className="py-2 pr-2 text-muted-ink">
                            墙 {fl.wall_count} · 洞 {fl.opening_count} · 房 {fl.room_count}
                            {fl.has_site && <span className="ml-1.5 px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700 text-[10px]">含室外场地</span>}
                          </td>
                          <td className="py-2">
                            {fl.low_conf_rooms > 0 || fl.warnings_count > 0 ? (
                              <span className="text-amber-700 text-[11px]">
                                待核 {fl.low_conf_rooms + fl.warnings_count} 项
                              </span>
                            ) : (
                              <span className="text-emerald-700 text-[11px]">正常</span>
                            )}
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            </div>

            {/* 右侧：平立剖冲突与差异报告 + 一键裁决 */}
            <aside className="w-[390px] shrink-0 bg-surface border-l border-line flex flex-col overflow-hidden">
              <div className="p-3.5 border-b border-line bg-surface-muted/70 flex items-center justify-between">
                <div>
                  <div className="text-xs font-semibold text-ink">平立剖体检与冲突裁决</div>
                  <div className="text-[11px] text-subtle-ink mt-0.5">
                    共 {report.conflicts.length} 条记录 · 外立面腰线 {report.facade.cornice_count} 道
                  </div>
                </div>
                <button
                  type="button"
                  disabled={Boolean(busyText)}
                  onClick={() => void handleApplyDecisions(false)}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-line-strong bg-surface text-[11px] hover:bg-surface-hover cursor-pointer"
                >
                  <RefreshCw className="w-3 h-3" />
                  <span>刷新应用</span>
                </button>
              </div>
              <div className="flex-1 min-h-0 overflow-y-auto p-3 space-y-2.5">
                {(report.warnings ?? []).length > 0 && (
                  <div className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-[11px] text-rose-800 space-y-1">
                    {(report.warnings ?? []).map((w, i) => (
                      <div key={i}>{w}</div>
                    ))}
                  </div>
                )}
                {report.conflicts.length === 0 && (
                  <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-xs text-emerald-800">
                    未发现平立剖冲突或异常标高，各层对齐与尺寸链完整，可直接进入第 4 步精修确认！
                  </div>
                )}
                {report.conflicts.map((c) => {
                  const chosen = conflictChoices[c.id] ?? (c.current_choice === 'plan' ? 'plan' : 'elev')
                  const canDecide = c.category === 'window_sill' || c.category === 'parapet'
                  return (
                    <div
                      key={c.id}
                      className={clsx(
                        'rounded-xl border p-3 space-y-2 text-xs',
                        c.severity === 'warn' ? 'border-amber-200 bg-amber-50/40' : 'border-line bg-surface'
                      )}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="font-semibold text-ink leading-snug">{c.title}</div>
                        <span
                          className={clsx(
                            'px-1.5 py-0.5 rounded text-[10px] shrink-0 font-medium',
                            c.severity === 'warn' ? 'bg-amber-100 text-amber-800' : 'bg-brand-soft text-brand'
                          )}
                        >
                          {c.severity === 'warn' ? '需确认' : '已校准'}
                        </span>
                      </div>
                      <div className="text-[11px] text-muted-ink leading-relaxed">{c.detail}</div>
                      {(c.plan_value || c.elev_value) && (
                        <div className="flex items-center gap-2 text-[11px] text-subtle-ink">
                          {c.plan_value && <span>平面：{c.plan_value}</span>}
                          {c.elev_value && <span>立面：{c.elev_value}</span>}
                        </div>
                      )}
                      {canDecide && (
                        <div className="flex items-center gap-1.5 pt-1">
                          <button
                            type="button"
                            onClick={() => setConflictChoices((p) => ({ ...p, [c.id]: 'plan' }))}
                            className={clsx(
                              'flex-1 py-1 rounded-lg border text-[11px] cursor-pointer',
                              chosen === 'plan'
                                ? 'border-brand bg-brand-soft text-brand-deep font-semibold'
                                : 'border-line text-muted-ink hover:bg-surface-hover'
                            )}
                          >
                            采纳平面值
                          </button>
                          <button
                            type="button"
                            onClick={() => setConflictChoices((p) => ({ ...p, [c.id]: 'elev' }))}
                            className={clsx(
                              'flex-1 py-1 rounded-lg border text-[11px] cursor-pointer',
                              chosen === 'elev'
                                ? 'border-brand bg-brand-soft text-brand-deep font-semibold'
                                : 'border-line text-muted-ink hover:bg-surface-hover'
                            )}
                          >
                            采纳立面实测
                          </button>
                        </div>
                      )}
                      {c.level != null && !canDecide && (
                        <button
                          type="button"
                          onClick={() => {
                            setActiveReviewLevel(c.level!)
                            setStep(4)
                          }}
                          className="text-[11px] text-brand hover:underline cursor-pointer"
                        >
                          去第 4 步定位精修该层 →
                        </button>
                      )}
                    </div>
                  )
                })}
              </div>
            </aside>
          </div>

          <footer className="h-13 shrink-0 px-5 bg-surface border-t border-line flex items-center justify-between text-xs">
            <button
              type="button"
              onClick={() => setStep(2)}
              className="px-3.5 py-1.5 rounded-lg border border-line text-secondary-ink hover:bg-surface-hover cursor-pointer"
            >
              ← 返回图层映射
            </button>
            <button
              type="button"
              disabled={Boolean(busyText)}
              onClick={() => void handleApplyDecisions(true)}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-brand text-white font-medium hover:bg-brand-hover disabled:opacity-40 cursor-pointer"
            >
              <Check className="w-3.5 h-3.5" />
              <span>保存平立剖校准，进入第 4 步异常精修 →</span>
            </button>
          </footer>
        </div>
      )}

      {/* ================================================================ STEP 4: 异常导航与精细构件补全 */}
      {step === 4 && buildResult && activeReviewFloor && (
        <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
          {/* 楼层切换与相邻层叠看条 */}
          <div className="h-10 shrink-0 px-4 bg-surface-muted border-b border-line flex items-center justify-between gap-3 text-xs">
            <div className="flex items-center gap-1.5 overflow-x-auto">
              <span className="text-subtle-ink mr-1 shrink-0">精修楼层：</span>
              {buildResult.floorPlans.map((fp) => {
                const flMeta = report?.floors.find((f) => f.level === fp.level)
                const warnCnt = (flMeta?.low_conf_rooms ?? 0) + (flMeta?.warnings_count ?? 0)
                const active = fp.level === activeReviewFloor.level
                return (
                  <button
                    key={fp.level}
                    type="button"
                    onClick={() => setActiveReviewLevel(fp.level)}
                    className={clsx(
                      'px-2.5 py-1 rounded-lg text-xs flex items-center gap-1.5 cursor-pointer shrink-0 transition-colors',
                      active
                        ? 'bg-shade-strong text-white font-medium'
                        : 'bg-surface border border-line text-secondary-ink hover:bg-surface-hover'
                    )}
                  >
                    <span>{fp.name}</span>
                    {warnCnt > 0 && (
                      <span className={clsx('px-1.5 rounded-full text-[10px]', active ? 'bg-amber-400 text-ink' : 'bg-amber-100 text-amber-800')}>
                        {warnCnt}
                      </span>
                    )}
                  </button>
                )
              })}
            </div>
            {report && report.floors.length > 1 && (
              <label className="flex items-center gap-1.5 shrink-0 text-[11px] text-muted-ink">
                <span>半透明叠看参考层</span>
                <select
                  value={String(reviewOverlayLevel)}
                  onChange={(e) => setReviewOverlayLevel(e.target.value === 'none' ? 'none' : Number(e.target.value))}
                  className="px-2 py-0.5 rounded border border-line-strong bg-surface text-[11px]"
                >
                  <option value="none">关闭</option>
                  {report.floors
                    .filter((f) => f.level !== activeReviewFloor.level)
                    .map((f) => (
                      <option key={f.level} value={String(f.level)}>
                        {f.name} ({f.level}F)
                      </option>
                    ))}
                </select>
              </label>
            )}
          </div>

          <div className="flex-1 min-h-0 overflow-hidden">
            <PlanReviewModal
              key={`${activeReviewFloor.planPath}-${reviewReloadKey}`}
              embedded
              initialTab="issues"
              hint={`${activeReviewFloor.name} 精细校准（可修改墙/门窗样式/挑空/坡屋顶/室外台阶坡道）`}
              planPath={activeReviewFloor.planPath}
              prepPath={activeReviewFloor.prepPath}
              overlayWallSegments={reviewOverlaySegments}
              overlayLabel={reviewOverlayLabel}
              layerTemplates={templates}
              onSaveLayerTemplate={handleSaveTemplate}
              confirmLabel="保存本层精修并同步标准包"
              onConfirm={async (editedPlan) => {
                setBusyText(`正在合入「${activeReviewFloor.name}」精修并重算关联构件…`)
                try {
                  const res = await window.designAgent.calibration.reviseFloor({
                    planPath: activeReviewFloor.planPath,
                    buildingPath: buildResult.isBuilding ? buildResult.outputPath : undefined,
                    level: activeReviewFloor.level,
                    editedPlan
                  })
                  if (res.report) setReport(res.report)
                  if (res.warnings?.length) setError(res.warnings.join('；'))
                  setBuildResult((prev) =>
                    prev
                      ? {
                          ...prev,
                          floorPlans: prev.floorPlans.map((fp) =>
                            fp.level === activeReviewFloor.level ? { ...fp, prepPath: res.prepPath } : fp
                          )
                        }
                      : prev
                  )
                  setReviewReloadKey((k) => k + 1)
                  flashToast(`已保存「${activeReviewFloor.name}」精修结果，可点击右上角「发送到 AI 建模」`)
                } finally {
                  setBusyText(null)
                }
              }}
              onReextract={async (layers) => {
                setBusyText(`正在按新图层重新识别「${activeReviewFloor.name}」…`)
                try {
                  const res = await window.designAgent.calibration.reextractFloor({
                    planPath: activeReviewFloor.planPath,
                    buildingPath: buildResult.isBuilding ? buildResult.outputPath : undefined,
                    level: activeReviewFloor.level,
                    layers
                  })
                  if (res.report) setReport(res.report)
                  if (res.warnings?.length) setError(res.warnings.join('；'))
                  setBuildResult((prev) =>
                    prev
                      ? {
                          ...prev,
                          floorPlans: prev.floorPlans.map((fp) =>
                            fp.level === activeReviewFloor.level ? { ...fp, prepPath: res.prepPath } : fp
                          )
                        }
                      : prev
                  )
                  setReviewReloadKey((k) => k + 1)
                  flashToast(`已重新识别「${activeReviewFloor.name}」`)
                } finally {
                  setBusyText(null)
                }
              }}
              onCancel={async () => setStep(3)}
            />
          </div>
        </div>
      )}

      {/* 内置 3D 白模预览弹窗（复用 ModelViewerPanel：旋转/剖切/线框/测距/目录树） */}
      {glbPreview && (
        <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-[1px] flex items-center justify-center p-6">
          <div className="w-full h-full max-w-[1280px] max-h-[860px] bg-surface rounded-modal shadow-modal border border-line flex flex-col overflow-hidden">
            <div className="h-12 shrink-0 px-4 border-b border-line flex items-center justify-between gap-3 bg-surface">
              <div className="flex items-center gap-2 min-w-0">
                <Building2 className="w-4 h-4 text-brand shrink-0" />
                <span className="text-sm font-semibold text-ink truncate">{glbPreview.name}</span>
                <span className="text-xs text-subtle-ink shrink-0">
                  {glbPreview.triangles.toLocaleString()} 三角面 · {(glbPreview.bytes / 1024).toFixed(0)} KB
                </span>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => void window.designAgent.shell.showItemInFolder(glbPreview.path)}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-line bg-surface text-xs text-secondary-ink hover:bg-surface-hover cursor-pointer"
                >
                  <FolderOpen className="w-3.5 h-3.5" />
                  <span>在文件夹中定位</span>
                </button>
                <button
                  type="button"
                  onClick={() => setGlbPreview(null)}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-surface-hover text-xs text-secondary-ink hover:bg-line cursor-pointer"
                >
                  <XCircle className="w-3.5 h-3.5" />
                  <span>关闭</span>
                </button>
              </div>
            </div>
            <div className="flex-1 min-h-0 relative">
              <ModelViewerPanel
                filePath={glbPreview.path}
                title={glbPreview.name}
                onAttachAnnotations={() => {
                  flashToast('已保存标注，如需继续精修请点击右上角「发送到 AI 建模」')
                }}
              />
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
