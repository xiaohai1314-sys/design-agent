import React, { useEffect, useMemo, useRef, useState } from 'react'
import { Check, LoaderCircle, Sparkles, X } from 'lucide-react'
import { parsePptxDeck, type PptDeckModel, type PptElementModel } from '@shared/pptParser'
import type {
  PptOperation,
  PptProposal,
  PptReference,
  PptWorkbenchSelection
} from '@shared/protocol'
import type { Box, DragState } from './pptWorkbenchTypes'
import { normPath } from './pptWorkbenchUtils'
import { PptWorkbenchTopBar } from './PptWorkbenchTopBar'
import { PptSlideStage } from './PptSlideStage'

function decodeBase64ToUint8(b64: string): Uint8Array {
  const bin = atob(b64)
  const arr = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i)
  return arr
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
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
      <PptWorkbenchTopBar
        deck={deck}
        activeSlide={activeSlide}
        selection={selection}
        filePath={filePath}
        isTemplate={isTemplate}
        savedAsPath={savedAsPath}
        saveTemplateCopy={saveTemplateCopy}
        selectWholeSlide={selectWholeSlide}
        isSelectedRef={isSelectedRef}
        busy={busy}
        error={error}
        undo={undo}
        redo={redo}
        canUndo={canUndo}
        canRedo={canRedo}
        insertText={insertText}
        insertImage={insertImage}
        bgDraft={bgDraft}
        setBgDraft={setBgDraft}
        applyBackground={applyBackground}
        selectedEl={selectedEl}
        fontDraft={fontDraft}
        setFontDraft={setFontDraft}
        applyStyle={applyStyle}
        firstRun={firstRun}
        firstAlign={firstAlign}
        colorDraft={colorDraft}
        setColorDraft={setColorDraft}
      />

      {/* 主体：左侧缩略目录 + 中间等比画布 */}
      <PptSlideStage
        deck={deck}
        activeSlide={activeSlide}
        setActiveSlideId={setActiveSlideId}
        pendingProposal={pendingProposal}
        moveSlideTo={moveSlideTo}
        deleteSlide={deleteSlide}
        addSlide={addSlide}
        slideCanvasRef={slideCanvasRef}
        setSelectedElementId={setSelectedElementId}
        isSelectedRef={isSelectedRef}
        selectedElementId={selectedElementId}
        pendingOpsForSlide={pendingOpsForSlide}
        drag={drag}
        editing={editing}
        setEditing={setEditing}
        startDrag={startDrag}
        toggleElementSelection={toggleElementSelection}
        setMenu={setMenu}
        commitEdit={commitEdit}
        firstRun={firstRun}
        applyOps={applyOps}
      />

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
