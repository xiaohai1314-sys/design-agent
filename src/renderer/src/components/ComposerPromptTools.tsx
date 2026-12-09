import React, { useCallback, useState } from 'react'
import { Pipette, X } from 'lucide-react'
import type { AgentAttachment } from '@shared/protocol'
import { buildReusePlan, splitExistingRefs, type ImageRecipe } from '../imageRecipes'
import { RecipeHistoryButton, useRecipeChannelSwitch } from './ImageRecipeHistory'
import { RenderParamsButton } from './RenderParamsPanel'
import {
  applyRenderSegment,
  composeRenderParams,
  emptyRenderSelection,
  extractRenderSegment,
  stripRenderSegment,
  type RenderParamSelection
} from '../renderParams'
import {
  applyPanoramaSegment,
  hasPanoramaSegment,
  stripPanoramaSegment
} from '../panorama'
import { applyVideoSegment, hasVideoSegment, stripVideoSegment } from '../videoPrompt'
import {
  applyImageGenParams,
  extractImageGenParams,
  stripImageGenParams
} from '../imageGenParams'
import { ImageGenParamsButton } from './ImageGenParamsPanel'
import { imageChannelsOf, resolveImageChannels } from '@shared/imageChannels'
import { useWorkspaceStore } from '../store/useWorkspaceStore'

/**
 * 生图模式输入区的提示词工具行（渲染器入口 + 参数段芯片）。
 * 由 ComposerCard 在生图模式下挂载；提示词文本与附件仍走 ComposerCard 的既有 props，
 * 本组件不新增任何发送通道。渲染参数以定界段托管在文本末尾：
 * 与手写正文分开管理，确认=整段替换、芯片×=整段移除，发送时随正文一并发出。
 * 参考图识别用的是用户自己当场挂载的附件图片，运行时经既有任务通道发给视觉模型。
 *
 * 提示词模版入口已按「模版库交叠处理」撤下：模版库降级为 image-prompt-rewrite
 * 技能的词源（references/templates），对话侧出图统一走任务卡片 + 技能改写；
 * 模版填词抽屉仅保留在画布 generate 节点（CanvasActionNodes）。
 */
export const ComposerPromptTools: React.FC<{
  inputText: string
  setInputText: React.Dispatch<React.SetStateAction<string>>
  attachments: AgentAttachment[]
  /** 一键同款回填参考图用（App 的 appendAttachedFiles 经 ComposerCard 透传） */
  onAttachFiles?: (items: AgentAttachment[]) => void
}> = ({ inputText, setInputText, attachments, onAttachFiles }) => {
  const [lastSelection, setLastSelection] = useState<RenderParamSelection>(() =>
    emptyRenderSelection()
  )

  const segment = extractRenderSegment(inputText)

  const handleConfirmRenderParams = useCallback(
    (sel: RenderParamSelection) => {
      setLastSelection(sel)
      setInputText((prev) => applyRenderSegment(prev, composeRenderParams(sel)))
    },
    [setInputText]
  )

  const handleRemoveSegment = useCallback(() => {
    setInputText((prev) => stripRenderSegment(prev))
    setLastSelection(emptyRenderSelection(lastSelection.category))
  }, [setInputText, lastSelection.category])

  const switchChannel = useRecipeChannelSwitch()
  /** 一键同款（对话侧）：提示词回填输入框、参考图探活后挂附件、渠道切回配方渠道；不自动发送 */
  const handleReuseRecipe = useCallback(
    async (recipe: ImageRecipe): Promise<string> => {
      const plan = buildReusePlan(recipe)
      setInputText(plan.promptText)
      setLastSelection(emptyRenderSelection())
      const notes: string[] = ['已回填配方提示词，确认后点发送生成']
      const channelNote = await switchChannel(recipe)
      if (channelNote) notes.push(channelNote)
      if (plan.refPaths.length > 0) {
        const existing = new Set<string>()
        for (const p of plan.refPaths) {
          try {
            const res = await window.designAgent.files.readThumb(p)
            if (res.ok) existing.add(p)
          } catch {
            // 探活失败按缺失处理
          }
        }
        const { attach, missing } = splitExistingRefs(plan.refPaths, existing)
        if (attach.length > 0 && onAttachFiles) {
          onAttachFiles(
            attach.map((p) => ({
              path: p,
              name: p.split(/[\\/]/).filter(Boolean).pop() ?? p,
              kind: 'image' as const
            }))
          )
          notes.push(`已挂上 ${attach.length} 张参考图`)
        }
        if (missing.length > 0) {
          notes.push(`参考图已失效 ${missing.length} 张，未能挂上：${missing.join('；')}`)
        }
      }
      return notes.join('；')
    },
    [setInputText, switchChannel, onAttachFiles]
  )

  const panoOn = hasPanoramaSegment(inputText)
  const videoOn = hasVideoSegment(inputText)
  const imageParams = extractImageGenParams(inputText)
  const handleConfirmImageParams = useCallback(
    (sel: Parameters<typeof applyImageGenParams>[1]) =>
      setInputText((prev) => applyImageGenParams(prev, sel)),
    [setInputText]
  )
  const handleClearImageParams = useCallback(
    () => setInputText((prev) => stripImageGenParams(prev)),
    [setInputText]
  )
  // 视频渠道校验：没有渠道启用视频协议时运行时不会注册 generate_video，
  // 开关置灰并指路设置页，避免用户发出“视频模式”提示词后智能体无工具可调
  const modelSettings = useWorkspaceStore((s) => s.modelSettings)
  const hasVideoChannel = resolveImageChannels(modelSettings?.imageGen).some(
    (c) => c.enabled && c.video?.enabled === true
  )
  // 输入区直接选本轮生图渠道（不再只能经模版/一键同款间接触发）
  const pendingChannelId = useWorkspaceStore((s) => s.pendingImageChannelId)
  const setPendingChannelId = useWorkspaceStore((s) => s.setPendingImageChannelId)
  const enabledImageChannels = modelSettings?.imageGen?.enabled
    ? imageChannelsOf(modelSettings.imageGen).filter((c) => c.enabled)
    : []
  const channelLabel = (c: (typeof enabledImageChannels)[number]): string =>
    c.name || c.model || c.id

  const toggleBtnCls = (on: boolean): string =>
    `inline-flex items-center gap-1 px-2 py-1 rounded-chip border text-xs cursor-pointer ${
      on
        ? 'border-brand bg-brand-soft text-brand-deep'
        : 'border-line bg-surface text-secondary-ink hover:bg-surface-hover'
    }`

  return (
    <div className="pt-2">
      <div className="flex items-center gap-1.5 flex-wrap">
        <RecipeHistoryButton onReuse={handleReuseRecipe} />
        <button
          type="button"
          className={toggleBtnCls(panoOn)}
          onClick={() =>
            setInputText((prev) => (panoOn ? stripPanoramaSegment(prev) : applyPanoramaSegment(prev)))
          }
          title="全景模式：附加等距圆柱投影（2:1、水平 360° 无缝）约束段；结果图可在画布上打开全景预览"
        >
          全景{panoOn ? ' · 开' : ''}
        </button>
        <button
          type="button"
          disabled={!hasVideoChannel}
          className={`${toggleBtnCls(videoOn)}${hasVideoChannel ? '' : ' opacity-50 cursor-not-allowed'}`}
          onClick={() =>
            setInputText((prev) => (videoOn ? stripVideoSegment(prev) : applyVideoSegment(prev)))
          }
          title={
            hasVideoChannel
              ? '视频模式：发送后改走视频生成工具（附带图片作首帧）；生成中的进度会实时显示在工具卡上'
              : '尚未启用视频渠道：请到「设置 → 效果图 / 图生图 API」给任一渠道开启「视频协议」并填写视频模型后再使用'
          }
        >
          视频{videoOn ? ' · 开' : ''}
        </button>
        <ImageGenParamsButton
          selection={imageParams}
          onConfirm={handleConfirmImageParams}
          onClear={handleClearImageParams}
        />
        {enabledImageChannels.length >= 1 && (
          <label
            className="inline-flex items-center gap-1 px-2 py-1 rounded-chip border border-line bg-surface text-xs text-muted-ink cursor-pointer"
            title="本轮生图渠道：只影响这一条消息，不改全局主渠道"
          >
            <span>渠道</span>
            <select
              value={pendingChannelId ?? ''}
              onChange={(e) => setPendingChannelId(e.target.value || null)}
              className="bg-transparent text-xs text-ink outline-none cursor-pointer max-w-[8rem]"
            >
              <option value="">自动（主渠道）</option>
              {enabledImageChannels.map((c) => (
                <option key={c.id} value={c.id}>
                  {channelLabel(c)}
                </option>
              ))}
            </select>
          </label>
        )}
        <button
          type="button"
          onClick={() => void window.designAgent.eyedropper.open()}
          className="inline-flex items-center gap-1 px-2 py-1 rounded-chip border border-line bg-surface text-xs text-muted-ink hover:text-ink hover:border-brand-border transition-colors cursor-pointer"
          title="屏幕取色：点选屏幕上任意位置的颜色并复制色值（也可用 Alt+F2 唤起）"
        >
          <Pipette className="w-3.5 h-3.5" />
          取色
        </button>
        <RenderParamsButton
          selection={lastSelection}
          onConfirm={handleConfirmRenderParams}
          refImages={attachments
            .filter((a) => a.kind === 'image')
            .map((a) => ({ path: a.path, name: a.name }))}
        />
        {segment && (
          <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-chip bg-brand-soft text-brand-deep text-[11px] max-w-[46%]">
            <span className="truncate" title={segment}>
              渲染参数：{segment}
            </span>
            <button
              type="button"
              onClick={handleRemoveSegment}
              className="hover:text-ink cursor-pointer shrink-0"
              title="移除渲染参数段"
            >
              <X className="w-3 h-3" />
            </button>
          </span>
        )}
      </div>
    </div>
  )
}
