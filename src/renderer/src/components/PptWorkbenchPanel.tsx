import React, { useEffect, useMemo, useRef, useState } from 'react'
import {
  AlignCenter,
  AlignJustify,
  AlignLeft,
  AlignRight,
  ArrowDown,
  ArrowUp,
  Bold,
  Check,
  CheckSquare,
  ImagePlus,
  LoaderCircle,
  Plus,
  Redo2,
  Sparkles,
  Trash2,
  Type,
  Undo2,
  X
} from 'lucide-react'
import clsx from 'clsx'
import { parsePptxDeck, type PptDeckModel, type PptElementModel } from '@shared/pptParser'
import { pptFillStyle } from './pptFillStyle'
import { PptSlideMini } from './PptSlideMini'
import { PptChartView } from './PptChartView'
import type {
  PptAlign,
  PptOperation,
  PptProposal,
  PptReference,
  PptWorkbenchSelection
} from '@shared/protocol'

function decodeBase64ToUint8(b64: string): Uint8Array {
  const bin = atob(b64)
  const arr = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i)
  return arr
}

function normPath(p: string): string {
  return p.replace(/\\/g, '/').toLowerCase()
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

function previewFontPx(pt?: number): number {
  return Math.max(8, Math.min(40, (pt ?? 11) * 0.55))
}

interface Box {
  xPct: number
  yPct: number
  wPct: number
  hPct: number
}

interface DragState {
  elementId: string
  mode: 'move' | 'resize'
  startX: number
  startY: number
  rectW: number
  rectH: number
  orig: Box
  current: Box
}

interface PptWorkbenchPanelProps {
  filePath: string
  /** .potx 模板：解析/编辑能力一致，但改动会写回模板，提示另存为 .pptx */
  isTemplate?: boolean
  selection: PptWorkbenchSelection | null
  pendingProposal: PptProposal | null
  onChangeSelection: (sel: PptWorkbenchSelection | null) => void
  onResolveProposal: (
    pptPath: string,
    accept: boolean
  ) => Promise<{ ok?: boolean; canUndo?: boolean; revision?: number; error?: string } | void>
}

export const PptWorkbenchPanel: React.FC<PptWorkbenchPanelProps> = ({
  filePath,
  isTemplate,
  selection,
  pendingProposal,
  onChangeSelection,
  onResolveProposal
}) => {
  const [deck, setDeck] = useState<PptDeckModel | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [activeSlideId, setActiveSlideId] = useState<string>('slide-1')
  const [reloadNonce, setReloadNonce] = useState(0)
  const [resolving, setResolving] = useState(false)
  const [selectedElementId, setSelectedElementId] = useState<string | null>(null)
  const [editing, setEditing] = useState<{ elementId: string; text: string } | null>(null)
  const [drag, setDrag] = useState<DragState | null>(null)
  const [busy, setBusy] = useState(false)
  const [canUndo, setCanUndo] = useState(false)
  const [canRedo, setCanRedo] = useState(false)
  const [menu, setMenu] = useState<{ elementId: string; x: number; y: number } | null>(null)
  const [bgDraft, setBgDraft] = useState('#ffffff')
  const [fontDraft, setFontDraft] = useState('18')
  const [colorDraft, setColorDraft] = useState('#000000')
  const [savedAsPath, setSavedAsPath] = useState<string | null>(null)

  const slideCanvasRef = useRef<HTMLDivElement | null>(null)
  const dragRef = useRef<DragState | null>(null)

  // 切换文件才重置 revision：不能放进带 reloadNonce 的加载 effect——
  // applyOps/undo 写完 revision 后紧接着 bump reloadNonce，那会把刚写入的
  // revision 清回 undefined，乐观锁形同虚设
  useEffect(() => {
    revisionRef.current = undefined
    setCanUndo(false)
    setCanRedo(false)
  }, [filePath])

  const saveTemplateCopy = async (): Promise<void> => {
    const res = await window.designAgent.files.saveAs(filePath)
    if (res.ok && res.savedPath) setSavedAsPath(res.savedPath)
    else if (!res.canceled && res.error) setError(res.error)
  }

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setError(null)
    window.designAgent.files
      .readBytes(filePath)
      .then(async (res) => {
        if (cancelled) return
        if (!res.ok || !res.base64) {
          setError(res.error || '无法读取 PPTX 文件')
          setLoading(false)
          return
        }
        const parsed = await parsePptxDeck(decodeBase64ToUint8(res.base64), true)
        if (cancelled) return
        setDeck(parsed)
        if (parsed.slides.length > 0 && !parsed.slides.some((s) => s.slideId === activeSlideId)) {
          setActiveSlideId(parsed.slides[0].slideId)
        }
        setLoading(false)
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
  }, [filePath, reloadNonce])

  const activeSlide = useMemo(() => {
    if (!deck || deck.slides.length === 0) return null
    return deck.slides.find((s) => s.slideId === activeSlideId) ?? deck.slides[0]
  }, [deck, activeSlideId])

  const selectedEl = useMemo(
    () => activeSlide?.elements.find((e) => e.elementId === selectedElementId) ?? null,
    [activeSlide, selectedElementId]
  )
  const firstRun = selectedEl?.paragraphs[0]?.runs[0]
  const firstAlign = selectedEl?.paragraphs[0]?.align

  useEffect(() => {
    setBgDraft(activeSlide?.backgroundHex ?? '#ffffff')
  }, [activeSlide?.slideId, activeSlide?.backgroundHex])

  useEffect(() => {
    if (!selectedEl) return
    setFontDraft(String(firstRun?.fontSizePt ?? 18))
    setColorDraft(firstRun?.colorHex ?? '#000000')
  }, [selectedEl?.elementId, selectedEl?.paragraphs])

  const isSelectedRef = (ref: PptReference): boolean => {
    if (!selection || normPath(selection.documentPath) !== normPath(filePath)) return false
    return selection.references.some((r) =>
      ref.kind === 'slide'
        ? r.kind === 'slide' && r.slideId === ref.slideId
        : r.kind === 'element' && r.slideId === ref.slideId && r.elementId === ref.elementId
    )
  }

  const toggleElementSelection = (el: PptElementModel): void => {
    if (!activeSlide) return
    const curRefs =
      selection && normPath(selection.documentPath) === normPath(filePath)
        ? selection.references
        : []
    const exists = curRefs.some(
      (r) => r.kind === 'element' && r.slideId === activeSlide.slideId && r.elementId === el.elementId
    )
    const nextRefs: PptReference[] = exists
      ? curRefs.filter(
          (r) =>
            !(r.kind === 'element' && r.slideId === activeSlide.slideId && r.elementId === el.elementId)
        )
      : [...curRefs, { kind: 'element', slideId: activeSlide.slideId, elementId: el.elementId }]

    if (nextRefs.length === 0) {
      onChangeSelection(null)
      return
    }
    const labels = nextRefs.slice(0, 5).map((r) =>
      r.kind === 'slide' ? `整页 ${r.slideId}` : `${r.slideId}/${r.elementId}`
    )
    onChangeSelection({
      documentPath: filePath,
      currentSlideId: activeSlide.slideId,
      references: nextRefs,
      referenceLabels: labels
    })
  }

  const selectWholeSlide = (): void => {
    if (!activeSlide) return
    const already = isSelectedRef({ kind: 'slide', slideId: activeSlide.slideId })
    if (already) {
      onChangeSelection(null)
      return
    }
    onChangeSelection({
      documentPath: filePath,
      currentSlideId: activeSlide.slideId,
      references: [{ kind: 'slide', slideId: activeSlide.slideId }],
      referenceLabels: [`整页 ${activeSlide.slideId}`]
    })
  }

  const pendingOpsForSlide = useMemo(() => {
    if (!pendingProposal || !activeSlide) return new Map<string, string>()
    const map = new Map<string, string>()
    for (const op of pendingProposal.operations) {
      if (op.slideId === activeSlide.slideId && op.elementId && op.text) {
        map.set(op.elementId, op.text)
      }
    }
    return map
  }, [pendingProposal, activeSlide])

  // PPT 工作台并发防护（对齐知末协议）：记住主进程返回的 revision，下次编辑带上做乐观锁；
  // operationId 用「文件 + 序号」本地生成，重试/双击重放不会把同一次编辑应用两遍
  const revisionRef = useRef<number | undefined>(undefined)
  const opSeqRef = useRef(0)
  // applyOps 串行队列：并发样式编辑各自基于旧 deck 发请求会互相踩 revision，
  // 排队后每次提交都带着上一次写回后的 revision
  const opsQueueRef = useRef<Promise<void>>(Promise.resolve())

  const applyOps = (ops: PptOperation[]): Promise<boolean> => {
    const run = opsQueueRef.current.then(() => applyOpsLocked(ops), () => applyOpsLocked(ops))
    opsQueueRef.current = run.then(
      () => undefined,
      () => undefined
    )
    return run
  }

  const applyOpsLocked = async (ops: PptOperation[]): Promise<boolean> => {
    if (ops.length === 0) return false
    setBusy(true)
    try {
      const res = await window.designAgent.pptWorkbench.applyEdits({
        pptPath: filePath,
        operations: ops,
        operationId: `${filePath}:${Date.now()}:${opSeqRef.current++}`,
        expectedRevision: revisionRef.current
      })
      if (!res.ok) {
        setError(res.error || '编辑写回失败')
        // stale 时同步到最新 revision，下一次编辑可以正常提交
        if (res.error?.startsWith('stale') && typeof res.revision === 'number') {
          revisionRef.current = res.revision
        }
        return false
      }
      revisionRef.current = res.revision
      setCanUndo(res.canUndo)
      setCanRedo(Boolean(res.canRedo))
      setReloadNonce((n) => n + 1)
      return true
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
      return false
    } finally {
      setBusy(false)
    }
  }

  const commitEdit = async (): Promise<void> => {
    const cur = editing
    if (!cur || !activeSlide) return
    setEditing(null)
    const el = activeSlide.elements.find((e) => e.elementId === cur.elementId)
    if (!el || cur.text === el.text) return
    await applyOps([
      { op: 'update_text', slideId: activeSlide.slideId, elementId: cur.elementId, text: cur.text }
    ])
  }

  const applyStyle = (patch: Partial<PptOperation>): void => {
    if (!activeSlide || !selectedEl) return
    void applyOps([
      { op: 'update_style', slideId: activeSlide.slideId, elementId: selectedEl.elementId, ...patch }
    ])
  }

  const startDrag = (
    e: React.PointerEvent,
    el: PptElementModel,
    mode: 'move' | 'resize'
  ): void => {
    const rect = slideCanvasRef.current?.getBoundingClientRect()
    if (!rect) return
    e.stopPropagation()
    setSelectedElementId(el.elementId)
    const orig: Box = { xPct: el.xPct, yPct: el.yPct, wPct: el.wPct, hPct: el.hPct }
    const state: DragState = {
      elementId: el.elementId,
      mode,
      startX: e.clientX,
      startY: e.clientY,
      rectW: rect.width,
      rectH: rect.height,
      orig,
      current: orig
    }
    dragRef.current = state
    setDrag(state)

    const onMove = (ev: PointerEvent): void => {
      const cur = dragRef.current
      if (!cur) return
      const dx = ((ev.clientX - cur.startX) / cur.rectW) * 100
      const dy = ((ev.clientY - cur.startY) / cur.rectH) * 100
      const o = cur.orig
      const current: Box =
        cur.mode === 'move'
          ? {
              xPct: clamp(o.xPct + dx, 0, 100 - o.wPct),
              yPct: clamp(o.yPct + dy, 0, 100 - o.hPct),
              wPct: o.wPct,
              hPct: o.hPct
            }
          : {
              xPct: o.xPct,
              yPct: o.yPct,
              wPct: clamp(o.wPct + dx, 3, 100 - o.xPct),
              hPct: clamp(o.hPct + dy, 3, 100 - o.yPct)
            }
      const next = { ...cur, current }
      dragRef.current = next
      setDrag(next)
    }

    const onUp = (): void => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      const cur = dragRef.current
      dragRef.current = null
      setDrag(null)
      if (!cur) return
      const moved =
        Math.abs(cur.current.xPct - cur.orig.xPct) > 0.2 ||
        Math.abs(cur.current.yPct - cur.orig.yPct) > 0.2 ||
        Math.abs(cur.current.wPct - cur.orig.wPct) > 0.2 ||
        Math.abs(cur.current.hPct - cur.orig.hPct) > 0.2
      if (moved) {
        void applyOps([
          {
            op: 'update_geometry',
            slideId: activeSlide?.slideId ?? cur.elementId.split('-el-')[0],
            elementId: cur.elementId,
            ...cur.current
          }
        ])
      }
      // 单击只做本地选中（编辑用）；AI 选区改由 Shift+单击勾选，两种意图不再互相污染
    }

    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
  }

  const undo = async (): Promise<void> => {
    setBusy(true)
    try {
      const res = await window.designAgent.pptWorkbench.undo(filePath)
      if (!res.ok) {
        setError(res.error || '没有可撤销的版本')
        return
      }
      // undo 在主进程 bumpRevision：渲染端必须同步，否则下一次编辑必报 stale
      if (typeof res.revision === 'number') revisionRef.current = res.revision
      setCanUndo(res.canUndo)
      setCanRedo(Boolean(res.canRedo))
      setReloadNonce((n) => n + 1)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  const redo = async (): Promise<void> => {
    setBusy(true)
    try {
      const res = await window.designAgent.pptWorkbench.redo(filePath)
      if (!res.ok) {
        setError(res.error || '没有可重做的版本')
        return
      }
      if (typeof res.revision === 'number') revisionRef.current = res.revision
      setCanUndo(res.canUndo)
      setCanRedo(Boolean(res.canRedo))
      setReloadNonce((n) => n + 1)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  // 键盘快捷键：Ctrl+Z 撤销 / Ctrl+Y 或 Ctrl+Shift+Z 重做 / Delete 删除选中元素。
  // 输入框聚焦时让位给原生撤销与删除，避免吞字。
  const shortcutRef = useRef<{ undo: () => void; redo: () => void; del: () => void }>({
    undo: () => {},
    redo: () => {},
    del: () => {}
  })
  shortcutRef.current = {
    undo: () => void undo(),
    redo: () => void redo(),
    del: () => {
      if (!selectedElementId || !activeSlide || busy) return
      void applyOps([
        { op: 'delete_element', slideId: activeSlide.slideId, elementId: selectedElementId }
      ])
    }
  }
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      const target = e.target as HTMLElement | null
      const typing =
        target?.tagName === 'TEXTAREA' ||
        target?.tagName === 'INPUT' ||
        target?.isContentEditable === true
      if (typing) return
      const mod = e.ctrlKey || e.metaKey
      if (mod && e.key.toLowerCase() === 'z') {
        e.preventDefault()
        if (e.shiftKey) shortcutRef.current.redo()
        else shortcutRef.current.undo()
      } else if (mod && e.key.toLowerCase() === 'y') {
        e.preventDefault()
        shortcutRef.current.redo()
      } else if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault()
        shortcutRef.current.del()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const insertText = (): void => {
    if (!activeSlide) return
    void applyOps([
      {
        op: 'insert_text',
        slideId: activeSlide.slideId,
        text: '双击编辑文字',
        xPct: 30,
        yPct: 30,
        wPct: 40,
        hPct: 15,
        fontSizePt: 18,
        colorHex: '18181B',
        align: 'left'
      }
    ])
  }

  const insertImage = async (): Promise<void> => {
    if (!activeSlide) return
    try {
      const picked = await window.designAgent.agent.pickFiles()
      const image = picked.find((f) => /\.(png|jpe?g|webp|gif)$/i.test(f.path))
      if (!image) return
      const res = await window.designAgent.files.readBytes(image.path)
      if (!res.ok || !res.base64) {
        setError(res.error || '读取图片失败')
        return
      }
      const ext = image.path.split('.').pop()?.toLowerCase() ?? 'png'
      const mime = ext === 'jpg' ? 'image/jpeg' : `image/${ext}`
      await applyOps([
        {
          op: 'insert_image',
          slideId: activeSlide.slideId,
          dataUrl: `data:${mime};base64,${res.base64}`,
          xPct: 30,
          yPct: 30,
          wPct: 40,
          hPct: 40
        }
      ])
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  /** 换图：只替换媒体字节，保留原元素的尺寸/裁剪/层级 */
  const replaceImage = async (elementId: string): Promise<void> => {
    if (!activeSlide) return
    try {
      const picked = await window.designAgent.agent.pickFiles()
      const image = picked.find((f) => /\.(png|jpe?g|webp|gif)$/i.test(f.path))
      if (!image) return
      const res = await window.designAgent.files.readBytes(image.path)
      if (!res.ok || !res.base64) {
        setError(res.error || '读取图片失败')
        return
      }
      const ext = image.path.split('.').pop()?.toLowerCase() ?? 'png'
      const mime = ext === 'jpg' ? 'image/jpeg' : `image/${ext}`
      await applyOps([
        {
          op: 'replace_image',
          slideId: activeSlide.slideId,
          elementId,
          dataUrl: `data:${mime};base64,${res.base64}`
        }
      ])
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  /** 增页：复制当前页插到其后（保留版式与元素，改起来比空白页快） */
  const addSlide = async (): Promise<void> => {
    if (!activeSlide) return
    await applyOps([{ op: 'add_slide', slideId: activeSlide.slideId }])
  }

  const moveSlideTo = async (slideId: string, toIndex: number): Promise<void> => {
    await applyOps([{ op: 'move_slide', slideId, toIndex }])
  }

  const deleteSlide = async (slideId: string): Promise<void> => {
    if (!deck || deck.slides.length <= 1) return
    if (!window.confirm('删除这一页？删除后可以用工具栏的「撤销」恢复。')) return
    await applyOps([{ op: 'delete_slide', slideId }])
  }

  const applyBackground = (): void => {
    if (!activeSlide) return
    void applyOps([{ op: 'set_background', slideId: activeSlide.slideId, colorHex: bgDraft }])
  }

  if (loading) {
    return (
      <div className="flex-1 flex items-center justify-center gap-2 text-xs text-subtle-ink py-12">
        <LoaderCircle className="w-4 h-4 animate-spin text-brand" />
        <span>正在加载交互式 PPT 工作台画布…</span>
      </div>
    )
  }

  if (error && !deck) {
    return <div className="p-6 text-xs text-rose-600 text-center">{error || '无法解析 PPTX'}</div>
  }
  if (!deck) return <div className="p-6 text-xs text-rose-600 text-center">无法解析 PPTX</div>

  return (
    <div className="flex-1 min-h-0 flex flex-col gap-2">
      {/* 顶部：AI 选区状态 */}
      <div className="flex items-center justify-between gap-2 px-3 py-1.5 rounded-xl bg-surface-hover text-xs shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <span className="font-semibold text-secondary-ink">PPT 工作台 ({deck.slides.length} 页)</span>
          <button
            type="button"
            onClick={selectWholeSlide}
            className={clsx(
              'inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-xs cursor-pointer',
              activeSlide && isSelectedRef({ kind: 'slide', slideId: activeSlide.slideId })
                ? 'border-brand bg-brand-soft text-brand'
                : 'border-line bg-surface text-secondary-ink hover:bg-surface-hover'
            )}
          >
            <CheckSquare className="w-3 h-3" />
            <span>选中整页 {activeSlide?.index}</span>
          </button>
          <span className="text-subtle-ink hidden sm:inline">Shift+单击元素加入 AI 选区</span>
          {selection && normPath(selection.documentPath) === normPath(filePath) && (
            <span className="text-subtle-ink truncate">
              AI 选区：{selection.referenceLabels?.join('、') ?? ''}
            </span>
          )}
        </div>
      </div>

      {/* .potx 模板：编辑会写回模板本身，提醒先另存为 .pptx */}
      {isTemplate && (
        <div className="flex items-center gap-2 px-3 py-1.5 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-800 shrink-0">
          <span className="flex-1 min-w-0">
            {savedAsPath
              ? `已另存为：${savedAsPath.replace(/\\/g, '/')}`
              : '这是 .potx 模板，工作台的修改会直接写回模板文件；建议先另存为 .pptx 副本再编辑。'}
          </span>
          <button
            type="button"
            onClick={() => void saveTemplateCopy()}
            className="shrink-0 px-2 py-1 rounded-md border border-amber-300 bg-white text-amber-800 hover:bg-amber-100 cursor-pointer"
          >
            另存为 .pptx
          </button>
        </div>
      )}

      {/* 顶部：手动编辑工具 */}
      <div className="flex flex-wrap items-center gap-1.5 px-2 py-1 rounded-xl bg-surface border border-line text-xs shrink-0">
        <button
          type="button"
          onClick={() => void undo()}
          disabled={busy}
          className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-line bg-surface text-secondary-ink hover:bg-surface-hover disabled:opacity-50 cursor-pointer"
          title={canUndo ? '撤销上一版' : '撤销（会尝试恢复磁盘快照）'}
        >
          <Undo2 className="w-3.5 h-3.5" />
          <span>撤销</span>
        </button>
        <button
          type="button"
          onClick={() => void redo()}
          disabled={busy || !canRedo}
          className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-line bg-surface text-secondary-ink hover:bg-surface-hover disabled:opacity-50 cursor-pointer"
          title="重做（Ctrl+Y / Ctrl+Shift+Z）；新的编辑会清空重做栈"
        >
          <Redo2 className="w-3.5 h-3.5" />
          <span>重做</span>
        </button>
        <span className="w-px h-4 bg-line" />
        <button
          type="button"
          onClick={insertText}
          disabled={busy || !activeSlide}
          className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-line bg-surface text-secondary-ink hover:bg-surface-hover disabled:opacity-50 cursor-pointer"
        >
          <Type className="w-3.5 h-3.5" />
          <span>文本框</span>
        </button>
        <button
          type="button"
          onClick={() => void insertImage()}
          disabled={busy || !activeSlide}
          className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-line bg-surface text-secondary-ink hover:bg-surface-hover disabled:opacity-50 cursor-pointer"
        >
          <ImagePlus className="w-3.5 h-3.5" />
          <span>图片</span>
        </button>
        <span className="w-px h-4 bg-line" />
        <label className="inline-flex items-center gap-1 text-muted-ink">
          <span>背景</span>
          <input
            type="color"
            value={bgDraft}
            onChange={(e) => setBgDraft(e.target.value)}
            onBlur={applyBackground}
            className="w-6 h-5 rounded border border-line bg-transparent cursor-pointer"
          />
        </label>
        {busy && <LoaderCircle className="w-3.5 h-3.5 animate-spin text-brand ml-1" />}
        {error && <span className="text-rose-600 truncate max-w-[240px]">{error}</span>}
      </div>

      {/* 属性栏：单选文字元素时出现 */}
      {selectedEl && selectedEl.kind === 'text' && (
        <div className="flex flex-wrap items-center gap-1.5 px-2 py-1 rounded-xl bg-surface border border-line text-xs shrink-0">
          <span className="text-muted-ink">字号</span>
          <input
            type="number"
            min={6}
            max={96}
            value={fontDraft}
            onChange={(e) => setFontDraft(e.target.value)}
            onBlur={() => {
              const n = Number(fontDraft)
              if (Number.isFinite(n) && n >= 6 && n <= 96) applyStyle({ fontSizePt: n })
            }}
            className="w-14 px-1.5 py-0.5 rounded border border-line bg-surface text-ink"
          />
          <button
            type="button"
            onClick={() => applyStyle({ bold: !firstRun?.bold })}
            className={clsx(
              'p-1 rounded border cursor-pointer',
              firstRun?.bold
                ? 'border-brand bg-brand-soft text-brand'
                : 'border-line bg-surface text-secondary-ink hover:bg-surface-hover'
            )}
            title="加粗"
          >
            <Bold className="w-3.5 h-3.5" />
          </button>
          <label className="inline-flex items-center gap-1 text-muted-ink">
            <span>颜色</span>
            <input
              type="color"
              value={colorDraft}
              onChange={(e) => setColorDraft(e.target.value)}
              onBlur={() => applyStyle({ colorHex: colorDraft })}
              className="w-6 h-5 rounded border border-line bg-transparent cursor-pointer"
            />
          </label>
          <span className="w-px h-4 bg-line" />
          {(
            [
              ['left', AlignLeft],
              ['center', AlignCenter],
              ['right', AlignRight],
              ['justify', AlignJustify]
            ] as const
          ).map(([align, Icon]) => (
            <button
              key={align}
              type="button"
              onClick={() => applyStyle({ align: align as PptAlign })}
              className={clsx(
                'p-1 rounded border cursor-pointer',
                firstAlign === align
                  ? 'border-brand bg-brand-soft text-brand'
                  : 'border-line bg-surface text-secondary-ink hover:bg-surface-hover'
              )}
              title={align}
            >
              <Icon className="w-3.5 h-3.5" />
            </button>
          ))}
          <span className="text-subtle-ink ml-1">拖动元素移动，右下角手柄缩放</span>
        </div>
      )}

      {/* 主体：左侧缩略目录 + 中间等比画布 */}
      <div className="flex-1 min-h-0 flex gap-2">
        <div className="w-24 shrink-0 overflow-y-auto space-y-1.5 pr-1">
          {deck.slides.map((sl) => {
            const isCur = activeSlide?.slideId === sl.slideId
            const hasProposal = pendingProposal?.operations.some((op) => op.slideId === sl.slideId)
            return (
              <div key={sl.slideId} className="relative group">
                <button
                  type="button"
                  onClick={() => setActiveSlideId(sl.slideId)}
                  className={clsx(
                    'w-full rounded-lg border p-1.5 text-left transition-all cursor-pointer',
                    isCur
                      ? 'border-brand bg-brand-soft ring-1 ring-brand'
                      : 'border-line bg-surface hover:border-line-strong'
                  )}
                >
                  <div className="flex items-center justify-between text-xs font-semibold text-secondary-ink">
                    <span>第 {sl.index} 页</span>
                    {hasProposal && <span className="w-1.5 h-1.5 rounded-full bg-amber-500" />}
                  </div>
                  <div className="mt-1 rounded border border-line/70 overflow-hidden">
                    <PptSlideMini slide={sl} aspectRatio={deck.aspectRatio || 16 / 9} />
                  </div>
                  <div className="text-[10px] text-subtle-ink truncate mt-0.5">
                    {sl.elements.find((e) => e.text)?.text.slice(0, 18) ||
                      `${sl.elements.length} 元素`}
                  </div>
                </button>
                {/* 上移/下移/删除必须同处一列：它们都定位在右上角，拆成两个
                    absolute 容器会互相盖住，删除按钮就点不到了 */}
                <div className="absolute top-1 right-1 flex flex-col gap-0.5 opacity-0 group-hover:opacity-100">
                  {sl.index > 1 && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation()
                        void moveSlideTo(sl.slideId, sl.index - 2)
                      }}
                      className="p-0.5 rounded text-subtle-ink hover:text-ink hover:bg-surface-hover cursor-pointer"
                      title="上移一页"
                    >
                      <ArrowUp className="w-3 h-3" />
                    </button>
                  )}
                  {sl.index < deck.slides.length && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation()
                        void moveSlideTo(sl.slideId, sl.index)
                      }}
                      className="p-0.5 rounded text-subtle-ink hover:text-ink hover:bg-surface-hover cursor-pointer"
                      title="下移一页"
                    >
                      <ArrowDown className="w-3 h-3" />
                    </button>
                  )}
                  {deck.slides.length > 1 && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation()
                        void deleteSlide(sl.slideId)
                      }}
                      className="p-0.5 rounded text-subtle-ink hover:text-rose-600 hover:bg-rose-50 cursor-pointer"
                      title="删除这一页"
                    >
                      <Trash2 className="w-3 h-3" />
                    </button>
                  )}
                </div>
              </div>
            )
          })}
          <button
            type="button"
            onClick={() => void addSlide()}
            title="复制当前页并插到其后"
            className="w-full flex items-center justify-center gap-1 rounded-lg border border-dashed border-line-strong py-1.5 text-xs text-muted-ink hover:border-brand hover:text-brand cursor-pointer"
          >
            <Plus className="w-3 h-3" />
            新增页
          </button>
        </div>

        <div className="flex-1 min-w-0 overflow-auto rounded-xl border border-line bg-line/70 p-3 flex flex-col items-center justify-start gap-2">
          {activeSlide && (
            <>
              <div
                ref={slideCanvasRef}
                className="relative w-full bg-surface shadow-md rounded-lg overflow-hidden border border-line-strong shrink-0 select-none"
                style={{
                  aspectRatio: String(deck.aspectRatio || 16 / 9),
                  backgroundColor: '#ffffff',
                  ...pptFillStyle({
                    hex: activeSlide.backgroundHex,
                    gradient: activeSlide.backgroundGradient,
                    imageDataUrl: activeSlide.backgroundImageDataUrl
                  })
                }}
                onClick={() => setSelectedElementId(null)}
              >
                {activeSlide.elements.map((el) => {
                  const aiSelected = isSelectedRef({
                    kind: 'element',
                    slideId: activeSlide.slideId,
                    elementId: el.elementId
                  })
                  const selected = selectedElementId === el.elementId
                  const proposedText = pendingOpsForSlide.get(el.elementId)
                  const box: Box = drag?.elementId === el.elementId ? drag.current : el
                  const isEditing = editing?.elementId === el.elementId

                  return (
                    <div
                      key={el.elementId}
                      onPointerDown={(e) => {
                        if (!isEditing) startDrag(e, el, 'move')
                      }}
                      onClick={(e) => {
                        e.stopPropagation()
                        // AI 选区只在 Shift+单击时切换，单击保持本地编辑选中
                        if (e.shiftKey) toggleElementSelection(el)
                      }}
                      onDoubleClick={(e) => {
                        e.stopPropagation()
                        if (el.kind !== 'text') return
                        setSelectedElementId(el.elementId)
                        setEditing({ elementId: el.elementId, text: el.text })
                      }}
                      onContextMenu={(e) => {
                        e.preventDefault()
                        e.stopPropagation()
                        setSelectedElementId(el.elementId)
                        setMenu({ elementId: el.elementId, x: e.clientX, y: e.clientY })
                      }}
                      title={`${el.name} — 双击改字 / 拖动移动 / Shift+单击加入 AI 选区 / 右键更多`}
                      style={{
                        left: `${box.xPct}%`,
                        top: `${box.yPct}%`,
                        width: `${box.wPct}%`,
                        height: `${box.hPct}%`,
                        ...pptFillStyle({
                          hex: el.fillHex,
                          gradient: el.fillGradient,
                          imageDataUrl: el.fillImageDataUrl
                        }),
                        borderColor: el.strokeHex || undefined,
                        borderWidth: el.strokeHex ? 1 : undefined,
                        borderStyle: el.strokeHex ? 'solid' : undefined,
                        touchAction: 'none',
                        // 组合被旋转时子元素继承旋转角；不套这层，旋转过的元素会显示成歪的正框
                        ...(el.rotationDeg
                          ? { transform: `rotate(${el.rotationDeg}deg)`, transformOrigin: 'center' }
                          : {})
                      }}
                      className={clsx(
                        'absolute overflow-hidden cursor-move transition-shadow p-1',
                        selected
                          ? 'ring-2 ring-brand bg-brand-soft/20 z-30'
                          : aiSelected
                            ? 'ring-2 ring-sky-500 bg-sky-50/20 z-20'
                            : proposedText
                              ? 'ring-2 ring-amber-500 bg-amber-50/30 z-20'
                              : 'hover:ring-1 hover:ring-brand/60 z-10'
                      )}
                    >
                      {isEditing && editing ? (
                        <textarea
                          autoFocus
                          value={editing.text}
                          onChange={(e) =>
                            setEditing({ elementId: editing.elementId, text: e.target.value })
                          }
                          onBlur={() => void commitEdit()}
                          onKeyDown={(e) => {
                            if (e.key === 'Escape') {
                              e.preventDefault()
                              setEditing(null)
                            } else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                              e.preventDefault()
                              void commitEdit()
                            }
                          }}
                          className="absolute inset-0 w-full h-full resize-none bg-white/95 text-ink p-1 outline-none border border-brand rounded-sm"
                          style={{ fontSize: `${previewFontPx(firstRun?.fontSizePt)}px` }}
                        />
                      ) : el.kind === 'image' && el.imageDataUrl ? (
                        <img
                          src={el.imageDataUrl}
                          alt={el.name}
                          draggable={false}
                          className="w-full h-full object-contain pointer-events-none"
                        />
                      ) : el.kind === 'chart' && el.chart ? (
                        <PptChartView chart={el.chart} />
                      ) : el.kind === 'diagram' ? (
                        <div className="w-full h-full overflow-hidden text-[9px] leading-tight text-black/80 pointer-events-none">
                          {(el.diagramItems ?? []).map((item, i) => (
                            <div key={i} className="truncate">
                              • {item}
                            </div>
                          ))}
                        </div>
                      ) : el.kind === 'table' && el.tableRows ? (
                        <table className="w-full h-full border-collapse text-[9px] bg-surface/90 pointer-events-none">
                          <tbody>
                            {el.tableRows.slice(0, 8).map((r, ri) => (
                              <tr
                                key={ri}
                                className={ri === 0 ? 'bg-surface-hover font-semibold' : 'border-t border-line'}
                              >
                                {r.slice(0, 6).map((c, ci) => (
                                  <td key={ci} className="px-1 py-0.5 border-r border-line truncate">
                                    {c}
                                  </td>
                                ))}
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      ) : (
                        <div className="w-full h-full overflow-hidden pointer-events-none">
                          {proposedText ? (
                            <div className="text-xs leading-snug text-amber-950 font-medium whitespace-pre-wrap">
                              <span className="inline-block px-1 rounded bg-amber-200 text-[9px] mr-1">
                                提案
                              </span>
                              {proposedText}
                            </div>
                          ) : (
                            el.paragraphs.map((p, pi) => (
                              <div
                                key={pi}
                                style={{ textAlign: p.align ?? 'left' }}
                                className="leading-snug break-words"
                              >
                                {p.runs.map((run, ri) => (
                                  <span
                                    key={ri}
                                    style={{
                                      fontSize: `${previewFontPx(run.fontSizePt)}px`,
                                      color: run.colorHex || '#18181b',
                                      fontWeight: run.bold ? 700 : 400
                                    }}
                                  >
                                    {run.text}
                                  </span>
                                ))}
                              </div>
                            ))
                          )}
                        </div>
                      )}
                      {selected && !isEditing && el.kind !== 'table' && (
                        <div
                          onPointerDown={(e) => startDrag(e, el, 'resize')}
                          className="absolute right-1 bottom-1 w-3 h-3 rounded-sm bg-brand cursor-nwse-resize z-40"
                          title="拖动缩放"
                        />
                      )}
                    </div>
                  )
                })}
              </div>

              {activeSlide.noteText && (
                <div className="w-full rounded-lg bg-surface border border-line px-3 py-2 text-xs text-muted-ink">
                  <span className="font-semibold text-secondary-ink">演讲者备注：</span>
                  {activeSlide.noteText}
                </div>
              )}
            </>
          )}
        </div>
      </div>

      {menu && activeSlide && (
        <div
          className="fixed z-50 min-w-[120px] rounded-lg border border-line bg-surface shadow-lg py-1 text-xs"
          style={{ left: menu.x, top: menu.y }}
          onMouseLeave={() => setMenu(null)}
        >
          {activeSlide.elements.find((el) => el.elementId === menu.elementId)?.kind === 'image' && (
            <button
              type="button"
              onClick={() => {
                void replaceImage(menu.elementId)
                setMenu(null)
              }}
              className="w-full text-left px-3 py-1.5 hover:bg-surface-hover cursor-pointer"
            >
              换图
            </button>
          )}
          {[
            ['置顶', 'front'],
            ['置底', 'back']
          ].map(([label, direction]) => (
            <button
              key={direction}
              type="button"
              onClick={() => {
                void applyOps([
                  {
                    op: 'reorder',
                    slideId: activeSlide.slideId,
                    elementId: menu.elementId,
                    direction: direction as 'front' | 'back'
                  }
                ])
                setMenu(null)
              }}
              className="w-full text-left px-3 py-1.5 hover:bg-surface-hover cursor-pointer"
            >
              {label}
            </button>
          ))}
          <button
            type="button"
            onClick={() => {
              void applyOps([
                {
                  op: 'delete_element',
                  slideId: activeSlide.slideId,
                  elementId: menu.elementId
                }
              ])
              setMenu(null)
            }}
            className="w-full text-left px-3 py-1.5 text-rose-600 hover:bg-rose-50 cursor-pointer"
          >
            删除元素
          </button>
        </div>
      )}

      {/* AI 局改提案确认条 */}
      {pendingProposal && normPath(pendingProposal.pptPath) === normPath(filePath) && (
        <div className="flex items-center justify-between gap-2 px-3 py-1.5 rounded-xl bg-amber-50 border border-amber-200 text-xs shrink-0">
          <div className="flex items-center gap-1.5 min-w-0">
            <Sparkles className="w-3.5 h-3.5 text-amber-600 shrink-0" />
            <span className="font-medium text-amber-900 truncate">
              AI 局改提案待确认 ({pendingProposal.operations.length} 处改动)
            </span>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              disabled={resolving}
              onClick={() => {
                setResolving(true)
                // 接受提案在主进程 bump 了 revision：必须同步，否则下一次手动编辑必报 stale
                void onResolveProposal(filePath, true)
                  .then((res) => {
                    // 应用失败（如磁盘只读、文件被占用）必须用户可见，不能静默吞掉
                    if (res && res.ok === false) setError(res.error || 'AI 提案应用失败')
                    if (res && typeof res.revision === 'number') revisionRef.current = res.revision
                    if (res && typeof res.canUndo === 'boolean') setCanUndo(res.canUndo)
                    // 只有应用成功才触发重载：失败时重载 effect 会 setError(null)
                    // 把刚设置的报错清掉，用户永远看不到失败原因
                    if (res && res.ok !== false) setReloadNonce((n) => n + 1)
                  })
                  .catch((err: unknown) => {
                    setError(err instanceof Error ? err.message : String(err))
                  })
                  .finally(() => {
                    setResolving(false)
                  })
              }}
              className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-emerald-600 text-white text-xs hover:bg-emerald-700 cursor-pointer"
            >
              <Check className="w-3 h-3" />
              <span>接受</span>
            </button>
            <button
              type="button"
              disabled={resolving}
              onClick={() => {
                setResolving(true)
                void onResolveProposal(filePath, false).finally(() => setResolving(false))
              }}
              className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-surface border border-line-strong text-secondary-ink text-xs hover:bg-surface-hover cursor-pointer"
            >
              <X className="w-3 h-3" />
              <span>拒绝</span>
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
