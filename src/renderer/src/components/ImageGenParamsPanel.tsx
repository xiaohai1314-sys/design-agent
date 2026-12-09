import React, { useRef, useState } from 'react'
import { SlidersHorizontal } from 'lucide-react'
import { AnchoredPopover } from './PromptTemplatePicker'
import { IMAGE_SIZE_OPTIONS, type ImageGenParamSelection } from '../imageGenParams'

/**
 * 对话生图「出图参数」按钮 + 面板：画幅 / 张数 / Seed / 负向词。
 * 参数以定界段托管在输入文本末尾（见 imageGenParams.ts），发送后智能体把它们
 * 传进 generate_image 的 size / batch / seed / negative_prompt 参数。
 */
export const ImageGenParamsButton: React.FC<{
  selection: ImageGenParamSelection
  onConfirm: (sel: ImageGenParamSelection) => void
  onClear: () => void
}> = ({ selection, onConfirm, onClear }) => {
  const btnRef = useRef<HTMLButtonElement>(null)
  const [anchor, setAnchor] = useState<DOMRect | null>(null)
  const activeCount = [
    selection.size,
    selection.count && selection.count > 1 ? selection.count : undefined,
    selection.seed,
    selection.negative?.trim() || undefined,
    selection.strength
  ].filter((v) => v !== undefined).length

  return (
    <>
      <button
        ref={btnRef}
        type="button"
        onClick={() => {
          if (btnRef.current) setAnchor(btnRef.current.getBoundingClientRect())
        }}
        className="inline-flex items-center gap-1 px-2 py-1 rounded-chip border border-line bg-surface text-xs text-muted-ink hover:text-ink hover:border-brand-border transition-colors cursor-pointer"
        title="出图参数：画幅 / 张数 / Seed / 负向词（发送时随提示词一并生效）"
      >
        <SlidersHorizontal className="w-3.5 h-3.5" />
        出图参数
        {activeCount > 0 && (
          <span className="px-1 rounded-full bg-brand text-white text-[10px] leading-4">{activeCount}</span>
        )}
      </button>
      {anchor && (
        <AnchoredPopover anchor={anchor} width={440} estHeight={340} onClose={() => setAnchor(null)}>
          <ImageGenParamsPanelBody
            initial={selection}
            onCancel={() => setAnchor(null)}
            onClear={() => {
              onClear()
              setAnchor(null)
            }}
            onConfirm={(sel) => {
              onConfirm(sel)
              setAnchor(null)
            }}
          />
        </AnchoredPopover>
      )}
    </>
  )
}

const ImageGenParamsPanelBody: React.FC<{
  initial: ImageGenParamSelection
  onCancel: () => void
  onClear: () => void
  onConfirm: (sel: ImageGenParamSelection) => void
}> = ({ initial, onCancel, onClear, onConfirm }) => {
  const [size, setSize] = useState(initial.size ?? '')
  const [count, setCount] = useState(initial.count ?? 1)
  const [seedText, setSeedText] = useState(initial.seed !== undefined ? String(initial.seed) : '')
  const [negative, setNegative] = useState(initial.negative ?? '')
  const [strength, setStrength] = useState<number | undefined>(initial.strength)

  const seed = (() => {
    const t = seedText.trim()
    if (!t) return undefined
    const n = Number(t)
    return Number.isFinite(n) ? Math.trunc(n) : undefined
  })()

  return (
    <div className="space-y-3">
      <div>
        <div className="text-xs font-medium text-secondary-ink mb-1.5">画幅</div>
        <div className="flex flex-wrap gap-1.5">
          {IMAGE_SIZE_OPTIONS.map((opt) => (
            <button
              key={opt.size}
              type="button"
              onClick={() => setSize(size === opt.size ? '' : opt.size)}
              className={`px-2 py-1 rounded-lg border text-xs cursor-pointer transition-colors ${
                size === opt.size
                  ? 'border-brand bg-brand-soft text-brand-deep font-medium'
                  : 'border-line bg-surface text-secondary-ink hover:border-brand-border'
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>
        <div className="text-[11px] text-subtle-ink mt-1">
          不选则用渠道默认尺寸；实际支持的尺寸以所选渠道为准。
        </div>
      </div>

      <div>
        <div className="text-xs font-medium text-secondary-ink mb-1.5">张数</div>
        <div className="flex gap-1.5">
          {[1, 2, 3, 4].map((n) => (
            <button
              key={n}
              type="button"
              onClick={() => setCount(n)}
              className={`w-9 py-1 rounded-lg border text-xs cursor-pointer transition-colors ${
                count === n
                  ? 'border-brand bg-brand-soft text-brand-deep font-medium'
                  : 'border-line bg-surface text-secondary-ink hover:border-brand-border'
              }`}
            >
              {n}
            </button>
          ))}
        </div>
        <div className="text-[11px] text-subtle-ink mt-1">对话式出图渠道通常只返回 1 张。</div>
      </div>

      <div className="flex gap-3">
        <label className="flex-1">
          <div className="text-xs font-medium text-secondary-ink mb-1.5">Seed（可选）</div>
          <input
            value={seedText}
            onChange={(e) => setSeedText(e.target.value.replace(/[^\d-]/g, ''))}
            placeholder="留空随机"
            className="w-full px-2 py-1.5 rounded-lg border border-line bg-surface text-xs text-ink outline-none focus:border-brand"
          />
        </label>
        <label className="flex-[2]">
          <div className="text-xs font-medium text-secondary-ink mb-1.5">负向词（可选）</div>
          <input
            value={negative}
            onChange={(e) => setNegative(e.target.value)}
            placeholder="如：模糊、变形、多余文字"
            className="w-full px-2 py-1.5 rounded-lg border border-line bg-surface text-xs text-ink outline-none focus:border-brand"
          />
        </label>
      </div>
      <div className="text-[11px] text-subtle-ink">
        Seed 与负向词仅部分渠道支持（如方舟 / DashScope）；不支持的渠道会忽略，接口报未知参数时自动重试。
      </div>

      <div>
        <div className="flex items-center justify-between mb-1.5">
          <div className="text-xs font-medium text-secondary-ink">重绘强度（图生图 / 局部修改）</div>
          {strength !== undefined && (
            <button
              type="button"
              onClick={() => setStrength(undefined)}
              className="text-[11px] text-muted-ink hover:text-ink cursor-pointer"
            >
              恢复默认
            </button>
          )}
        </div>
        <div className="flex items-center gap-2">
          <input
            type="range"
            min={0.1}
            max={1}
            step={0.05}
            value={strength ?? 0.65}
            onChange={(e) => setStrength(Number(e.target.value))}
            className="flex-1 accent-[#1F4E5F]"
          />
          <span className="w-10 text-right text-xs tabular-nums text-secondary-ink">
            {strength === undefined ? '默认' : `${Math.round(strength * 100)}%`}
          </span>
        </div>
        <div className="text-[11px] text-subtle-ink mt-1">
          越小越贴近原图；仅图生图 / 局部修改生效，文生图忽略。
        </div>
      </div>

      <div className="flex items-center justify-end gap-2 pt-1 border-t border-line">
        <button
          type="button"
          onClick={onClear}
          className="px-2.5 py-1 rounded-lg text-xs text-secondary-ink hover:bg-surface-hover cursor-pointer"
        >
          清除参数
        </button>
        <button
          type="button"
          onClick={onCancel}
          className="px-2.5 py-1 rounded-lg text-xs text-secondary-ink hover:bg-surface-hover cursor-pointer"
        >
          取消
        </button>
        <button
          type="button"
          onClick={() =>
            onConfirm({
              size: size || undefined,
              count,
              seed,
              negative: negative.trim() || undefined,
              strength
            })
          }
          className="px-3 py-1 rounded-lg bg-brand text-white text-xs font-medium hover:bg-brand-deep cursor-pointer"
        >
          确认
        </button>
      </div>
    </div>
  )
}
