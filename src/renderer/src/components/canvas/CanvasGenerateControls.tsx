import React from 'react'
import type { AgentAttachment } from '@shared/protocol'
import { TemplatePickerButton, useTemplateChannelBinding } from '../PromptTemplatePicker'
import { RenderParamsButton } from '../RenderParamsPanel'
import { composeRenderParams, countRenderSelection, emptyRenderSelection } from '../../renderParams'
import type { CanvasNode } from './canvasModel'
import { channelRefCapacity, imageChannelsOf } from '@shared/imageChannels'
import { useWorkspaceStore } from '../../store/useWorkspaceStore'

/**
 * generate 节点的参数控制行（模版 / 渲染器 / 全景 / 画幅 / 张数）。
 * 自 CanvasActionNodes.tsx 外移，守住该文件 800 行冻结线；行为与原地内联一致。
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
  return (
    <div
      className="shrink-0 px-2.5 py-1.5 border-t border-line flex items-center gap-1.5 flex-wrap"
      onPointerDown={(event) => event.stopPropagation()}
    >
      <TemplatePickerButton
        label="模版"
        onPick={(t) => {
          updateNodeData(node.id, { prompt: t.prompt, templateName: t.name })
          void bindChannel(t).then(setToolNotice)
        }}
      />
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
      <select
        value={node.imageSize ?? ''}
        onChange={(e) => updateNodeData(node.id, { imageSize: e.target.value || undefined })}
        className="px-1.5 py-1 rounded-chip border border-line bg-surface text-xs text-secondary-ink outline-none cursor-pointer"
        title="单次画幅：运行时会作为 size 传给 generate_image（渠道支持为准）"
      >
        <option value="">渠道默认画幅</option>
        <option value="1024x1024">1:1 方图</option>
        <option value="1536x1024">3:2 横图</option>
        <option value="1024x1536">2:3 竖图</option>
        <option value="2048x1024">全景 2:1</option>
      </select>
      <select
        value={String(node.imageBatch ?? 1)}
        onChange={(e) => updateNodeData(node.id, { imageBatch: Number(e.target.value) })}
        className="px-1.5 py-1 rounded-chip border border-line bg-surface text-xs text-secondary-ink outline-none cursor-pointer"
        title="出图张数：运行时会作为 batch 传给 generate_image"
      >
        {[1, 2, 3, 4].map((n) => (
          <option key={n} value={n}>
            {n} 张
          </option>
        ))}
      </select>
      {channels.length > 1 && (
        <select
          value={node.imageChannelId ?? ''}
          onChange={(e) => updateNodeData(node.id, { imageChannelId: e.target.value || undefined })}
          className="px-1.5 py-1 rounded-chip border border-line bg-surface text-xs text-secondary-ink outline-none cursor-pointer max-w-[12rem]"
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
      )}
      {node.renderSelection && countRenderSelection(node.renderSelection) > 0 && (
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
      {toolNotice && <span className="text-[11px] text-brand-deep truncate">{toolNotice}</span>}
    </div>
  )
}
