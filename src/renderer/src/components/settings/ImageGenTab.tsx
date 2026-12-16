import { useCallback, useEffect, useRef, useState } from 'react'
import { Eye, EyeOff, Plus, Trash2 } from 'lucide-react'
import { SecretInput } from './SecretInput'
import { ComfyWorkflowFields } from './ComfyWorkflowFields'
import clsx from 'clsx'
import type { CcSwitchCandidate, ModelSettingsState } from '@shared/ipc'
import type {
  ImageChannelProtocol,
  ImageChannelRole,
  ImageGenChannel,
  ModelProviderProfile
} from '@shared/protocol'
import { imageChannelsOf } from '@shared/imageChannels'
import { filterActiveRecognizedCandidates } from '../../store/useWorkspaceStore'
import { ModelComboInput } from './ModelComboInput'
import { DepthProtocolFields, MeshGenProtocolFields } from './ModelingProtocolFields'
import { VideoProtocolFields } from './VideoProtocolFields'

export interface ImageGenTabProps {
  draft: ModelSettingsState
  current: ModelProviderProfile | undefined
  showImgKey: boolean
  onToggleShowImgKey: () => void
  saveProbeWarnings: string[]
  recognizedCandidates: CcSwitchCandidate[]
  onUpdateImageGen: (
    patch: Partial<ModelSettingsState['imageGen']>,
    protocol?: ImageChannelProtocol
  ) => void
  onUpdateChannel: (id: string, patch: Partial<ImageGenChannel>) => void
  onAddChannel: () => void
  onMoveChannel: (id: string, dir: -1 | 1) => void
  onRemoveChannel: (id: string) => void
  onToggleChannelRole: (channel: ImageGenChannel, role: ImageChannelRole) => void
  renderTestButtons: (channel: ImageGenChannel) => React.ReactNode
  renderProbeResult: (channel: ImageGenChannel) => React.ReactNode
}

interface ChannelModelState {
  models: string[]
  loading: boolean
  error: string | null
}

const EMPTY_MODEL_STATE: ChannelModelState = { models: [], loading: false, error: null }

/**
 * 主渠道快捷预设：一键填 baseUrl / model（及协议）。只预填，不写 Key；
 * model 留空的预设（如本地 ComfyUI）需用户按自己的 checkpoint 填写。
 */
const IMAGE_QUICK_PRESETS: Array<{
  id: string
  label: string
  protocol?: ImageChannelProtocol
  patch: Partial<ModelSettingsState['imageGen']>
}> = [
  {
    id: 'siliconflow-kolors',
    label: '硅基流动 Kolors',
    patch: { baseUrl: 'https://api.siliconflow.cn/v1', model: 'Kwai-Kolors/Kolors', editModel: '' }
  },
  {
    id: 'openai-gpt-image',
    label: 'OpenAI gpt-image-1',
    patch: { baseUrl: 'https://api.openai.com/v1', model: 'gpt-image-1', editModel: 'gpt-image-1' }
  },
  {
    id: 'ark-seedream',
    label: '火山方舟 Seedream',
    protocol: 'ark',
    patch: {
      baseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
      model: 'doubao-seedream-5-5-261028',
      editModel: ''
    }
  },
  {
    id: 'comfyui-local',
    label: '本地 ComfyUI（自填模型）',
    protocol: 'controlnet',
    patch: { baseUrl: 'http://127.0.0.1:8188', model: '', editModel: '' }
  },
  {
    id: 'openrouter-nanobanana',
    label: 'Nano Banana（OpenRouter）',
    protocol: 'chat-first',
    patch: {
      baseUrl: 'https://openrouter.ai/api/v1',
      model: 'google/gemini-2.5-flash-image',
      editModel: ''
    }
  },
  {
    id: 'dashscope-wanx',
    label: '通义万相（DashScope）',
    protocol: 'images-first',
    patch: {
      baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
      model: 'wanx2.1-t2i-turbo',
      editModel: ''
    }
  },
  {
    id: 'zhipu-cogview',
    label: '智谱 CogView-4',
    protocol: 'images-first',
    patch: { baseUrl: 'https://open.bigmodel.cn/api/paas/v4', model: 'cogview-4', editModel: '' }
  }
]

/** 设置 → 生图 / 图生图渠道（主渠道 + 备用降级链） */
export function ImageGenTab({
  draft,
  current,
  showImgKey,
  onToggleShowImgKey,
  saveProbeWarnings,
  recognizedCandidates,
  onUpdateImageGen,
  onUpdateChannel,
  onAddChannel,
  onMoveChannel,
  onRemoveChannel,
  onToggleChannelRole,
  renderTestButtons,
  renderProbeResult
}: ImageGenTabProps): React.JSX.Element {
  // 按渠道 id 分别缓存模型列表，主渠道与备用渠道互不干扰
  const [modelStates, setModelStates] = useState<Record<string, ChannelModelState>>({})
  // 每次拉取分配序号，只有最新一次的结果才写回，避免旧请求覆盖新渠道状态
  const reqSeqRef = useRef<Record<string, number>>({})

  const fetchModelsFor = useCallback(
    async (
      channelId: string,
      conn: { ccUid?: string; baseUrl: string; apiKey: string; channelProtocol?: string }
    ) => {
      if (!conn.baseUrl.trim()) return
      // ComfyUI 本地渠道没有 OpenAI /models 接口，按渠道协议跳过，避免必然失败的请求
      if (conn.channelProtocol === 'controlnet') return
      const seq = (reqSeqRef.current[channelId] ?? 0) + 1
      reqSeqRef.current[channelId] = seq
      setModelStates((prev) => ({
        ...prev,
        [channelId]: { ...(prev[channelId] ?? EMPTY_MODEL_STATE), loading: true, error: null }
      }))
      try {
        const res = await window.designAgent.models.fetchModelList({
          id: channelId,
          ccUid: conn.ccUid,
          baseUrl: conn.baseUrl,
          apiKey: conn.apiKey,
          // 生图渠道全部走 OpenAI 兼容接口；ComfyUI 本地渠道没有 /models，不发请求
          protocol: 'openai',
          source: 'image'
        })
        if (reqSeqRef.current[channelId] !== seq) return
        setModelStates((prev) => {
          const base = prev[channelId] ?? EMPTY_MODEL_STATE
          return res.ok && res.models.length > 0
            ? { ...prev, [channelId]: { models: res.models, loading: false, error: null } }
            : {
                ...prev,
                [channelId]: {
                  ...base,
                  loading: false,
                  error: res.error || '未拉取到模型列表'
                }
              }
        })
      } catch (err) {
        if (reqSeqRef.current[channelId] !== seq) return
        setModelStates((prev) => ({
          ...prev,
          [channelId]: {
            ...(prev[channelId] ?? EMPTY_MODEL_STATE),
            loading: false,
            error: err instanceof Error ? err.message : String(err)
          }
        }))
      }
    },
    []
  )

  const primaryChannel = imageChannelsOf(draft.imageGen)[0]
  const primaryId = primaryChannel?.id ?? 'primary'
  const primaryState = modelStates[primaryId] ?? EMPTY_MODEL_STATE
  const channelModelState = (id: string): ChannelModelState => modelStates[id] ?? EMPTY_MODEL_STATE

  const refreshPrimaryModels = useCallback(() => {
    void fetchModelsFor(primaryId, {
      ccUid: draft.imageGen.ccUid,
      baseUrl: draft.imageGen.baseUrl,
      apiKey: draft.imageGen.apiKey
    })
  }, [fetchModelsFor, primaryId, draft.imageGen.ccUid, draft.imageGen.baseUrl, draft.imageGen.apiKey])

  // 主渠道地址 / Key 变化后静默拉取一次；加防抖，避免逐字输入时连发请求
  useEffect(() => {
    reqSeqRef.current[primaryId] = (reqSeqRef.current[primaryId] ?? 0) + 1
    setModelStates((prev) => ({ ...prev, [primaryId]: EMPTY_MODEL_STATE }))
    if (!draft.imageGen.baseUrl.trim() || !draft.imageGen.apiKey.trim()) return
    const conn = {
      ccUid: draft.imageGen.ccUid,
      baseUrl: draft.imageGen.baseUrl,
      apiKey: draft.imageGen.apiKey
    }
    const timer = setTimeout(() => void fetchModelsFor(primaryId, conn), 700)
    return () => clearTimeout(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [primaryId, draft.imageGen.ccUid, draft.imageGen.baseUrl, draft.imageGen.apiKey])

  return (
    <div className="flex-1 p-6 space-y-4 overflow-y-auto text-[13px]">
      <div className="p-3.5 rounded-xl bg-amber-50/80 border border-amber-200/80 text-amber-950 leading-relaxed">
        如果你当前的主对话模型（例如 <strong>DeepSeek / Claude / gemini-4-hydrogen</strong>
        ）本身不出图，可直接复用你已选择的模型渠道，或从下方 CC Switch 识别到的生图模型（如{' '}
        <code className="font-mono">gemini-nano-banana-2.1</code>
        ）一键填入并开启生图 API；若主模型自身已支持生图（如直接选用生图模型），不配此处也能直接生图。
      </div>

      {saveProbeWarnings.length > 0 && (
        <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-300 text-amber-900 leading-relaxed space-y-1.5">
          <div className="font-semibold">设置已保存，但以下生图渠道探活未通过：</div>
          <ul className="list-disc pl-4 space-y-0.5">
            {saveProbeWarnings.map((w, i) => (
              <li key={i}>{w}</li>
            ))}
          </ul>
          <div className="text-xs text-amber-700">
            探活只检查渠道的 /models
            接口，中转未开放该接口时也会未通过、不代表出图不可用；可用各渠道下方的「真实出图测试」确认。
          </div>
        </div>
      )}

      {(draft.profiles.some((p) => Boolean(p.apiKey.trim())) ||
        filterActiveRecognizedCandidates(recognizedCandidates, draft.profiles).length > 0) && (
        <div className="rounded-xl border border-line bg-surface-muted/70 p-3 space-y-2">
          <div className="text-xs font-medium text-secondary-ink">
            从已配置渠道 / 当前激活模型一键填入（仅显示已激活或同渠道模型）
          </div>
          <div className="flex flex-wrap gap-1.5">
            {draft.profiles
              .filter((p) => Boolean(p.apiKey.trim()))
              .map((p) => {
                const isCurrentSelected = current?.id === p.id
                const isSameImg =
                  draft.imageGen.enabled &&
                  draft.imageGen.model === p.model &&
                  draft.imageGen.baseUrl.replace(/\/+$/, '') === p.baseUrl.replace(/\/+$/, '')
                return (
                  <button
                    key={`img_prof_${p.id}`}
                    type="button"
                    onClick={() =>
                      onUpdateImageGen({
                        enabled: true,
                        baseUrl: p.baseUrl,
                        apiKey: p.apiKey,
                        ...(p.ccUid ? { ccUid: p.ccUid } : {}),
                        model: p.model,
                        editModel: p.model
                      })
                    }
                    className={clsx(
                      'px-2.5 py-1 rounded-lg border text-xs cursor-pointer transition-colors inline-flex items-center gap-1',
                      isSameImg
                        ? 'bg-brand text-white border-brand'
                        : isCurrentSelected
                          ? 'bg-brand-soft text-brand border-brand-border hover:bg-brand-soft-hover'
                          : 'bg-surface text-secondary-ink border-line hover:bg-surface-hover'
                    )}
                  >
                    <span className="font-mono">{p.model}</span>
                    <span className="opacity-75">· {p.label}</span>
                    {isCurrentSelected && !isSameImg && (
                      <span className="text-xs opacity-80">(当前选中)</span>
                    )}
                  </button>
                )
              })}

            {filterActiveRecognizedCandidates(recognizedCandidates, draft.profiles).map((c) => {
              const isSameImg =
                draft.imageGen.enabled &&
                draft.imageGen.model === c.model &&
                draft.imageGen.baseUrl.replace(/\/+$/, '') === c.baseUrl.replace(/\/+$/, '')
              return (
                <button
                  key={`img_cc_${c.uid}`}
                  type="button"
                  onClick={() =>
                    onUpdateImageGen({
                      enabled: true,
                      baseUrl: c.baseUrl,
                      apiKey: c.apiKey,
                      ccUid: c.uid,
                      model: c.model,
                      editModel: c.model
                    })
                  }
                  className={clsx(
                    'px-2.5 py-1 rounded-lg border text-xs cursor-pointer transition-colors inline-flex items-center gap-1',
                    isSameImg
                      ? 'bg-brand text-white border-brand'
                      : 'bg-surface text-secondary-ink border-line hover:bg-brand-soft hover:border-brand-border'
                  )}
                >
                  <span className="font-mono">{c.model}</span>
                  <span className="opacity-70">· {c.name}</span>
                </button>
              )
            })}
          </div>
        </div>
      )}

      <div className="flex items-center justify-between gap-3">
        <label className="inline-flex items-center gap-2 cursor-pointer">
          <input
            type="checkbox"
            checked={draft.imageGen.enabled}
            onChange={(e) => onUpdateImageGen({ enabled: e.target.checked })}
            className="w-4 h-4 rounded accent-[#1F4E5F]"
          />
          <span className="font-semibold text-ink">启用独立的生图 / 图生图 API</span>
        </label>

        <div className="flex items-center gap-1.5">
          <select
            value=""
            aria-label="快捷预设"
            title="一键填充地址与模型（含协议方向）；Key 仍需自行填写"
            onChange={(e) => {
              const preset = IMAGE_QUICK_PRESETS.find((p) => p.id === e.target.value)
              if (!preset) return
              onUpdateImageGen({ enabled: true, ...preset.patch }, preset.protocol)
            }}
            className="px-2 py-1 rounded-md border border-line bg-surface-muted hover:bg-surface-hover text-xs text-secondary-ink cursor-pointer"
          >
            <option value="">快捷预设…</option>
            {IMAGE_QUICK_PRESETS.map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </select>
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
        <div className="sm:col-span-2">
          <label className="block font-medium text-secondary-ink mb-1">
            生图接口 Base URL (OpenAI 兼容)
          </label>
          <input
            type="text"
            value={draft.imageGen.baseUrl}
            onChange={(e) => onUpdateImageGen({ baseUrl: e.target.value })}
            placeholder="https://api.siliconflow.cn/v1 或 https://api.openai.com/v1"
            className="w-full px-3 py-2 rounded-lg border border-line font-mono outline-none focus:border-brand"
          />
        </div>

        <div className="sm:col-span-2">
          <label className="block font-medium text-secondary-ink mb-1">API Key</label>
          <div className="relative">
            <input
              type={showImgKey ? 'text' : 'password'}
              value={draft.imageGen.apiKey}
              onChange={(e) => onUpdateImageGen({ apiKey: e.target.value })}
              placeholder="sk-..."
              className="w-full pl-3 pr-9 py-2 rounded-lg border border-line font-mono outline-none focus:border-brand"
            />
            <button
              type="button"
              onClick={onToggleShowImgKey}
              className="absolute right-2.5 top-2.5 text-subtle-ink hover:text-secondary-ink cursor-pointer"
            >
              {showImgKey ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
            </button>
          </div>
        </div>

        <div>
          <label className="block font-medium text-secondary-ink mb-1">
            文生图模型 (generate_image)
            {primaryState.models.length > 0 && (
              <span className="ml-1.5 text-xs font-normal text-emerald-600">
                已拉取 {primaryState.models.length} 个模型
              </span>
            )}
          </label>
          <ModelComboInput
            value={draft.imageGen.model}
            onChange={(val) => onUpdateImageGen({ model: val })}
            models={primaryState.models}
            loading={primaryState.loading}
            error={primaryState.error}
            onRefresh={refreshPrimaryModels}
            showRefreshButton
            placeholder="Kwai-Kolors/Kolors / gpt-image-1 / gemini-2.5-flash-image"
          />
        </div>

        <div>
          <label className="block font-medium text-secondary-ink mb-1">图生图 / 改图模型 (可选)</label>
          <ModelComboInput
            value={draft.imageGen.editModel ?? ''}
            onChange={(val) => onUpdateImageGen({ editModel: val })}
            models={primaryState.models}
            loading={primaryState.loading}
            error={primaryState.error}
            onRefresh={refreshPrimaryModels}
            placeholder="留空则沿用文生图模型"
          />
        </div>

        <div>
          <label className="block font-medium text-secondary-ink mb-1">默认出图分辨率</label>
          <select
            value={draft.imageGen.defaultSize ?? '1024x1024'}
            onChange={(e) => onUpdateImageGen({ defaultSize: e.target.value })}
            className="w-full px-3 py-2 rounded-lg border border-line bg-surface font-mono outline-none focus:border-brand"
          >
            <option value="1024x1024">1024x1024（方图）</option>
            <option value="1536x1024">1536x1024（横幅 3:2）</option>
            <option value="1024x1536">1024x1536（竖幅 2:3）</option>
            <option value="1792x1024">1792x1024（宽屏 16:9）</option>
            <option value="2048x1024">2048x1024（全景 2:1）</option>
          </select>
        </div>

        <div>
          <label className="block font-medium text-secondary-ink mb-1">出图自动审图闸门</label>
          <select
            value={draft.imageGen.reviewGate ?? ''}
            onChange={(e) => onUpdateImageGen({ reviewGate: (e.target.value || undefined) as 'hard' | 'soft' | undefined })}
            className="w-full px-3 py-2 rounded-lg border border-line bg-surface outline-none focus:border-brand"
          >
            <option value="">默认：拦截明确未通过的图片，未审时提醒</option>
            <option value="hard">严格：仅交付审图通过的图片</option>
            <option value="soft">软闸门：仅提示不拦截，由用户自行判断</option>
          </select>
          <div className="text-[11px] text-subtle-ink mt-1">
            严格模式需要可用的视觉模型。图片更新后请重新运行 review_image。
          </div>
        </div>

        <div>
          <label className="block font-medium text-secondary-ink mb-1">协议偏好（主渠道）</label>
          <select
            value={imageChannelsOf(draft.imageGen)[0]?.protocol ?? 'auto'}
            onChange={(e) =>
              onUpdateChannel(imageChannelsOf(draft.imageGen)[0]?.id ?? 'primary', {
                protocol: e.target.value as ImageChannelProtocol
              })
            }
            className="w-full px-3 py-2 rounded-lg border border-line bg-surface outline-none focus:border-brand"
          >
            <option value="auto">自动（按模型名判断）</option>
            <option value="chat-first">对话接口优先（Nano/Gemini 类中转）</option>
            <option value="images-first">图片接口优先（/images/*）</option>
            <option value="ark">火山方舟（Doubao Seedream，多参考图）</option>
            <option value="controlnet">本地 ComfyUI（ControlNet）</option>
          </select>
        </div>

        <div>
          <label className="block font-medium text-secondary-ink mb-1">
            主渠道擅长方向（任务路由）
          </label>
          <div className="flex items-center gap-4 px-1 py-2">
            {(
              [
                ['generate', '文生图'],
                ['edit', '图生图'],
                ['structure', '结构锁定出图']
              ] as Array<[ImageChannelRole, string]>
            ).map(([role, label]) => {
              const primary = imageChannelsOf(draft.imageGen)[0]
              const checked = Boolean(primary?.roles?.includes(role))
              return (
                <label key={role} className="inline-flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() => primary && onToggleChannelRole(primary, role)}
                    className="w-4 h-4 rounded accent-[#1F4E5F]"
                  />
                  <span>{label}</span>
                </label>
              )
            })}
          </div>
        </div>

        <div>
          <label className="block font-medium text-secondary-ink mb-1">主渠道单次最多参考图</label>
          <div className="flex items-center gap-2 px-1 py-1">
            <input
              type="number"
              min={1}
              max={10}
              value={
                imageChannelsOf(draft.imageGen)[0]?.maxRefImages ??
                (imageChannelsOf(draft.imageGen)[0]?.protocol === 'ark' ? 10 : 1)
              }
              onChange={(e) => {
                const primary = imageChannelsOf(draft.imageGen)[0]
                if (!primary) return
                onUpdateChannel(primary.id, {
                  maxRefImages: Math.min(10, Math.max(1, Number(e.target.value) || 1))
                })
              }}
              className="w-16 px-2 py-1 rounded-md border border-line bg-surface outline-none focus:border-brand"
            />
            <span className="text-xs text-subtle-ink">
              张（≥2 才能注册 render_with_structure 结构锁定出图）
            </span>
          </div>
          {imageChannelsOf(draft.imageGen)[0]?.protocol === 'controlnet' && (
            <ComfyWorkflowFields
              channel={imageChannelsOf(draft.imageGen)[0]!}
              onUpdateChannel={onUpdateChannel}
            />
          )}
        </div>
      </div>

      {(() => {
        const primary = imageChannelsOf(draft.imageGen)[0]
        if (!primary) return null
        return (
          <div className="space-y-2">
            {renderTestButtons(primary)}
            {renderProbeResult(primary)}
          </div>
        )
      })()}

      {(() => {
        const primary = imageChannelsOf(draft.imageGen)[0]
        if (!primary) return null
        return (
          <>
            <VideoProtocolFields key={`video-${primary.id}`} channel={primary} onUpdateChannel={onUpdateChannel} isPrimary />
            <label className="flex items-start gap-2 rounded-xl border border-line p-3 text-xs cursor-pointer">
              <input
                type="checkbox"
                checked={Boolean(draft.imageGen.videoQc)}
                onChange={(e) => onUpdateImageGen({ videoQc: e.target.checked })}
                className="mt-0.5 w-4 h-4 rounded accent-[#1F4E5F]"
              />
              <span>
                <span className="font-semibold text-ink">出片后视觉质检</span>
                <span className="text-subtle-ink">
                  ：用视觉模型检查首 / 中 / 尾三帧的黑屏、畸变与主体缺失。每支视频多 3 次视觉调用，默认关闭；未配置视觉模型时不生效。
                </span>
              </span>
            </label>
            <DepthProtocolFields key={`depth-${primary.id}`} channel={primary} onUpdateChannel={onUpdateChannel} isPrimary />
            <MeshGenProtocolFields key={`mesh-${primary.id}`} channel={primary} onUpdateChannel={onUpdateChannel} isPrimary />
          </>
        )
      })()}

      <div className="rounded-xl border border-line p-3.5 space-y-3">
        <div className="flex items-center justify-between gap-3">
          <div>
            <div className="font-semibold text-ink">备用生图渠道（自动降级）</div>
            <div className="text-xs text-subtle-ink mt-0.5">
              出图时按顺序尝试：主渠道失败（超时 / 报错 / 无图）自动换下一个；任务会优先用标注了对应擅长方向的渠道。
            </div>
          </div>
          <button
            type="button"
            onClick={onAddChannel}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-line bg-surface text-secondary-ink hover:bg-surface-hover cursor-pointer shrink-0"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>新增渠道</span>
          </button>
        </div>

        {imageChannelsOf(draft.imageGen).length <= 1 && (
          <div className="text-xs text-subtle-ink">
            暂无备用渠道：目前只使用上方主渠道，行为与单渠道配置一致。
          </div>
        )}

        {imageChannelsOf(draft.imageGen)
          .slice(1)
          .map((channel, i) => (
            <div
              key={channel.id}
              className="rounded-lg border border-line bg-surface-muted/60 p-3 space-y-2.5"
            >
              <div className="flex items-center gap-2">
                <span className="text-subtle-ink font-mono">#{i + 2}</span>
                <input
                  type="text"
                  value={channel.name}
                  onChange={(e) => onUpdateChannel(channel.id, { name: e.target.value })}
                  placeholder="渠道名称"
                  className="flex-1 px-2.5 py-1.5 rounded-md border border-line bg-surface outline-none focus:border-brand"
                />
                <label className="inline-flex items-center gap-1.5 cursor-pointer shrink-0">
                  <input
                    type="checkbox"
                    checked={channel.enabled}
                    onChange={(e) => onUpdateChannel(channel.id, { enabled: e.target.checked })}
                    className="w-4 h-4 rounded accent-[#1F4E5F]"
                  />
                  <span>启用</span>
                </label>
                <button
                  type="button"
                  onClick={() => onMoveChannel(channel.id, -1)}
                  className="px-2 py-1 rounded-md border border-line bg-surface hover:bg-surface-hover cursor-pointer"
                >
                  上移
                </button>
                <button
                  type="button"
                  onClick={() => onMoveChannel(channel.id, 1)}
                  className="px-2 py-1 rounded-md border border-line bg-surface hover:bg-surface-hover cursor-pointer"
                >
                  下移
                </button>
                <button
                  type="button"
                  onClick={() => onRemoveChannel(channel.id)}
                  className="inline-flex items-center px-2 py-1 rounded-md border border-red-200 bg-surface text-red-600 hover:bg-red-50 cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <div className="sm:col-span-2">
                  <input
                    type="text"
                    value={channel.baseUrl}
                    onChange={(e) => onUpdateChannel(channel.id, { baseUrl: e.target.value })}
                    placeholder="Base URL（OpenAI 兼容），如 https://xxx/v1"
                    className="w-full px-2.5 py-1.5 rounded-md border border-line bg-surface font-mono outline-none focus:border-brand"
                  />
                </div>
                <div className="sm:col-span-2">
                  <SecretInput
                    value={channel.apiKey}
                    onChange={(v) => onUpdateChannel(channel.id, { apiKey: v })}
                    placeholder="API Key（sk-...）"
                    className="w-full px-2.5 py-1.5 rounded-md border border-line bg-surface font-mono outline-none focus:border-brand"
                  />
                </div>
                <ModelComboInput
                  compact
                  value={channel.model}
                  onChange={(val) => onUpdateChannel(channel.id, { model: val })}
                  models={channelModelState(channel.id).models}
                  loading={channelModelState(channel.id).loading}
                  error={channelModelState(channel.id).error}
                  onRefresh={() =>
                    void fetchModelsFor(channel.id, {
                      ccUid: channel.ccUid,
                      baseUrl: channel.baseUrl,
                      apiKey: channel.apiKey,
                      channelProtocol: channel.protocol
                    })
                  }
                  placeholder="文生图模型"
                />
                <ModelComboInput
                  compact
                  value={channel.editModel ?? ''}
                  onChange={(val) => onUpdateChannel(channel.id, { editModel: val })}
                  models={channelModelState(channel.id).models}
                  loading={channelModelState(channel.id).loading}
                  error={channelModelState(channel.id).error}
                  onRefresh={() =>
                    void fetchModelsFor(channel.id, {
                      ccUid: channel.ccUid,
                      baseUrl: channel.baseUrl,
                      apiKey: channel.apiKey,
                      channelProtocol: channel.protocol
                    })
                  }
                  placeholder="图生图模型（留空同文生图）"
                />
                <select
                  value={channel.protocol}
                  onChange={(e) =>
                    onUpdateChannel(channel.id, {
                      protocol: e.target.value as ImageChannelProtocol
                    })
                  }
                  className="px-2.5 py-1.5 rounded-md border border-line bg-surface outline-none focus:border-brand"
                >
                  <option value="auto">协议：自动判断</option>
                  <option value="chat-first">协议：对话接口优先</option>
                  <option value="images-first">协议：图片接口优先</option>
                  <option value="ark">协议：火山方舟（多参考图）</option>
                  <option value="controlnet">协议：本地 ComfyUI（ControlNet）</option>
                </select>
                <div className="flex items-center gap-3 px-1">
                  {(
                    [
                      ['generate', '文生图'],
                      ['edit', '图生图'],
                      ['structure', '结构锁定']
                    ] as Array<[ImageChannelRole, string]>
                  ).map(([role, label]) => (
                    <label key={role} className="inline-flex items-center gap-1.5 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={Boolean(channel.roles?.includes(role))}
                        onChange={() => onToggleChannelRole(channel, role)}
                        className="w-4 h-4 rounded accent-[#1F4E5F]"
                      />
                      <span>{label}</span>
                    </label>
                  ))}
                </div>
                <label className="flex items-center gap-2 px-1 text-xs text-subtle-ink">
                  <span>多图上限</span>
                  <input
                    type="number"
                    min={1}
                    max={10}
                    value={channel.maxRefImages ?? (channel.protocol === 'ark' ? 10 : 1)}
                    onChange={(e) =>
                      onUpdateChannel(channel.id, {
                        maxRefImages: Math.min(10, Math.max(1, Number(e.target.value) || 1))
                      })
                    }
                    className="w-16 px-2 py-1 rounded-md border border-line bg-surface outline-none focus:border-brand"
                  />
                  <span>张（结构锁定出图用）</span>
                </label>
              </div>

              <VideoProtocolFields channel={channel} onUpdateChannel={onUpdateChannel} />
              <DepthProtocolFields channel={channel} onUpdateChannel={onUpdateChannel} />
              <MeshGenProtocolFields channel={channel} onUpdateChannel={onUpdateChannel} />
              {channel.protocol === 'controlnet' && (
                <div className="space-y-1.5">
                  <label className="block font-medium text-secondary-ink">
                    自定义 ComfyUI Workflow（可选，API 格式 JSON）
                  </label>
                  <textarea
                    rows={5}
                    value={channel.comfyWorkflow ?? ''}
                    onChange={(e) =>
                      onUpdateChannel(channel.id, { comfyWorkflow: e.target.value })
                    }
                    placeholder={'{\n  "1": { "class_type": "...", "inputs": { "text": "{{prompt}}" } }\n}'}
                    spellCheck={false}
                    className="w-full px-2.5 py-2 rounded-lg border border-line font-mono text-xs outline-none focus:border-brand resize-y"
                  />
                  <div className="text-[11px] text-subtle-ink leading-relaxed">
                    留空使用内置 ControlNet 工作流。可用占位符：{' '}
                    <code className="font-mono">{'{{prompt}}'}</code>、{' '}
                    <code className="font-mono">{'{{negative_prompt}}'}</code>、{' '}
                    <code className="font-mono">{'{{image}}'}</code>、{' '}
                    <code className="font-mono">{'{{checkpoint}}'}</code>、{' '}
                    <code className="font-mono">{'{{controlnet_model}}'}</code>、{' '}
                    <code className="font-mono">{'{{width}}'}/{'{{height}}'}/{'{{seed}}'}</code>
                    。字符串占位符请写在引号内。
                  </div>
                </div>
              )}

              <div className="space-y-2">
                {renderTestButtons(channel)}
                {renderProbeResult(channel)}
              </div>
            </div>
          ))}
      </div>
    </div>
  )
}
