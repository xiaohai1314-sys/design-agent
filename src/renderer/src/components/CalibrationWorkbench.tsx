import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type {
  CalibrationBuildResult,
  CalibrationBuildingReport,
  CalibrationDecisionPayload,
  CalibrationInspectResult,
  CalibrationLayerPreviewResult,
  CalibrationLayerTemplate
} from '@shared/ipc'
import {
  CalibrationGlbPreviewModal,
  CalibrationStep4
} from './calibration/CalibrationStep4'
import { CalibrationHeader, CalibrationStep1 } from './calibration/CalibrationSteps'
import { CalibrationStep2 } from './calibration/CalibrationStep2'
import { CalibrationStep3 } from './calibration/CalibrationStep3'
import { applyConflictDecisions } from './calibration/conflictDecisions'
import {
  collectHeightDecisions,
  createCalibrationSendActions,
  type CalibrationStepProps,
  type FrameSelectionItem,
  type GlbPreviewState,
  type PreviewViewState,
  type WizardStep
} from './calibration/calibrationShared'

export interface CalibrationWorkbenchProps {
  rootDir?: string
  onBackToChat: () => void
  onSendToModeling: (payload: { outputPath: string; isBuilding: boolean; summary: string }) => void
  /** 把校准后的白模线稿送入 AI 画布 */
  onSendToCanvas?: (payload: { path: string; name: string }) => void
  /** 以校准后的白模线稿做结构锁定出图 */
  onSendToStructureRender?: (payload: { imagePath: string; name: string; summary: string }) => void
}

/**
 * 图纸校准台四步向导：状态机与数据流在此，四步的 JSX 渲染拆在
 * calibration/ 下（CalibrationSteps / CalibrationStep2 / CalibrationStep3 / CalibrationStep4）。
 * 拆分只搬家不改行为（见 ADR #13 拆分纪律）。
 */
export const CalibrationWorkbench: React.FC<CalibrationWorkbenchProps> = ({
  rootDir,
  onBackToChat,
  onSendToModeling,
  onSendToCanvas,
  onSendToStructureRender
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
  const [previewView, setPreviewView] = useState<PreviewViewState>({ x: 0, y: -10000, w: 10000, h: 10000 })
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
  const [glbPreview, setGlbPreview] = useState<GlbPreviewState | null>(null)

  const flashToast = useCallback((msg: string) => {
    setToast(msg)
    window.setTimeout(() => setToast((cur) => (cur === msg ? null : cur)), 2800)
  }, [])

  // 初始载入图层模板
  useEffect(() => {
    void window.designAgent.calibration.listTemplates().then(setTemplates).catch(() => {})
  }, [])
  // 异步载入图幅缩略图：thumbs 用 ref 读取，放进依赖会 cancel 其余并行请求
  const thumbsRef = useRef(thumbs)
  thumbsRef.current = thumbs
  useEffect(() => {
    let cancelled = false
    const missing = frames.filter((f) => f.info.thumb && !thumbsRef.current[f.key])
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
  }, [frames])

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

  const updateFrame = (key: string, patch: Partial<FrameSelectionItem>): void => {
    setFrames((prev) => prev.map((x) => (x.key === key ? { ...x, ...patch } : x)))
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

  // 预览请求序号：快速切换图幅时，旧请求返回后不能覆盖新图幅的预览
  const previewReqRef = useRef(0)
  const loadLayerPreviewFor = useCallback(
    async (item: FrameSelectionItem) => {
      const seq = ++previewReqRef.current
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
        if (seq !== previewReqRef.current) return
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
        if (seq !== previewReqRef.current) return
        if (imgRes.kind === 'image' && imgRes.content && imgRes.mime) {
          // readPreview 返回的 content 已经是完整 data URL，这里不能再包一层
          setPreviewBackdrop(imgRes.content)
        } else {
          setPreviewBackdrop(null)
        }
      } catch (err) {
        if (seq !== previewReqRef.current) return
        setError(err instanceof Error ? err.message : String(err))
      } finally {
        if (seq === previewReqRef.current) setBusyText(null)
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
      const ignoredHeights = collectHeightDecisions(report, draftHeights, decisions)
      for (const fl of report.floors) {
        const lk = String(fl.level)
        const [dxS, dyS] = draftOffsets[lk] ?? ['0', '0']
        const dx = Number(dxS) || 0
        const dy = Number(dyS) || 0
        if (Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5) {
          decisions.floor_offsets![lk] = [dx, dy]
        }
      }
      // 先跑冲突裁决，再以用户显式修改过的手动女儿墙高覆写（否则冲突裁决会吃掉手填值）
      applyConflictDecisions(report, conflictChoices, decisions)
      const initialParapetStr =
        report.facade.parapet_height != null ? String(Math.round(report.facade.parapet_height)) : ''
      if (
        draftParapet.trim() !== '' &&
        Number.isFinite(Number(draftParapet)) &&
        (draftParapet.trim() !== initialParapetStr || decisions.parapet_height === undefined)
      ) {
        decisions.parapet_height = Number(draftParapet)
      }
      if (draftGroundElev.trim() !== '' && Number.isFinite(Number(draftGroundElev))) {
        decisions.ground_elevation = Number(draftGroundElev)
      }
      const nextReport = await window.designAgent.calibration.applyDecisions({
        outputPath: buildResult.outputPath,
        decisions
      })
      setReport(nextReport)
      syncDraftsFromReport(nextReport)
      setReviewReloadKey((k) => k + 1)
      flashToast(
        ignoredHeights.length > 0
          ? `已写回文件（以下层高 <1000mm 已忽略：${ignoredHeights.join('、')}）`
          : '平立剖校准已写回文件'
      )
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

  const sendActions = createCalibrationSendActions({
    report, buildResult, activeReviewFloor,
    onSendToModeling, onSendToCanvas, onSendToStructureRender
  })
  const cancelCalibration = (): void => {
    void window.designAgent.calibration.cancel()
    flashToast('已请求取消当前校准任务')
  }
  const stepCommon: CalibrationStepProps = { rootDir, busyText, error, setError, flashToast, templates }
  return (
    <div className="relative flex-1 min-w-0 h-full flex flex-col bg-canvas text-ink overflow-hidden select-none">
      {/* flashToast 的提示此前从未渲染（7 处调用全部隐身），这里统一挂全局 toast */}
      {toast && (
        <div className="absolute left-1/2 top-14 -translate-x-1/2 z-50 px-4 py-2 rounded-lg bg-zinc-900/95 text-white text-xs shadow-lg pointer-events-none">
          {toast}
        </div>
      )}
      <CalibrationHeader
        {...stepCommon}
        step={step}
        selectedPlansCount={selectedPlans.length}
        hasBuildResult={Boolean(buildResult)}
        goToStep2={() => void goToStep2()}
        setStep={setStep}
        onBackToChat={onBackToChat}
        buildResultOutputPath={buildResult?.outputPath ?? null}
        onExportDxf={() => void handleExportDxf()}
        onExportGlb={() => void handleExportGlb()}
        onSendToAI={sendActions.toModeling}
        onSendToCanvas={sendActions.toCanvas}
        onSendToStructureRender={sendActions.toStructureRender}
        onCancel={cancelCalibration}
      />

      {step === 1 && (
        <CalibrationStep1
          {...stepCommon}
          inspectedFiles={inspectedFiles}
          frames={frames}
          thumbs={thumbs}
          dragOver={dragOver}
          setDragOver={setDragOver}
          selectedPlansCount={selectedPlans.length}
          selectedElevsCount={selectedElevs.length}
          onPickFiles={() => void handlePickFiles()}
          onDrop={(e) => void handleDrop(e)}
          onRemoveFile={removeFile}
          onUpdateFrame={updateFrame}
          goToStep2={() => void goToStep2()}
        />
      )}

      {step === 2 && (
        <CalibrationStep2
          {...stepCommon}
          selectedPlans={selectedPlans}
          previewFrameKey={previewFrameKey}
          layerPreview={layerPreview}
          previewBackdrop={previewBackdrop}
          previewOpacity={previewOpacity}
          setPreviewOpacity={setPreviewOpacity}
          previewView={previewView}
          setPreviewView={setPreviewView}
          previewSvgRef={previewSvgRef}
          previewDragRef={previewDragRef}
          layerRoles={layerRoles}
          setLayerRoles={setLayerRoles}
          hoveredLayer={hoveredLayer}
          setHoveredLayer={setHoveredLayer}
          pinnedLayer={pinnedLayer}
          setPinnedLayer={setPinnedLayer}
          fullLayerVectors={fullLayerVectors}
          loadingFullLayer={loadingFullLayer}
          previewHighlightMeta={previewHighlightMeta}
          newTplName={newTplName}
          setNewTplName={setNewTplName}
          defaultHeight={defaultHeight}
          setDefaultHeight={setDefaultHeight}
          buildingType={buildingType}
          setBuildingType={setBuildingType}
          onLoadLayerPreviewFor={(item) => void loadLayerPreviewFor(item)}
          fetchFullLayerVectors={(name) => void fetchFullLayerVectors(name)}
          fitPreviewView={fitPreviewView}
          applyTemplateToRoles={applyTemplateToRoles}
          handleSaveTemplate={(n, r) => void handleSaveTemplate(n, r)}
          handleDeleteTemplate={(id) => void handleDeleteTemplate(id)}
          runBuildAndDiagnose={() => void runBuildAndDiagnose()}
          setStep={setStep}
        />
      )}

      {step === 3 && report && buildResult && (
        <CalibrationStep3
          {...stepCommon}
          report={report}
          draftParapet={draftParapet}
          setDraftParapet={setDraftParapet}
          draftGroundElev={draftGroundElev}
          setDraftGroundElev={setDraftGroundElev}
          draftHeights={draftHeights}
          setDraftHeights={setDraftHeights}
          draftOffsets={draftOffsets}
          setDraftOffsets={setDraftOffsets}
          overlayBaseLevel={overlayBaseLevel}
          setOverlayBaseLevel={setOverlayBaseLevel}
          overlayCmpLevel={overlayCmpLevel}
          setOverlayCmpLevel={setOverlayCmpLevel}
          conflictChoices={conflictChoices}
          setConflictChoices={setConflictChoices}
          overlaySvgData={overlaySvgData}
          handleApplyDecisions={(goStep4) => void handleApplyDecisions(goStep4)}
          setStep={setStep}
          goToStep4AtLevel={(level) => {
            setActiveReviewLevel(level)
            setStep(4)
          }}
        />
      )}

      {step === 4 && buildResult && activeReviewFloor && (
        <CalibrationStep4
          buildResult={buildResult}
          report={report}
          activeReviewFloor={activeReviewFloor}
          setActiveReviewLevel={setActiveReviewLevel}
          reviewOverlayLevel={reviewOverlayLevel}
          setReviewOverlayLevel={setReviewOverlayLevel}
          reviewOverlaySegments={reviewOverlaySegments}
          reviewOverlayLabel={reviewOverlayLabel}
          templates={templates}
          handleSaveTemplate={handleSaveTemplate}
          reviewReloadKey={reviewReloadKey}
          busySetter={setBusyText}
          flashToast={flashToast}
          setError={setError}
          setReport={setReport}
          syncDraftsFromReport={syncDraftsFromReport}
          setBuildResult={setBuildResult}
          bumpReviewReloadKey={() => setReviewReloadKey((k) => k + 1)}
          setStep={setStep}
        />
      )}

      {glbPreview && (
        <CalibrationGlbPreviewModal
          glbPreview={glbPreview}
          onClose={() => setGlbPreview(null)}
          flashToast={flashToast}
        />
      )}
    </div>
  )
}
