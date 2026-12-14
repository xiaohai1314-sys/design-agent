import React from 'react'
import {
  AlignCenter,
  AlignJustify,
  AlignLeft,
  AlignRight,
  Bold,
  CheckSquare,
  ImagePlus,
  LoaderCircle,
  Redo2,
  Type,
  Undo2
} from 'lucide-react'
import clsx from 'clsx'
import type { PptDeckModel, PptElementModel, PptParagraphRun } from '@shared/pptParser'
import type {
  PptAlign,
  PptOperation,
  PptReference,
  PptWorkbenchSelection
} from '@shared/protocol'
import { normPath } from './pptWorkbenchUtils'

interface PptWorkbenchTopBarProps {
  deck: PptDeckModel
  activeSlide: PptDeckModel['slides'][number] | null
  selection: PptWorkbenchSelection | null
  filePath: string
  isTemplate?: boolean
  savedAsPath: string | null
  saveTemplateCopy: () => Promise<void>
  selectWholeSlide: () => void
  isSelectedRef: (ref: PptReference) => boolean
  busy: boolean
  error: string | null
  undo: () => Promise<void>
  redo: () => Promise<void>
  canUndo: boolean
  canRedo: boolean
  insertText: () => void
  insertImage: () => Promise<void>
  bgDraft: string
  setBgDraft: React.Dispatch<React.SetStateAction<string>>
  applyBackground: () => void
  selectedEl: PptElementModel | null
  fontDraft: string
  setFontDraft: React.Dispatch<React.SetStateAction<string>>
  applyStyle: (patch: Partial<PptOperation>) => void
  firstRun: PptParagraphRun | undefined
  firstAlign: PptAlign | undefined
  colorDraft: string
  setColorDraft: React.Dispatch<React.SetStateAction<string>>
}

export const PptWorkbenchTopBar: React.FC<PptWorkbenchTopBarProps> = ({
  deck,
  activeSlide,
  selection,
  filePath,
  isTemplate,
  savedAsPath,
  saveTemplateCopy,
  selectWholeSlide,
  isSelectedRef,
  busy,
  error,
  undo,
  redo,
  canUndo,
  canRedo,
  insertText,
  insertImage,
  bgDraft,
  setBgDraft,
  applyBackground,
  selectedEl,
  fontDraft,
  setFontDraft,
  applyStyle,
  firstRun,
  firstAlign,
  colorDraft,
  setColorDraft
}) => (
  <>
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
  </>
)
