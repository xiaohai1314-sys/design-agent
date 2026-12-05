import React, { useCallback, useEffect, useRef, useState } from 'react'
import { X } from 'lucide-react'
import type { AgentAttachment } from '@shared/protocol'
import { TemplatePickerButton, useTemplateChannelBinding } from './PromptTemplatePicker'
import { RenderParamsButton } from './RenderParamsPanel'
import type { PromptTemplate } from '../promptTemplates'
import {
  applyRenderSegment,
  composeRenderParams,
  emptyRenderSelection,
  extractRenderSegment,
  stripRenderSegment,
  type RenderParamSelection
} from '../renderParams'

/**
 * 生图模式输入区的提示词工具行（模版 / 渲染器入口 + 参数段芯片 + 操作反馈）。
 * 由 ComposerCard 在生图模式下挂载；提示词文本与附件仍走 ComposerCard 的既有 props，
 * 本组件不新增任何发送通道。渲染参数以定界段托管在文本末尾：
 * 与手写正文分开管理，确认=整段替换、芯片×=整段移除，发送时随正文一并发出。
 * 参考图识别用的是用户自己当场挂载的附件图片，运行时经既有任务通道发给视觉模型。
 */
export const ComposerPromptTools: React.FC<{
  inputText: string
  setInputText: React.Dispatch<React.SetStateAction<string>>
  attachments: AgentAttachment[]
}> = ({ inputText, setInputText, attachments }) => {
  const bindChannel = useTemplateChannelBinding()
  const [notice, setNotice] = useState<string | null>(null)
  const [lastSelection, setLastSelection] = useState<RenderParamSelection>(() =>
    emptyRenderSelection()
  )
  const noticeTimer = useRef<number | null>(null)

  const showNotice = useCallback((msg: string) => {
    setNotice(msg)
    if (noticeTimer.current) window.clearTimeout(noticeTimer.current)
    noticeTimer.current = window.setTimeout(() => setNotice(null), 5000)
  }, [])

  useEffect(
    () => () => {
      if (noticeTimer.current) window.clearTimeout(noticeTimer.current)
    },
    []
  )

  const segment = extractRenderSegment(inputText)

  const handlePickTemplate = useCallback(
    (t: PromptTemplate) => {
      // 模版提示词全文填入（替换手写正文，已附加的参数段保留）
      setInputText((prev) => {
        const seg = extractRenderSegment(prev)
        return seg ? applyRenderSegment(t.prompt, seg) : t.prompt
      })
      void bindChannel(t).then(showNotice)
    },
    [bindChannel, setInputText, showNotice]
  )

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

  return (
    <div className="pt-2">
      <div className="flex items-center gap-1.5 flex-wrap">
        <TemplatePickerButton onPick={handlePickTemplate} />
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
        {notice && <span className="text-[11px] text-brand-deep truncate">{notice}</span>}
      </div>
    </div>
  )
}
