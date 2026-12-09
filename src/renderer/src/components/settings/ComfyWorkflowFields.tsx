import React from 'react'
import type { ImageGenChannel } from '@shared/protocol'

/**
 * ComfyUI 渠道的内置工作流设置：自定义 workflow JSON + 控制图预处理方式。
 * 从 ImageGenTab 抽出以守住 800 行结构上限。
 */
export const ComfyWorkflowFields: React.FC<{
  channel: ImageGenChannel
  onUpdateChannel: (id: string, patch: Partial<ImageGenChannel>) => void
}> = ({ channel, onUpdateChannel }) => {
  return (
    <>
      <div className="space-y-1.5">
        <label className="block font-medium text-secondary-ink">
          自定义 ComfyUI Workflow（可选，API 格式 JSON）
        </label>
        <textarea
          rows={5}
          value={channel.comfyWorkflow ?? ''}
          onChange={(e) => onUpdateChannel(channel.id, { comfyWorkflow: e.target.value })}
          spellCheck={false}
          placeholder={'{\n  "1": { "class_type": "...", "inputs": { "text": "{{prompt}}" } }\n}'}
          className="w-full px-2.5 py-2 rounded-lg border border-line font-mono text-xs outline-none focus:border-brand resize-y"
        />
        <div className="text-[11px] text-subtle-ink">
          留空用内置 ControlNet 工作流。占位符：{'{{prompt}}'} / {'{{negative_prompt}}'} /{' '}
          {'{{image}}'} / {'{{checkpoint}}'} / {'{{controlnet_model}}'} / {'{{width}}'} /{' '}
          {'{{height}}'} / {'{{seed}}'}（字符串写在引号内）。
        </div>
      </div>
      <div>
        <label className="block font-medium text-secondary-ink mb-1">控制图预处理（内置工作流）</label>
        <select
          value={channel.comfyPreprocess ?? 'auto'}
          onChange={(e) =>
            onUpdateChannel(channel.id, {
              comfyPreprocess: e.target.value as ImageGenChannel['comfyPreprocess']
            })
          }
          className="w-full px-2.5 py-2 rounded-lg border border-line bg-surface text-xs outline-none focus:border-brand"
        >
          <option value="auto">自动（canny 才插 Canny 节点，其余视为控制图）</option>
          <option value="none">不处理（参考图已是深度图/线稿）</option>
          <option value="canny">强制 Canny 边缘预处理</option>
          <option value="depth">强制深度图预处理（需 controlnet_aux）</option>
          <option value="lineart">强制线稿预处理（需 controlnet_aux）</option>
        </select>
        <div className="text-[11px] text-subtle-ink mt-1">
          仅内置工作流生效；自定义 workflow 自行决定预处理。depth / lineart 依赖
          comfyui_controlnet_aux 自定义节点包，未安装时工作流会报节点缺失。
        </div>
      </div>
    </>
  )
}
