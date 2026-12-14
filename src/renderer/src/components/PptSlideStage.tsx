import React from 'react'
import { ArrowDown, ArrowUp, Plus, Trash2 } from 'lucide-react'
import clsx from 'clsx'
import type { PptDeckModel, PptElementModel, PptParagraphRun } from '@shared/pptParser'
import type { PptOperation, PptProposal, PptReference } from '@shared/protocol'
import { pptFillStyle } from './pptFillStyle'
import { PptSlideMini } from './PptSlideMini'
import { PptChartView } from './PptChartView'
import { PptDiagramView } from './PptDiagramView'
import type { Box, DragState } from './pptWorkbenchTypes'

function previewFontPx(pt?: number): number {
  return Math.max(8, Math.min(40, (pt ?? 11) * 0.55))
}

interface PptSlideStageProps {
  deck: PptDeckModel
  activeSlide: PptDeckModel['slides'][number] | null
  setActiveSlideId: React.Dispatch<React.SetStateAction<string>>
  pendingProposal: PptProposal | null
  moveSlideTo: (slideId: string, toIndex: number) => Promise<void>
  deleteSlide: (slideId: string) => Promise<void>
  addSlide: () => Promise<void>
  slideCanvasRef: React.RefObject<HTMLDivElement | null>
  setSelectedElementId: React.Dispatch<React.SetStateAction<string | null>>
  isSelectedRef: (ref: PptReference) => boolean
  selectedElementId: string | null
  pendingOpsForSlide: Map<string, string>
  drag: DragState | null
  editing: { elementId: string; text: string } | null
  setEditing: React.Dispatch<React.SetStateAction<{ elementId: string; text: string } | null>>
  startDrag: (e: React.PointerEvent, el: PptElementModel, mode: 'move' | 'resize') => void
  toggleElementSelection: (el: PptElementModel) => void
  setMenu: React.Dispatch<React.SetStateAction<{ elementId: string; x: number; y: number } | null>>
  commitEdit: () => Promise<void>
  firstRun: PptParagraphRun | undefined
  applyOps: (ops: PptOperation[]) => Promise<boolean>
}

export const PptSlideStage: React.FC<PptSlideStageProps> = ({
  deck,
  activeSlide,
  setActiveSlideId,
  pendingProposal,
  moveSlideTo,
  deleteSlide,
  addSlide,
  slideCanvasRef,
  setSelectedElementId,
  isSelectedRef,
  selectedElementId,
  pendingOpsForSlide,
  drag,
  editing,
  setEditing,
  startDrag,
  toggleElementSelection,
  setMenu,
  commitEdit,
  firstRun,
  applyOps
}) => (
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
                        <PptDiagramView shapes={el.diagramShapes} items={el.diagramItems} />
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
)
