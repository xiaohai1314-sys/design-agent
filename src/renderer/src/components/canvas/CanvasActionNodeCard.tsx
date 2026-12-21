import React, { useState } from 'react'
import {
  ArrowLeftRight,
  Blend,
  Box,
  Boxes,
  Clapperboard,
  Combine,
  Eraser,
  Film,
  Layers,
  Maximize2,
  Orbit,
  PaintBucket,
  Palette,
  Play,
  Sparkles,
  Zap
} from 'lucide-react'
import type { AgentAttachment } from '@shared/protocol'
import { generateModeMeta, normalizeGenerateMode } from '@shared/imageTaskPresets'
import { CanvasGenerateControls } from './CanvasGenerateControls'
import { refRoleLabels } from './canvasRefOrder'
import type { CanvasNode } from './canvasModel'

/** generate / agent 节点卡片：头部（类型+标题）+ 文本域 + 底部（参考图计数 + 运行按钮） */
export const CanvasActionNodeCard: React.FC<{
  node: CanvasNode
  refCount: number
  /** 连入本节点的参考图附件（识别参数用；用户自己连入的图片） */
  refImages?: AgentAttachment[]
  updateNodeData: (id: string, patch: Partial<CanvasNode>) => void
  onRunNode: (node: CanvasNode) => void
  pushHistory: () => void
  /** 互换前两张连入参考图的顺序（底图 ↔ 参考 / 通道源） */
  onSwapIncomingRefs?: (nodeId: string) => void
}> = ({ node, refCount, refImages, updateNodeData, onRunNode, pushHistory, onSwapIncomingRefs }) => {
  const isGenerate = node.type === 'generate'
  const isVideo = node.type === 'videoGen'
  const mode = isGenerate ? normalizeGenerateMode(node.generateMode) : 'image'
  const modeMeta = generateModeMeta(mode)
  const isPromptless =
    isGenerate && (mode === 'upscale' || mode === 'blend' || mode === 'channelTransfer')
  const [toolNotice, setToolNotice] = useState<string | null>(null)
  const ModeIcon =
    mode === 'upscale'
      ? Maximize2
      : mode === 'layerSplit'
        ? Layers
        : mode === 'styleTransfer'
          ? Palette
          : mode === 'multiAngle'
            ? Orbit
            : mode === 'storyboard'
              ? Film
              : mode === 'fusion'
                ? Combine
                : mode === 'blend'
                  ? Blend
                  : mode === 'channelTransfer'
                    ? ArrowLeftRight
                    : mode === 'modelPurify'
                      ? Eraser
                      : mode === 'quickRender'
                        ? Zap
                        : mode === 'planColorize'
                          ? PaintBucket
                          : mode === 'furnitureThreeView'
                            ? Boxes
                            : Sparkles
  const refText = isVideo
    ? refCount > 0
      ? node.videoBatch && refCount > 1
        ? `已连入 ${refCount} 张分镜图（每张各生成一段视频）`
        : `已连入 ${refCount} 张图（首张作首帧）`
      : '未连入首帧图（文生视频）'
    : isGenerate && mode !== 'image'
      ? mode === 'styleTransfer'
        ? refCount >= 2
          ? `已连入底图 + 风格参考（${refCount} 张）`
          : refCount === 1
            ? '已连入底图（可再连 1 张作风格参考）'
            : '未连入底图'
        : refCount > 0
          ? `已连入 ${refCount} 张${modeMeta.refHint}`
          : `未连入${modeMeta.refHint}`
      : refCount > 0
        ? `已连入 ${refCount} 张参考图`
        : '未连入参考图'
  const refRoles = isGenerate ? refRoleLabels(mode, refImages?.length ?? 0) : []
  return (
    <div className="w-full h-full rounded-card border border-brand-border bg-surface flex flex-col overflow-hidden shadow-2xs">
      <div className="h-7 shrink-0 px-2.5 flex items-center gap-1.5 text-xs font-medium border-b border-line bg-brand-soft/50 text-brand-deep">
        {isGenerate ? (
          <ModeIcon className="w-3 h-3 shrink-0" />
        ) : isVideo ? (
          <Clapperboard className="w-3 h-3 shrink-0" />
        ) : (
          <Box className="w-3 h-3 shrink-0" />
        )}
        <span className="truncate">
          {node.title || (isGenerate ? modeMeta.title : isVideo ? '视频节点' : '建模节点')}
        </span>
      </div>
      {isPromptless ? (
        <div className="flex-1 px-2.5 py-2 text-[11px] text-muted-ink leading-relaxed">
          {modeMeta.hint}
        </div>
      ) : isGenerate || isVideo ? (
        <>
          <textarea
            value={node.prompt ?? ''}
            readOnly={Boolean(node.locked)}
            onPointerDown={(event) => event.stopPropagation()}
            onFocus={() => pushHistory()}
            onChange={(event) => updateNodeData(node.id, { prompt: event.target.value })}
            placeholder={
              isVideo
                ? '写清画面内容与镜头运动；把一张图连到本节点左侧作首帧（图生视频）…'
                : modeMeta.placeholder
            }
            className="flex-1 resize-none bg-transparent outline-none text-xs text-ink p-2.5 leading-relaxed"
          />
          {isVideo && (
            <div
              className="shrink-0 px-2.5 pb-1 flex items-center gap-1.5 text-[11px] text-muted-ink"
              onPointerDown={(event) => event.stopPropagation()}
            >
              <button
                type="button"
                onClick={() => updateNodeData(node.id, { videoBatch: !node.videoBatch })}
                className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-chip border text-[11px] cursor-pointer ${
                  node.videoBatch
                    ? 'border-brand bg-brand-soft text-brand-deep'
                    : 'border-line bg-surface text-secondary-ink hover:bg-surface-hover'
                }`}
                title="批量分镜视频：连入多张分镜图时，每张图各作为首帧生成一段视频"
              >
                批量分镜（每张图一段）{node.videoBatch ? ' · 开' : ''}
              </button>
            </div>
          )}
        </>
      ) : (
        <>
          <textarea
            value={node.goal ?? ''}
            readOnly={Boolean(node.locked)}
            onPointerDown={(event) => event.stopPropagation()}
            onFocus={() => pushHistory()}
            onChange={(event) => updateNodeData(node.id, { goal: event.target.value })}
            placeholder="建模目标：造型、尺度、宿主（SketchUp / Blender）…"
            className="flex-1 resize-none bg-transparent outline-none text-xs text-ink p-2.5 leading-relaxed"
          />
          <div
            className="shrink-0 px-2.5 pb-1 flex items-center gap-1.5 text-[11px] text-muted-ink"
            onPointerDown={(event) => event.stopPropagation()}
          >
            <span>步数上限</span>
            <input
              type="number"
              min={1}
              max={200}
              value={node.maxSteps ?? 40}
              onFocus={() => pushHistory()}
              onChange={(event) => {
                const v = Math.max(1, Math.min(200, Math.floor(Number(event.target.value) || 40)))
                updateNodeData(node.id, { maxSteps: v })
              }}
              className="w-14 px-1.5 py-0.5 rounded-chip border border-line bg-surface text-xs text-ink outline-none"
            />
          </div>
        </>
      )}
      {isGenerate && (
        <CanvasGenerateControls
          node={node}
          refImages={refImages}
          updateNodeData={updateNodeData}
          toolNotice={toolNotice}
          setToolNotice={setToolNotice}
        />
      )}
      <div
        className="shrink-0 px-2.5 py-1.5 border-t border-line flex items-center justify-between gap-2"
        onPointerDown={(event) => event.stopPropagation()}
      >
        {refRoles.length >= 2 ? (
          <div className="min-w-0 flex items-center gap-1 flex-wrap" title={refText}>
            {refRoles.map((role, i) => (
              <span
                key={i}
                className="inline-flex items-center px-1 py-0.5 rounded-chip border border-line bg-surface text-[10px] text-secondary-ink whitespace-nowrap"
                title={refImages?.[i]?.name ?? refText}
              >
                图{i + 1}·{role}
              </span>
            ))}
            {onSwapIncomingRefs && (
              <button
                type="button"
                onClick={() => onSwapIncomingRefs(node.id)}
                className="inline-flex items-center gap-0.5 px-1 py-0.5 rounded-chip border border-line bg-surface text-[10px] text-secondary-ink hover:bg-surface-hover cursor-pointer"
                title="互换图1 与图2 的顺序（底图 ↔ 参考 / 通道源）"
              >
                <ArrowLeftRight className="w-3 h-3" />
                互换
              </button>
            )}
          </div>
        ) : (
          <span className="text-[11px] text-subtle-ink">{refText}</span>
        )}
        <button
          type="button"
          onClick={() => onRunNode(node)}
          className="shrink-0 inline-flex items-center gap-1 px-2.5 py-1 rounded-chip bg-brand text-white text-xs font-medium hover:bg-brand-hover transition-colors cursor-pointer"
        >
          <Play className="w-3 h-3" />
          运行
        </button>
      </div>
    </div>
  )
}
