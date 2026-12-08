import { useState } from 'react'
import { SecretInput } from './SecretInput'
import type { ModelSettingsState } from '@shared/ipc'
import type { ApiProtocol, ModelProviderProfile, VisionConfig } from '@shared/protocol'

export interface VisionTabProps {
  draft: ModelSettingsState
  setDraft: (draft: ModelSettingsState) => void
}

const DEFAULTS: VisionConfig = {
  enabled: false,
  protocol: 'openai',
  baseUrl: '',
  apiKey: '',
  model: ''
}

type Probe = { status: 'testing' | 'ok' | 'fail'; message?: string }

/** 设置 → 视觉模型（审图、看参考图） */
export function VisionTab({ draft, setDraft }: VisionTabProps): React.JSX.Element {
  const vision: VisionConfig = { ...DEFAULTS, ...(draft.vision ?? {}) }
  const [probe, setProbe] = useState<Probe | null>(null)
  // 改了模型 / 地址 / Key，之前的实测结论就作废，重新交回人工判断
  const patch = (p: Partial<VisionConfig>): void => {
    const invalidates = ['model', 'baseUrl', 'apiKey', 'protocol'].some((k) => k in p)
    if (invalidates) setProbe(null)
    setDraft({
      ...draft,
      vision: { ...vision, ...p, ...(invalidates ? { supportsVision: undefined } : {}) }
    })
  }
  const ready =
    vision.enabled &&
    Boolean(vision.apiKey.trim()) &&
    Boolean(vision.model.trim()) &&
    vision.supportsVision !== false

  const testConnection = async (): Promise<void> => {
    if (!vision.model.trim() || !vision.apiKey.trim()) {
      setProbe({ status: 'fail', message: '请先填写模型名称与 API Key' })
      return
    }
    setProbe({ status: 'testing' })
    const profile: ModelProviderProfile = {
      id: 'vision',
      label: '视觉模型',
      protocol: vision.protocol ?? 'openai',
      baseUrl: vision.baseUrl.trim(),
      apiKey: vision.apiKey,
      model: vision.model.trim(),
      subagentModel: vision.model.trim(),
      supportsThinking: false,
      supportsVision: true,
      maxOutputTokens: 4096
    }
    try {
      const res = await window.designAgent.models.testVision(profile)
      if (res.visionSupported !== undefined) patch({ supportsVision: res.visionSupported })
      setProbe(
        res.ok
          ? { status: 'ok', message: `${res.detail ?? '连接正常'}（${res.latencyMs}ms）` }
          : { status: 'fail', message: res.error ?? '连接失败' }
      )
    } catch (err) {
      setProbe({ status: 'fail', message: err instanceof Error ? err.message : String(err) })
    }
  }

  return (
    <div className="flex-1 p-6 space-y-4 overflow-y-auto text-[13px]">
      <div className="p-3.5 rounded-xl bg-violet-50/70 border border-violet-100 text-violet-900 leading-relaxed">
        <p className="font-semibold mb-1">「能生图」和「能看图」是两件事</p>
        <p>
          生图渠道（FLUX、Kolors、GPT-Image 等）只负责出图，看不了图；主对话模型也可能是纯文本的（如 DeepSeek）。
          审图、看参考图、读 CAD 出图都需要一个真正支持视觉的模型，单独配在这里最省事——
          聊天和规划继续用便宜的主模型，只在要看图时切过来。
        </p>
      </div>

      <label className="inline-flex items-center gap-2 cursor-pointer">
        <input
          type="checkbox"
          checked={vision.enabled}
          onChange={(e) => patch({ enabled: e.target.checked })}
          className="w-4 h-4 rounded accent-[#1F4E5F]"
        />
        <span className="font-semibold text-ink">启用独立视觉模型</span>
      </label>
      {!vision.enabled && (
        <p className="text-xs text-subtle-ink leading-relaxed">
          未启用时，只有主对话模型本身支持看图才能审图；纯文本主模型下出图后无法自动审查，
          智能体会如实告知「这张图未经自动审查」而不会假装检查过。
        </p>
      )}

      <div className="grid grid-cols-2 gap-3">
        <div>
          <label className="block font-medium text-secondary-ink mb-1">协议</label>
          <select
            value={vision.protocol}
            onChange={(e) => patch({ protocol: e.target.value as ApiProtocol })}
            className="w-full px-3 py-2 rounded-lg border border-line bg-surface outline-none focus:border-brand"
          >
            <option value="openai">OpenAI 兼容</option>
            <option value="anthropic">Anthropic</option>
          </select>
        </div>
        <div>
          <label className="block font-medium text-secondary-ink mb-1">模型名称</label>
          <input
            value={vision.model}
            onChange={(e) => patch({ model: e.target.value })}
            placeholder="qwen-vl-max / gpt-4o / gemini-2.0-flash"
            className="w-full px-3 py-2 rounded-lg border border-line font-mono outline-none focus:border-brand"
          />
        </div>
      </div>

      <div>
        <label className="block font-medium text-secondary-ink mb-1">Base URL</label>
        <input
          value={vision.baseUrl}
          onChange={(e) => patch({ baseUrl: e.target.value })}
          placeholder="https://dashscope.aliyuncs.com/compatible-mode/v1"
          className="w-full px-3 py-2 rounded-lg border border-line font-mono outline-none focus:border-brand"
        />
      </div>

      <div>
        <label className="block font-medium text-secondary-ink mb-1">API Key</label>
        <SecretInput
          value={vision.apiKey}
          onChange={(v) => patch({ apiKey: v })}
          placeholder="sk-..."
          className="w-full px-3 py-2 rounded-lg border border-line font-mono outline-none focus:border-brand"
        />
      </div>

      <div className="flex items-center gap-3">
        <button
          type="button"
          onClick={() => void testConnection()}
          disabled={probe?.status === 'testing'}
          className="px-3 py-1.5 rounded-lg border border-line-strong text-secondary-ink hover:bg-surface-hover disabled:opacity-50"
        >
          {probe?.status === 'testing' ? '测试中…' : '测试连接'}
        </button>
        {probe && probe.status !== 'testing' ? (
          <span
            className={
              probe.status === 'ok' ? 'text-emerald-600' : 'text-red-600'
            }
          >
            {probe.message}
          </span>
        ) : (
          <span className="text-subtle-ink">会先握手，再发一红一蓝两张测试图确认能看图</span>
        )}
      </div>

      <p className="text-xs leading-relaxed text-subtle-ink">
        {vision.supportsVision === false
          ? '上次测试没认出测试图，判定这个模型看不了图：审图与读图会退回主模型（主模型能看图时），否则不提供。换个支持视觉的模型再测一次。'
          : ready
            ? '已配置。审图（review_image）与 read_file 读到的图片都会先交给这个模型，主对话可以继续用纯文本模型。'
            : '未配置或未填全时：主模型支持看图（Claude / GPT-4o / Gemini / Qwen-VL 等）就由主模型自己看；否则不提供审图工具，read_file 读图片也拿不到内容。'}
      </p>
    </div>
  )
}
