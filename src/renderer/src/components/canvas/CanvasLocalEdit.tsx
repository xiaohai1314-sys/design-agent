import React, { useCallback, useEffect, useRef, useState } from 'react'
import { Brush, Eraser, Square, Trash2, Wand2, X } from 'lucide-react'
import { create } from 'zustand'
import type { AgentAttachment } from '@shared/protocol'
import {
  buildLocalEditTaskText,
  emptyLocalEditSelection,
  hasSelection,
  normalizeRect,
  pasteBackDrawParams,
  predictLocalEditStrategy,
  selectionBBox,
  type BrushStroke,
  type LocalEditPrediction,
  type LocalEditSelection,
  type NormRect
} from '../../localEdit'
import { useWorkspaceStore } from '../../store/useWorkspaceStore'
import {
  baseName,
  newEdgeId,
  newNodeId,
  nextZ,
  type CanvasEdge,
  type CanvasNode
} from './canvasModel'
import type { CanvasPendingAiJob } from './CanvasActionNodes'

/**
 * 画布点选局部改（功能二）：在 image 节点上打开覆盖编辑层，矩形框选 + 画笔涂抹
 * （可擦除）生成选区，填修改要求后经画布既有原地创作链发起编辑 job。
 * - mask 策略：生成与原图同尺寸的 mask PNG（透明区=选区），任务文本要求智能体用
 *   edit_image_with_ref 的 mask_image_path 提交（运行时走 /images/edits 时带 mask）；
 * - crop 策略：裁剪选区小图作附件发起图生图，结果交付落位后由本文件 watcher
 *   把编辑结果按原坐标贴回原图合成，再把结果节点指向合成图；
 * - unsupported 策略：编辑层打开即明示原因，确认按钮禁用。
 * 策略在打开编辑层时按运行时同款降级链预判（localEdit.ts 的
 * predictLocalEditStrategy：resolveImageChannels + sortChannelsForRole('edit')
 * 取实际会命中的首个渠道），预判不支持 mask 就直接走 crop 并在界面明示，
 * 不再按「主渠道」猜测。残余边界：同一渠道内 /images 失败退 chat 时 mask
 * 仍可能被忽略，工具结果文案会如实说明。
 */

// ---------- 会话状态（右键菜单打开、宿主渲染，互不经过 CanvasBoard 传参） ----------

interface LocalEditSessionState {
  node: CanvasNode | null
  open: (node: CanvasNode) => void
  close: () => void
}

export const useLocalEditSession = create<LocalEditSessionState>()((set) => ({
  node: null,
  open: (node) => set({ node }),
  close: () => set({ node: null })
}))

export function openLocalEditSession(node: CanvasNode): void {
  useLocalEditSession.getState().open(node)
}

// ---------- 宿主依赖 ----------

export interface LocalEditHostDeps {
  workspaceRoot?: string
  nodes: CanvasNode[]
  nodesRef: React.MutableRefObject<CanvasNode[]>
  edgesRef: React.MutableRefObject<CanvasEdge[]>
  applyGraph: (nextNodes: CanvasNode[], nextEdges?: CanvasEdge[]) => void
  pushHistory: () => void
  pendingAiJobRef: React.MutableRefObject<CanvasPendingAiJob | null>
  deliverables: Array<{ path: string }>
  setNotice: (v: string | null) => void
  onRunAiPrompt?: (
    prompt: string,
    attachments: AgentAttachment[]
  ) => Promise<{ ok: boolean; error?: string }>
}

interface PendingPaste {
  sourceId: string
  sourcePath: string
  bbox: { x: number; y: number; w: number; h: number }
  prompt: string
}

const RUN_START_TIMEOUT_MS = 120_000

function loadImageEl(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.onload = () => resolve(img)
    img.onerror = () => reject(new Error('图片加载失败'))
    img.src = src
  })
}

/**
 * 在任意尺度的 ctx 上按时间顺序画选区形状（归一化坐标 → 目标画布宽高换算）。
 * 画笔与橡皮按笔画先后逐条应用（per-stroke 合成模式），否则「先擦后画」的新笔画
 * 会被最后统一回放的旧橡皮轨迹抹掉。
 */
function paintShapes(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  rects: NormRect[],
  strokes: BrushStroke[],
  ops: { paint: GlobalCompositeOperation; erase: GlobalCompositeOperation }
): void {
  ctx.globalCompositeOperation = ops.paint
  for (const r of rects) {
    ctx.fillRect(r.x * w, r.y * h, r.w * w, r.h * h)
  }
  for (const s of strokes) {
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

/** 把编辑结果按 p 贴回原图：等比尺寸 + 边缘羽化，避免硬边接缝与拉伸畸变 */
function drawFeatheredEdit(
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

type ToolMode = 'rect' | 'brush' | 'erase'

export const LocalEditHost: React.FC<LocalEditHostDeps> = (deps) => {
  const sessionNode = useLocalEditSession((s) => s.node)
  const closeSession = useLocalEditSession((s) => s.close)
  const imageGen = useWorkspaceStore((s) => s.modelSettings?.imageGen)
  const pendingPasteRef = useRef<PendingPaste | null>(null)
  // 超时定时器放在常驻的 LocalEditHost 上：弹窗关闭卸载 LocalEditEditor 时不能把 120s 守护杀掉
  const startTimerRef = useRef<number | null>(null)
  useEffect(
    () => () => {
      if (startTimerRef.current) window.clearTimeout(startTimerRef.current)
    },
    []
  )
  const clearStartTimer = useCallback(() => {
    if (startTimerRef.current) {
      window.clearTimeout(startTimerRef.current)
      startTimerRef.current = null
    }
  }, [])
  const armStartTimer = useCallback(
    (placeholderId: string) => {
      clearStartTimer()
      startTimerRef.current = window.setTimeout(() => {
        startTimerRef.current = null
        const job = deps.pendingAiJobRef.current
        if (!job || job.placeholderId !== placeholderId || job.sawRunning) return
        deps.pendingAiJobRef.current = null
        pendingPasteRef.current = null
        deps.applyGraph(
          deps.nodesRef.current.filter((n) => n.id !== placeholderId),
          deps.edgesRef.current.filter((e) => e.to !== placeholderId)
        )
        deps.setNotice('局部修改任务没有启动，已移除占位卡；请回到对话检查模型或登录状态')
      }, RUN_START_TIMEOUT_MS)
    },
    [clearStartTimer, deps]
  )

  // ---- 裁剪贴回 watcher：结果节点（带 aiPrompt + sourceNodeIds 血缘）落位后合成 ----
  const compositePasteBack = useCallback(
    async (pending: PendingPaste, resultNode: CanvasNode): Promise<void> => {
      try {
        const [origRes, editRes] = await Promise.all([
          window.designAgent.files.readPreview(pending.sourcePath),
          window.designAgent.files.readPreview(resultNode.path!)
        ])
        if (origRes.kind !== 'image' || editRes.kind !== 'image' || !origRes.content || !editRes.content) {
          throw new Error('预览读取失败')
        }
        const [origImg, editImg] = await Promise.all([
          loadImageEl(origRes.content),
          loadImageEl(editRes.content)
        ])
        const canvas = document.createElement('canvas')
        canvas.width = origImg.naturalWidth
        canvas.height = origImg.naturalHeight
        const ctx = canvas.getContext('2d')
        if (!ctx) throw new Error('canvas 不可用')
        ctx.drawImage(origImg, 0, 0)
        const p = pasteBackDrawParams(pending.bbox, editImg.naturalWidth, editImg.naturalHeight)
        drawFeatheredEdit(ctx, editImg, p)
        const dataUrl = canvas.toDataURL('image/png')
        const att = await window.designAgent.agent.writeTempImage({
          base64: dataUrl.split(',')[1] ?? '',
          name: `localedit_merged_${Date.now()}.png`,
          rootDir: deps.workspaceRoot
        })
        deps.applyGraph(
          deps.nodesRef.current.map((n) =>
            n.id === resultNode.id
              ? {
                  ...n,
                  path: att.path,
                  title: `${baseName(pending.sourcePath)} · 局部修改`,
                  naturalWidth: undefined,
                  naturalHeight: undefined,
                  autoSized: false
                }
              : n
          )
        )
        deps.setNotice('局部修改已按原坐标贴回原图合成')
      } catch {
        deps.setNotice('局部修改贴回合成失败，已保留裁剪编辑的结果节点（未贴回）')
      }
    },
    [deps]
  )

  useEffect(() => {
    const pending = pendingPasteRef.current
    if (!pending) return
    const result = deps.nodes.find(
      (n) =>
        n.type === 'image' &&
        n.path &&
        n.path !== pending.sourcePath &&
        n.aiPrompt === pending.prompt &&
        (n.sourceNodeIds ?? []).includes(pending.sourceId)
    )
    if (result) {
      pendingPasteRef.current = null
      void compositePasteBack(pending, result)
      return
    }
    // 任务已结束/被中止且没产出匹配成图：清掉待贴回标记，防止误贴后续无关图
    if (!deps.pendingAiJobRef.current) {
      pendingPasteRef.current = null
    }
  }, [deps.nodes, deps.pendingAiJobRef, compositePasteBack])

  if (!sessionNode?.path) return null
  return (
    <LocalEditEditor
      key={sessionNode.id}
      node={sessionNode}
      deps={deps}
      prediction={predictLocalEditStrategy(imageGen ?? undefined)}
      onClose={closeSession}
      registerPaste={(p) => {
        pendingPasteRef.current = p
      }}
      armStartTimer={armStartTimer}
      clearStartTimer={clearStartTimer}
    />
  )
}

// ---------- 编辑层 ----------

const LocalEditEditor: React.FC<{
  node: CanvasNode
  deps: LocalEditHostDeps
  prediction: LocalEditPrediction
  onClose: () => void
  registerPaste: (p: PendingPaste) => void
  armStartTimer: (placeholderId: string) => void
  clearStartTimer: () => void
}> = ({ node, deps, prediction, onClose, registerPaste, armStartTimer, clearStartTimer }) => {
  const [dataUrl, setDataUrl] = useState<string | null>(null)
  const [natural, setNatural] = useState<{ w: number; h: number } | null>(null)
  const [display, setDisplay] = useState<{ w: number; h: number }>({ w: 0, h: 0 })
  const [tool, setTool] = useState<ToolMode>('rect')
  const [brushPx, setBrushPx] = useState(26)
  const [selection, setSelection] = useState<LocalEditSelection>(emptyLocalEditSelection())
  const [draftRect, setDraftRect] = useState<NormRect | null>(null)
  const [draftTick, setDraftTick] = useState(0)
  const [instruction, setInstruction] = useState('')
  const [localNotice, setLocalNotice] = useState<string | null>(null)
  const [launching, setLaunching] = useState(false)
  const imgRef = useRef<HTMLImageElement>(null)
  const overlayRef = useRef<HTMLCanvasElement>(null)
  const draftStrokeRef = useRef<BrushStroke | null>(null)
  const dragStartRef = useRef<{ x: number; y: number } | null>(null)

  const { strategy, reason } = prediction

  useEffect(() => {
    let alive = true
    void (async () => {
      try {
        const res = await window.designAgent.files.readPreview(node.path!)
        if (!alive) return
        if (res.kind === 'image' && res.content) setDataUrl(res.content)
        else setLocalNotice('该节点不是可编辑的图片')
      } catch {
        if (alive) setLocalNotice('原图读取失败')
      }
    })()
    return () => {
      alive = false
    }
  }, [node.path])

  const syncDisplaySize = useCallback(() => {
    const img = imgRef.current
    if (img) setDisplay({ w: img.clientWidth, h: img.clientHeight })
  }, [])

  useEffect(() => {
    window.addEventListener('resize', syncDisplaySize)
    return () => window.removeEventListener('resize', syncDisplaySize)
  }, [syncDisplaySize])

  // 选区重绘（显示尺度）
  useEffect(() => {
    const canvas = overlayRef.current
    if (!canvas || display.w === 0) return
    canvas.width = display.w
    canvas.height = display.h
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    ctx.clearRect(0, 0, display.w, display.h)
    ctx.fillStyle = 'rgba(37, 99, 235, 0.35)'
    ctx.strokeStyle = 'rgba(37, 99, 235, 0.9)'
    const rects = draftRect ? [...selection.rects, draftRect] : selection.rects
    const strokes = draftStrokeRef.current
      ? [...selection.strokes, draftStrokeRef.current]
      : selection.strokes
    // 画笔/橡皮按笔画时间顺序合成：橡皮只擦它之前的笔画，擦后再画不受影响
    paintShapes(ctx, display.w, display.h, rects, strokes, {
      paint: 'source-over',
      erase: 'destination-out'
    })
  }, [selection, draftRect, display, draftTick])

  const posOf = (e: React.PointerEvent): { x: number; y: number } => {
    const rect = overlayRef.current!.getBoundingClientRect()
    return {
      x: Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width)),
      y: Math.min(1, Math.max(0, (e.clientY - rect.top) / rect.height))
    }
  }

  const onPointerDown = (e: React.PointerEvent): void => {
    if (strategy === 'unsupported') return
    ;(e.target as HTMLElement).setPointerCapture(e.pointerId)
    const p = posOf(e)
    if (tool === 'rect') {
      dragStartRef.current = p
      setDraftRect({ x: p.x, y: p.y, w: 0, h: 0 })
    } else {
      draftStrokeRef.current = {
        points: [p],
        radius: display.w > 0 ? brushPx / 2 / display.w : 0.02,
        erase: tool === 'erase'
      }
    }
  }

  const onPointerMove = (e: React.PointerEvent): void => {
    const p = posOf(e)
    if (tool === 'rect' && dragStartRef.current) {
      const s = dragStartRef.current
      setDraftRect(normalizeRect(s.x, s.y, p.x, p.y))
    } else if (draftStrokeRef.current) {
      draftStrokeRef.current.points.push(p)
      setDraftTick((t) => t + 1)
    }
  }

  const onPointerUp = (): void => {
    if (tool === 'rect' && dragStartRef.current) {
      if (draftRect && draftRect.w > 0.005 && draftRect.h > 0.005) {
        setSelection((sel) => ({ ...sel, rects: [...sel.rects, draftRect] }))
      }
      setDraftRect(null)
      dragStartRef.current = null
    } else if (draftStrokeRef.current) {
      const stroke = draftStrokeRef.current
      draftStrokeRef.current = null
      setSelection((sel) => ({ ...sel, strokes: [...sel.strokes, stroke] }))
    }
  }

  const buildMaskDataUrl = (): string | null => {
    const img = imgRef.current
    if (!img || !natural) return null
    const canvas = document.createElement('canvas')
    canvas.width = natural.w
    canvas.height = natural.h
    const ctx = canvas.getContext('2d')
    if (!ctx) return null
    ctx.fillStyle = '#000'
    ctx.fillRect(0, 0, natural.w, natural.h)
    // 选区挖成透明（destination-out），橡皮按时间顺序恢复黑色；
    // 不能最后统一回放旧橡皮，否则擦后再画的区域会被抹掉
    ctx.fillStyle = '#000'
    ctx.strokeStyle = '#000'
    paintShapes(ctx, natural.w, natural.h, selection.rects, selection.strokes, {
      paint: 'destination-out',
      erase: 'source-over'
    })
    return canvas.toDataURL('image/png')
  }

  const buildCropDataUrl = (bbox: { x: number; y: number; w: number; h: number }): string | null => {
    const img = imgRef.current
    if (!img) return null
    const canvas = document.createElement('canvas')
    canvas.width = bbox.w
    canvas.height = bbox.h
    const ctx = canvas.getContext('2d')
    if (!ctx) return null
    ctx.drawImage(img, bbox.x, bbox.y, bbox.w, bbox.h, 0, 0, bbox.w, bbox.h)
    return canvas.toDataURL('image/png')
  }

  const handleConfirm = async (): Promise<void> => {
    if (!deps.onRunAiPrompt) {
      setLocalNotice('当前环境不支持画布内直接运行')
      return
    }
    if (deps.pendingAiJobRef.current) {
      setLocalNotice('已有画布 AI 任务在执行，等它完成后再试')
      return
    }
    if (!natural) return
    const bbox = selectionBBox(selection, natural.w, natural.h)
    if (!bbox) {
      setLocalNotice('选区太小（至少 8×8 像素），请重新框选或涂抹')
      return
    }
    if (!instruction.trim()) {
      setLocalNotice('先填写修改要求')
      return
    }
    setLaunching(true)
    try {
      let text: string
      let attachments: AgentAttachment[]
      let pendingPaste: PendingPaste | null = null
      if (strategy === 'mask') {
        const maskUrl = buildMaskDataUrl()
        if (!maskUrl) throw new Error('mask 生成失败')
        const att = await window.designAgent.agent.writeTempImage({
          base64: maskUrl.split(',')[1] ?? '',
          name: `localedit_mask_${Date.now()}.png`,
          rootDir: deps.workspaceRoot
        })
        text = buildLocalEditTaskText({
          instruction: instruction.trim(),
          strategy: 'mask',
          sourcePath: node.path!,
          maskPath: att.path,
          bbox,
          imgW: natural.w,
          imgH: natural.h
        })
        attachments = [{ path: node.path!, name: baseName(node.path!), kind: 'image' }]
      } else {
        const cropUrl = buildCropDataUrl(bbox)
        if (!cropUrl) throw new Error('裁剪生成失败')
        const att = await window.designAgent.agent.writeTempImage({
          base64: cropUrl.split(',')[1] ?? '',
          name: `localedit_crop_${Date.now()}.png`,
          rootDir: deps.workspaceRoot
        })
        text = buildLocalEditTaskText({
          instruction: instruction.trim(),
          strategy: 'crop',
          sourcePath: node.path!,
          cropPath: att.path,
          bbox,
          imgW: natural.w,
          imgH: natural.h
        })
        attachments = [{ path: att.path, name: att.name, kind: 'image' }]
        pendingPaste = { sourceId: node.id, sourcePath: node.path!, bbox, prompt: text }
      }

      // 复用原地创作链：占位卡 + job 登记 + 交付监听落位（与生图节点同一机制）
      const all = deps.nodesRef.current
      const placeholderId = newNodeId()
      const placeholder: CanvasNode = {
        id: placeholderId,
        type: 'image',
        status: 'generating',
        x: node.x + node.w + 96,
        y: node.y,
        w: 280,
        h: 200,
        z: nextZ(all),
        title: '局部修改中…',
        aiPrompt: text,
        sourceNodeIds: [node.id],
        createdAt: Date.now()
      }
      deps.pendingAiJobRef.current = {
        placeholderId,
        sourceIds: [node.id],
        prompt: text,
        baselinePaths: new Set(deps.deliverables.map((d) => d.path)),
        sawRunning: false,
        startedAt: Date.now()
      }
      deps.pushHistory()
      deps.applyGraph(
        [...all, placeholder],
        [
          ...deps.edgesRef.current,
          { id: newEdgeId(), from: node.id, to: placeholderId, kind: 'ai', label: '局部修改' }
        ]
      )
      armStartTimer(placeholderId)
      const res = await deps.onRunAiPrompt(text, attachments)
      if (!res.ok) {
        clearStartTimer()
        deps.pendingAiJobRef.current = null
        deps.applyGraph(
          deps.nodesRef.current.filter((n) => n.id !== placeholderId),
          deps.edgesRef.current.filter((e) => e.to !== placeholderId)
        )
        deps.setNotice(res.error || '局部修改任务启动失败，请检查模型配置')
      } else {
        // 确认发起成功后再登记 pendingPasteRef 并关闭编辑框，失败/抛错不泄漏
        if (pendingPaste) registerPaste(pendingPaste)
        onClose()
      }
    } catch (err) {
      clearStartTimer()
      setLocalNotice(err instanceof Error ? err.message : String(err))
    } finally {
      setLaunching(false)
    }
  }

  const toolBtn = (mode: ToolMode, icon: React.ReactNode, label: string): React.ReactNode => (
    <button
      type="button"
      onClick={() => setTool(mode)}
      className={`inline-flex items-center gap-1 px-2 py-1 rounded-chip border text-xs cursor-pointer ${
        tool === mode
          ? 'border-brand bg-brand-soft text-brand-deep'
          : 'border-line bg-surface text-secondary-ink hover:bg-surface-hover'
      }`}
    >
      {icon}
      {label}
    </button>
  )

  return (
    <div className="fixed inset-0 z-[90] flex items-center justify-center bg-black/55 p-4">
      <div className="w-[min(880px,94vw)] max-h-[94vh] overflow-y-auto rounded-modal border border-line bg-surface shadow-modal">
        <div className="flex items-center gap-2 px-4 py-3 border-b border-line">
          <Wand2 className="w-4 h-4 text-brand" />
          <span className="text-sm font-semibold text-ink">局部修改</span>
          <span className="text-xs text-subtle-ink truncate">
            {node.title || baseName(node.path!)}
          </span>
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
        <div className="px-4 pt-3 flex items-center gap-1.5 flex-wrap">
          {toolBtn('rect', <Square className="w-3.5 h-3.5" />, '矩形框选')}
          {toolBtn('brush', <Brush className="w-3.5 h-3.5" />, '画笔涂抹')}
          {toolBtn('erase', <Eraser className="w-3.5 h-3.5" />, '橡皮擦除')}
          {(tool === 'brush' || tool === 'erase') && (
            <label className="inline-flex items-center gap-1.5 text-xs text-muted-ink ml-1">
              笔刷
              <input
                type="range"
                min={8}
                max={80}
                value={brushPx}
                onChange={(e) => setBrushPx(Number(e.target.value))}
                className="w-24"
              />
              {brushPx}px
            </label>
          )}
          <button
            type="button"
            onClick={() => setSelection(emptyLocalEditSelection())}
            className="inline-flex items-center gap-1 px-2 py-1 rounded-chip border border-line bg-surface text-xs text-muted-ink hover:text-rose-600 cursor-pointer"
          >
            <Trash2 className="w-3.5 h-3.5" />
            清空选区
          </button>
          <span className="text-[11px] text-subtle-ink">
            {hasSelection(selection) ? '已生成选区' : '在图上框选或涂抹要修改的区域'}
          </span>
        </div>
        <div className="px-4 py-3 flex justify-center">
          {dataUrl ? (
            <div className="relative inline-block select-none">
              <img
                ref={imgRef}
                src={dataUrl}
                alt={node.title || ''}
                draggable={false}
                className="max-w-[80vw] max-h-[58vh] rounded-card"
                onLoad={(e) => {
                  const img = e.currentTarget
                  setNatural({ w: img.naturalWidth, h: img.naturalHeight })
                  syncDisplaySize()
                }}
              />
              <canvas
                ref={overlayRef}
                className="absolute inset-0 w-full h-full cursor-crosshair touch-none"
                onPointerDown={onPointerDown}
                onPointerMove={onPointerMove}
                onPointerUp={onPointerUp}
              />
            </div>
          ) : (
            <div className="py-16 text-xs text-subtle-ink">原图加载中…</div>
          )}
        </div>
        <div className="px-4 pb-2">
          <div
            className={`rounded-card px-3 py-2 text-xs ${
              strategy === 'unsupported'
                ? 'bg-rose-50 text-rose-700'
                : 'bg-brand-soft/50 text-brand-deep'
            }`}
          >
            {reason}
          </div>
        </div>
        <div className="px-4 pb-4 flex items-start gap-2">
          <textarea
            value={instruction}
            onChange={(e) => setInstruction(e.target.value)}
            rows={2}
            placeholder="修改要求，例如：把选区里的木地板换成浅灰大理石，其余不变"
            className="flex-1 resize-none rounded-card border border-line bg-surface px-3 py-2 text-sm text-ink outline-none focus:border-brand"
          />
          <button
            type="button"
            disabled={strategy === 'unsupported' || launching || !hasSelection(selection)}
            onClick={() => void handleConfirm()}
            className="shrink-0 px-4 py-2 rounded-control bg-brand text-white text-sm font-medium hover:bg-brand-hover disabled:opacity-40 cursor-pointer"
          >
            {launching ? '发起中…' : '开始修改'}
          </button>
        </div>
        {localNotice && (
          <div className="px-4 pb-4 -mt-2 text-xs text-rose-600">{localNotice}</div>
        )}
      </div>
    </div>
  )
}
