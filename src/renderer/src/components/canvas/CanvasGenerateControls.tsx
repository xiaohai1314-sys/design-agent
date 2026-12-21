import React from 'react'
import type { AgentAttachment } from '@shared/protocol'
import {
  ANGLE_PRESETS,
  BLEND_MODES,
  CHANNEL_TRANSFER_MODES,
  GENERATE_MODE_LIST,
  PLAN_PALETTES,
  STYLE_PRESETS,
  clampBlendOpacity,
  clampChannelStrength,
  clampStoryboardShots,
  generateModeMeta,
  normalizeAngles,
  normalizeBlendMode,
  normalizeChannelMode,
  normalizeGenerateMode,
  type GenerateMode
} from '@shared/imageTaskPresets'
import { TemplatePickerButton, useTemplateChannelBinding } from '../PromptTemplatePicker'
import { RenderParamsButton } from '../RenderParamsPanel'
import { composeRenderParams, countRenderSelection, emptyRenderSelection } from '../../renderParams'
import type { CanvasNode } from './canvasModel'
import { channelRefCapacity, imageChannelsOf } from '@shared/imageChannels'
import { useWorkspaceStore } from '../../store/useWorkspaceStore'

const selectCls =
  'px-1.5 py-1 rounded-chip border border-line bg-surface text-xs text-secondary-ink outline-none cursor-pointer'

/**
 * generate 节点的参数控制行（模版 / 渲染器 / 全景 / 画幅 / 张数 / 渠道 / 生成模式）。
 * 第二批生成模式（高清放大 / 图层分解 / 风格迁移 / 多角度 / 分镜拼图）按模式显示各自的参数，
 * 普通生图模式保持原有控件不变。自 CanvasActionNodes.tsx 外移，守住该文件 800 行冻结线。
 */
export const CanvasGenerateControls: React.FC<{
  node: CanvasNode
  refImages?: AgentAttachment[]
  updateNodeData: (id: string, patch: Partial<CanvasNode>) => void
  toolNotice: string | null
  setToolNotice: (v: string | null) => void
}> = ({ node, refImages, updateNodeData, toolNotice, setToolNotice }) => {
  const bindChannel = useTemplateChannelBinding()
  const imageGen = useWorkspaceStore((s) => s.modelSettings?.imageGen)
  const channels = imageGen?.enabled ? imageChannelsOf(imageGen).filter((c) => c.enabled) : []
  // 多参考图时才提示渠道能力：单图节点标注「≤N 张」纯属噪声
  const multiRef = (refImages?.length ?? 0) >= 2
  const mode = normalizeGenerateMode(node.generateMode)
  const meta = generateModeMeta(mode)
  const isImage = mode === 'image'
  // 多参考图模式的事前能力预警：生效渠道吃不下 2 张时（即使只配了 1 个渠道、下拉被隐藏）也直接提示
  const effectiveChannel = channels.find((c) => c.id === node.imageChannelId) ?? channels[0]
  const needsTwoRefs =
    ((mode === 'fusion' || mode === 'styleTransfer') && (refImages?.length ?? 0) >= 2) ||
    (mode === 'furnitureThreeView' &&
      (refImages?.length ?? 0) >= 1 &&
      node.threeViewConsistent !== false)
  const refCapacityWarn =
    needsTwoRefs && effectiveChannel !== undefined && channelRefCapacity(effectiveChannel) < 2

  const modeSelect = (
    <select
      value={mode}
      onChange={(e) => {
        const next = e.target.value as GenerateMode
        const nextMeta = generateModeMeta(next)
        const isDefaultTitle =
          !node.title || GENERATE_MODE_LIST.some((m) => m.title === node.title)
        updateNodeData(node.id, {
          generateMode: next,
          ...(isDefaultTitle ? { title: nextMeta.title } : {}),
          ...(next === 'upscale' ? { upscaleFactor: node.upscaleFactor ?? 2, upscaleSharpen: node.upscaleSharpen ?? true } : {}),
          ...(next === 'multiAngle' ? { angles: normalizeAngles(node.angles) } : {}),
          ...(next === 'storyboard'
            ? { storyboardShots: clampStoryboardShots(node.storyboardShots), storyboardCollage: node.storyboardCollage ?? true }
            : {}),
          ...(next === 'blend'
            ? { blendMode: normalizeBlendMode(node.blendMode), blendOpacity: clampBlendOpacity(node.blendOpacity) }
            : {}),
          ...(next === 'channelTransfer'
            ? { channelMode: normalizeChannelMode(node.channelMode), channelStrength: clampChannelStrength(node.channelStrength) }
            : {}),
          ...(next === 'furnitureThreeView'
            ? { threeViewConsistent: node.threeViewConsistent ?? true }
            : {})
        })
      }}
      className={selectCls}
      title={meta.hint}
    >
      {GENERATE_MODE_LIST.map((m) => (
        <option key={m.id} value={m.id}>
          {m.label}
        </option>
      ))}
    </select>
  )

  const channelSelect =
    mode !== 'upscale' && mode !== 'blend' && mode !== 'channelTransfer' && channels.length > 1 ? (
      <select
        value={node.imageChannelId ?? ''}
        onChange={(e) => updateNodeData(node.id, { imageChannelId: e.target.value || undefined })}
        className={`${selectCls} max-w-[12rem]`}
        title={
          multiRef
            ? '节点单次渠道：本节点运行时置顶该渠道；「≤N 张」是该渠道单次最多能接收的参考图数量，接不下的参考图会被裁掉'
            : '节点单次渠道：本节点运行时置顶该渠道，失败仍按降级链兜底'
        }
      >
        <option value="">主渠道</option>
        {channels.map((c) => (
          <option key={c.id} value={c.id}>
            {c.name || c.model || c.id}
            {multiRef ? `（≤${channelRefCapacity(c)} 张）` : ''}
          </option>
        ))}
      </select>
    ) : null

  const sizeSelect = (
    <select
      value={node.imageSize ?? ''}
      onChange={(e) => updateNodeData(node.id, { imageSize: e.target.value || undefined })}
      className={selectCls}
      title="单次画幅：运行时会作为 size 传给生图渠道（渠道支持为准）"
    >
      <option value="">渠道默认画幅</option>
      <option value="1024x1024">1:1 方图</option>
      <option value="1536x1024">3:2 横图</option>
      <option value="1024x1536">2:3 竖图</option>
      <option value="2048x1024">全景 2:1</option>
    </select>
  )

  return (
    <div
      className="shrink-0 px-2.5 py-1.5 border-t border-line flex items-center gap-1.5 flex-wrap"
      onPointerDown={(event) => event.stopPropagation()}
    >
      {modeSelect}
      {(isImage || mode === 'styleTransfer' || mode === 'storyboard' || mode === 'quickRender') && (
        <TemplatePickerButton
          label="模版"
          onPick={(t) => {
            updateNodeData(node.id, { prompt: t.prompt, templateName: t.name })
            void bindChannel(t).then(setToolNotice)
          }}
        />
      )}
      {isImage && (
        <>
          <RenderParamsButton
            label="渲染器"
            selection={node.renderSelection ?? emptyRenderSelection()}
            onConfirm={(sel) => updateNodeData(node.id, { renderSelection: sel })}
            refImages={(refImages ?? [])
              .filter((a) => a.kind === 'image')
              .map((a) => ({ path: a.path, name: a.name }))}
          />
          <button
            type="button"
            onClick={() => updateNodeData(node.id, { panorama: !node.panorama })}
            className={`inline-flex items-center gap-1 px-2 py-1 rounded-chip border text-xs cursor-pointer ${
              node.panorama
                ? 'border-brand bg-brand-soft text-brand-deep'
                : 'border-line bg-surface text-secondary-ink hover:bg-surface-hover'
            }`}
            title="全景模式：附加等距圆柱投影 2:1 约束段，生成后可在结果图上打开全景预览"
          >
            全景{node.panorama ? ' · 开' : ''}
          </button>
          {sizeSelect}
          <select
            value={String(node.imageBatch ?? 1)}
            onChange={(e) => updateNodeData(node.id, { imageBatch: Number(e.target.value) })}
            className={selectCls}
            title="出图张数：运行时会作为 batch 传给 generate_image"
          >
            {[1, 2, 3, 4].map((n) => (
              <option key={n} value={n}>
                {n} 张
              </option>
            ))}
          </select>
          {channelSelect}
        </>
      )}
      {mode === 'upscale' && (
        <>
          <select
            value={String(node.upscaleFactor === 4 ? 4 : 2)}
            onChange={(e) => updateNodeData(node.id, { upscaleFactor: Number(e.target.value) })}
            className={selectCls}
            title="放大倍率（受 4096px 最大边限制）"
          >
            <option value="2">2× 放大</option>
            <option value="4">4× 放大</option>
          </select>
          <button
            type="button"
            onClick={() => updateNodeData(node.id, { upscaleSharpen: node.upscaleSharpen === false })}
            className={`inline-flex items-center gap-1 px-2 py-1 rounded-chip border text-xs cursor-pointer ${
              node.upscaleSharpen !== false
                ? 'border-brand bg-brand-soft text-brand-deep'
                : 'border-line bg-surface text-secondary-ink hover:bg-surface-hover'
            }`}
            title="放大后做轻度 USM 锐化，补偿边缘发软（不改变画面内容）"
          >
            锐化增强{node.upscaleSharpen !== false ? ' · 开' : ''}
          </button>
          <span className="text-[11px] text-muted-ink">本地 Lanczos 放大，不调用生图渠道</span>
        </>
      )}
      {mode === 'layerSplit' && (
        <>
          <span className="text-[11px] text-muted-ink">拆分为「主体层 + 背景层」两张图</span>
          {sizeSelect}
          {channelSelect}
        </>
      )}
      {mode === 'styleTransfer' && (
        <>
          <select
            value={node.stylePreset ?? ''}
            onChange={(e) => updateNodeData(node.id, { stylePreset: e.target.value || undefined })}
            className={selectCls}
            title="灯光/风格预设；连入两张图时第 2 张作为风格参考（风格复刻），无需预设"
          >
            <option value="">自定义 / 风格复刻</option>
            <optgroup label="灯光时段">
              {STYLE_PRESETS.filter((p) => p.group === 'lighting').map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </optgroup>
            <optgroup label="设计风格">
              {STYLE_PRESETS.filter((p) => p.group === 'style').map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </optgroup>
          </select>
          {sizeSelect}
          {channelSelect}
        </>
      )}
      {mode === 'multiAngle' && (
        <>
          <div className="flex items-center gap-1 flex-wrap">
            {ANGLE_PRESETS.map((a) => {
              const selected = normalizeAngles(node.angles).includes(a.id)
              return (
                <button
                  key={a.id}
                  type="button"
                  onClick={() => {
                    const current = normalizeAngles(node.angles)
                    const next = selected
                      ? current.filter((id) => id !== a.id)
                      : [...current, a.id]
                    if (next.length === 0) return
                    updateNodeData(node.id, { angles: next })
                  }}
                  className={`inline-flex items-center px-1.5 py-0.5 rounded-chip border text-[11px] cursor-pointer ${
                    selected
                      ? 'border-brand bg-brand-soft text-brand-deep'
                      : 'border-line bg-surface text-secondary-ink hover:bg-surface-hover'
                  }`}
                  title={a.prompt}
                >
                  {a.label}
                </button>
              )
            })}
          </div>
          {sizeSelect}
          {channelSelect}
        </>
      )}
      {mode === 'storyboard' && (
        <>
          <select
            value={String(clampStoryboardShots(node.storyboardShots))}
            onChange={(e) => updateNodeData(node.id, { storyboardShots: Number(e.target.value) })}
            className={selectCls}
            title="分镜格数（1-6）"
          >
            {[1, 2, 3, 4, 5, 6].map((n) => (
              <option key={n} value={n}>
                {n} 格分镜
              </option>
            ))}
          </select>
          <button
            type="button"
            onClick={() => updateNodeData(node.id, { storyboardCollage: node.storyboardCollage === false })}
            className={`inline-flex items-center gap-1 px-2 py-1 rounded-chip border text-xs cursor-pointer ${
              node.storyboardCollage !== false
                ? 'border-brand bg-brand-soft text-brand-deep'
                : 'border-line bg-surface text-secondary-ink hover:bg-surface-hover'
            }`}
            title="生成后把各格分镜自动拼成一张网格图"
          >
            自动拼图{node.storyboardCollage !== false ? ' · 开' : ''}
          </button>
          {sizeSelect}
          {channelSelect}
        </>
      )}
      {mode === 'blend' && (
        <>
          <select
            value={normalizeBlendMode(node.blendMode)}
            onChange={(e) => updateNodeData(node.id, { blendMode: normalizeBlendMode(e.target.value) })}
            className={selectCls}
            title="叠加混合模式：第 1 张为底图，后续图片按该模式叠加"
          >
            {BLEND_MODES.map((m) => (
              <option key={m.id} value={m.id}>
                {m.label}
              </option>
            ))}
          </select>
          <label
            className="inline-flex items-center gap-1.5 text-[11px] text-secondary-ink"
            title="上层图片的不透明度（0-100%）"
          >
            不透明度
            <input
              type="range"
              min={0}
              max={100}
              step={5}
              value={clampBlendOpacity(node.blendOpacity)}
              onChange={(e) => updateNodeData(node.id, { blendOpacity: Number(e.target.value) })}
              className="w-20 accent-brand"
            />
            <span className="w-8 tabular-nums">{clampBlendOpacity(node.blendOpacity)}%</span>
          </label>
          <span className="text-[11px] text-muted-ink">本地像素混合，不调用生图渠道</span>
        </>
      )}
      {mode === 'channelTransfer' && (
        <>
          <select
            value={normalizeChannelMode(node.channelMode)}
            onChange={(e) =>
              updateNodeData(node.id, { channelMode: normalizeChannelMode(e.target.value) })
            }
            className={selectCls}
            title="通道迁移模式"
          >
            {CHANNEL_TRANSFER_MODES.map((m) => (
              <option key={m.id} value={m.id} title={m.hint}>
                {m.label}
              </option>
            ))}
          </select>
          <label
            className="inline-flex items-center gap-1.5 text-[11px] text-secondary-ink"
            title="通道迁移强度（0-100%）"
          >
            强度
            <input
              type="range"
              min={0}
              max={100}
              step={5}
              value={clampChannelStrength(node.channelStrength)}
              onChange={(e) => updateNodeData(node.id, { channelStrength: Number(e.target.value) })}
              className="w-20 accent-brand"
            />
            <span className="w-8 tabular-nums">{clampChannelStrength(node.channelStrength)}%</span>
          </label>
          <span
            className="text-[11px] text-muted-ink"
            title="适用同机位对齐图（如白模+效果图 / 日景+夜景）；跨构图请选「全局色调匹配」"
          >
            第 1 张底图 + 第 2 张通道源，本地像素处理（同机位对齐图最佳）
          </span>
        </>
      )}
      {mode === 'planColorize' && (
        <>
          <select
            value={node.planPalette ?? ''}
            onChange={(e) => updateNodeData(node.id, { planPalette: e.target.value || undefined })}
            className={selectCls}
            title="平面填色配色方案"
          >
            <option value="">自动配色</option>
            {PLAN_PALETTES.map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </select>
          {sizeSelect}
          {channelSelect}
        </>
      )}
      {mode === 'quickRender' && (
        <>
          <select
            value={node.stylePreset ?? ''}
            onChange={(e) => updateNodeData(node.id, { stylePreset: e.target.value || undefined })}
            className={selectCls}
            title="灯光 / 风格预设（可选，默认写实风格）"
          >
            <option value="">默认写实风格</option>
            <optgroup label="灯光时段">
              {STYLE_PRESETS.filter((p) => p.group === 'lighting').map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </optgroup>
            <optgroup label="设计风格">
              {STYLE_PRESETS.filter((p) => p.group === 'style').map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </optgroup>
          </select>
          {sizeSelect}
          {channelSelect}
        </>
      )}
      {mode === 'furnitureThreeView' && (
        <>
          <button
            type="button"
            onClick={() =>
              updateNodeData(node.id, { threeViewConsistent: node.threeViewConsistent === false })
            }
            className={`inline-flex items-center gap-1 px-2 py-1 rounded-chip border text-xs cursor-pointer ${
              node.threeViewConsistent !== false
                ? 'border-brand bg-brand-soft text-brand-deep'
                : 'border-line bg-surface text-secondary-ink hover:bg-surface-hover'
            }`}
            title="先生成正视图，再把原图与正视图一起传入侧视与俯视，提升三视图比例与材质一致性（单参考图渠道自动回落单图）"
          >
            高一致两步{node.threeViewConsistent !== false ? ' · 开' : ''}
          </button>
          {sizeSelect}
          {channelSelect}
        </>
      )}
      {(mode === 'fusion' || mode === 'modelPurify') && (
        <>
          <span className="text-[11px] text-muted-ink">
            {mode === 'fusion'
              ? '连入 2 张及以上参考图，融合为一张新图'
              : '清理标注 / 文字 / 杂物，保留模型几何与视角'}
          </span>
          {sizeSelect}
          {channelSelect}
        </>
      )}
      {isImage && node.renderSelection && countRenderSelection(node.renderSelection) > 0 && (
        <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-chip bg-brand-soft text-brand-deep text-[11px] max-w-full">
          <span className="truncate" title={composeRenderParams(node.renderSelection)}>
            {composeRenderParams(node.renderSelection)}
          </span>
          <button
            type="button"
            onClick={() => updateNodeData(node.id, { renderSelection: undefined })}
            className="hover:text-ink cursor-pointer shrink-0"
            title="清空渲染参数"
          >
            ×
          </button>
        </span>
      )}
      {refCapacityWarn && (
        <span
          className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-chip border border-amber-300 dark:border-amber-700/60 bg-amber-50 dark:bg-amber-950/40 text-[11px] text-amber-800 dark:text-amber-200"
          title={
            mode === 'furnitureThreeView'
              ? '两步高一致会把原图与正视图一起送入侧/俯视；当前渠道仅支持 1 张参考图，侧/俯视将自动回落单图参考'
              : '当前渠道仅支持 1 张参考图，多图参考会被裁成 1 张（将自动回落单图）'
          }
        >
          当前渠道仅支持 1 张参考图，将自动回落单图
        </span>
      )}
      {toolNotice && <span className="text-[11px] text-brand-deep truncate">{toolNotice}</span>}
    </div>
  )
}
