import { useCallback, useEffect, useRef, useState } from 'react'
import {
  Activity,
  Check,
  Eye,
  EyeOff,
  Import,
  KeyRound,
  LoaderCircle,
  Plus,
  Trash2
} from 'lucide-react'
import clsx from 'clsx'
import type { ModelSettingsState } from '@shared/ipc'
import type { ModelProviderProfile } from '@shared/protocol'
import type { ProbeResultState } from './types'
import { ModelComboInput } from './ModelComboInput'

export interface LlmTabProps {
  draft: ModelSettingsState
  setDraft: (draft: ModelSettingsState) => void
  selectedId: string
  onSelectProfile: (id: string) => void
  showKey: boolean
  onToggleShowKey: () => void
  profileProbe: ProbeResultState | null
  onTestProfile: () => void
  visionProbe: ProbeResultState | null
  onTestVision: () => void
  onAddProfile: () => void
  onRemoveProfile: () => void
  onUpdateProfile: (patch: Partial<ModelProviderProfile>) => void
  onOpenCcSwitchPicker: () => void
}

/** 设置 → 对话模型渠道（列表 + 表单） */
export function LlmTab({
  draft,
  setDraft,
  selectedId,
  onSelectProfile,
  showKey,
  onToggleShowKey,
  profileProbe,
  onTestProfile,
  visionProbe,
  onTestVision,
  onAddProfile,
  onRemoveProfile,
  onUpdateProfile,
  onOpenCcSwitchPicker
}: LlmTabProps): React.JSX.Element {
  const current = draft.profiles.find((p) => p.id === selectedId) ?? draft.profiles[0]
  const [modelsByProfile, setModelsByProfile] = useState<Record<string, string[]>>({})
  const [modelsLoading, setModelsLoading] = useState(false)
  const [modelsError, setModelsError] = useState<string | null>(null)
  // 每次拉取分配一个序号，只有最新一次的结果才允许写回，避免切换渠道后旧请求覆盖新状态
  const modelsReqRef = useRef(0)

  // 模型列表缓存按「渠道 id + Base URL」双键：只按 id 缓存时，改了地址还会命中旧列表，
  // 守卫把重拉直接挡掉（假闭环）——地址变化必须视为另一个缓存键
  const modelCacheKey = (p: { id: string; baseUrl: string }): string => `${p.id}|${p.baseUrl.trim()}`
  const currentModels = current ? (modelsByProfile[modelCacheKey(current)] ?? []) : []

  const fetchModels = useCallback(async (profile: ModelProviderProfile) => {
    if (!profile.baseUrl.trim()) return
    const reqId = ++modelsReqRef.current
    setModelsLoading(true)
    setModelsError(null)
    try {
      const res = await window.designAgent.models.fetchModelList({
        id: profile.id,
        ccUid: profile.ccUid,
        baseUrl: profile.baseUrl,
        apiKey: profile.apiKey,
        protocol: profile.protocol,
        authStyle: profile.authStyle,
        source: 'llm'
      })
      if (reqId !== modelsReqRef.current) return
      if (res.ok && res.models.length > 0) {
        setModelsByProfile((prev) => ({ ...prev, [modelCacheKey(profile)]: res.models }))
      } else {
        setModelsError(res.error || '未拉取到模型列表')
      }
    } catch (err) {
      if (reqId !== modelsReqRef.current) return
      setModelsError(err instanceof Error ? err.message : String(err))
    } finally {
      if (reqId === modelsReqRef.current) setModelsLoading(false)
    }
  }, [])

  const refreshCurrentModels = useCallback(() => {
    if (current) void fetchModels(current)
  }, [current, fetchModels])

  // 切换渠道或改动 Base URL 时，静默拉取一次可用模型列表；加防抖，避免逐字输入时连发请求
  useEffect(() => {
    modelsReqRef.current++
    setModelsError(null)
    setModelsLoading(false)
    const profile = current
    if (!profile || !profile.baseUrl.trim()) return
    if (modelsByProfile[modelCacheKey(profile)]?.length) return
    const timer = setTimeout(() => void fetchModels(profile), 700)
    return () => clearTimeout(timer)
    // 只在渠道标识或地址变化时重拉，其余字段变化不触发网络请求
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current?.id, current?.baseUrl])

  return (
    <div className="flex flex-1 min-h-0">
      <div className="w-56 border-r border-line bg-surface-muted/70 p-3 flex flex-col gap-1.5 overflow-y-auto">
        {draft.profiles.map((p) => {
          const isSelected = p.id === current?.id
          const isActive = p.id === draft.activeProfileId
          return (
            <button
              key={p.id}
              type="button"
              onClick={() => onSelectProfile(p.id)}
              className={clsx(
                'w-full flex items-center justify-between gap-2 px-3 py-2 rounded-xl text-left text-xs transition-colors cursor-pointer',
                isSelected
                  ? 'bg-surface border border-line/90 shadow-2xs font-medium text-ink'
                  : 'text-muted-ink hover:bg-surface-hover'
              )}
            >
              <div className="min-w-0">
                <div className="truncate">{p.label}</div>
                <div className="text-xs text-subtle-ink font-mono truncate">{p.model}</div>
              </div>
              {isActive && (
                <span
                  className="w-4 h-4 rounded-full bg-emerald-500 text-white flex items-center justify-center shrink-0"
                  title="当前默认使用"
                >
                  <Check className="w-2.5 h-2.5" />
                </span>
              )}
            </button>
          )
        })}

        <button
          type="button"
          onClick={onAddProfile}
          className="mt-2 flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl border border-dashed border-line-strong text-xs text-muted-ink hover:border-line-strong hover:text-ink cursor-pointer"
        >
          <Plus className="w-3.5 h-3.5" />
          <span>新增 API 渠道</span>
        </button>

        <button
          type="button"
          onClick={onOpenCcSwitchPicker}
          className="flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl border border-brand-border bg-brand-soft text-xs font-medium text-brand hover:bg-brand-soft-hover cursor-pointer transition-colors"
          title="扫描本机 CC Switch / Claude Code / Codex 配置并自选节点导入"
        >
          <Import className="w-3.5 h-3.5" />
          <span>从 CC Switch 选择导入</span>
        </button>
      </div>

      {current ? (
        <div className="flex-1 p-5 space-y-4 overflow-y-auto text-[13px]">
          <div className="flex items-center justify-between gap-2">
            <label className="inline-flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={draft.activeProfileId === current.id}
                onChange={() => setDraft({ ...draft, activeProfileId: current.id })}
                className="rounded border-line-strong text-brand"
              />
              <span className="font-medium text-secondary-ink">设为当前默认激活渠道</span>
            </label>

            <div className="flex items-center gap-3">
              <button
                type="button"
                disabled={profileProbe?.status === 'testing'}
                onClick={onTestProfile}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-line-strong bg-surface text-secondary-ink hover:bg-surface-hover disabled:opacity-50 cursor-pointer"
              >
                {profileProbe?.status === 'testing' ? (
                  <LoaderCircle className="w-3.5 h-3.5 animate-spin text-brand" />
                ) : (
                  <Activity className="w-3.5 h-3.5 text-brand" />
                )}
                <span>{profileProbe?.status === 'testing' ? '测试中…' : '测试连接'}</span>
              </button>
              <button
                type="button"
                onClick={onRemoveProfile}
                className="inline-flex items-center gap-1 text-rose-600 hover:text-rose-700 cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>删除此渠道</span>
              </button>
            </div>
          </div>

          {profileProbe && profileProbe.status !== 'testing' && (
            <div
              className={clsx(
                'rounded-lg px-3 py-2 text-xs border',
                profileProbe.status === 'ok'
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                  : 'bg-rose-50 border-rose-200 text-rose-800'
              )}
            >
              {profileProbe.status === 'ok'
                ? `✅ 连接成功 (${profileProbe.latencyMs}ms)${profileProbe.message ? ` · ${profileProbe.message}` : ''}`
                : `❌ 连接失败 (${profileProbe.latencyMs}ms)：${profileProbe.message || '请检查地址、Key 或模型名'}`}
            </div>
          )}

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block font-medium text-secondary-ink mb-1">渠道显示名称</label>
              <input
                type="text"
                value={current.label}
                onChange={(e) => onUpdateProfile({ label: e.target.value })}
                className="w-full px-3 py-2 rounded-lg border border-line focus:border-brand outline-none"
              />
            </div>
            <div>
              <label className="block font-medium text-secondary-ink mb-1">接口协议类型</label>
              <select
                value={current.protocol}
                onChange={(e) =>
                  onUpdateProfile({ protocol: e.target.value as 'openai' | 'anthropic' })
                }
                className="w-full px-3 py-2 rounded-lg border border-line focus:border-brand outline-none bg-surface"
              >
                <option value="openai">
                  OpenAI 兼容 (DeepSeek / Qwen / GPT / 中转 / Ollama)
                </option>
                <option value="anthropic">Anthropic 原生协议 (Claude)</option>
              </select>
            </div>
          </div>

          <div>
            <label className="block font-medium text-secondary-ink mb-1">Base URL</label>
            <input
              type="text"
              value={current.baseUrl}
              onChange={(e) => onUpdateProfile({ baseUrl: e.target.value })}
              placeholder={
                current.protocol === 'anthropic'
                  ? 'https://api.anthropic.com'
                  : 'https://api.openai.com/v1'
              }
              className="w-full px-3 py-2 rounded-lg border border-line font-mono focus:border-brand outline-none"
            />
            {current.protocol === 'anthropic' && (
              <div className="mt-1 text-xs text-subtle-ink">
                提示：Anthropic 协议会自动去除末尾 /v1，避免中转拼出 /v1/v1/messages。
              </div>
            )}
          </div>

          <div>
            <label className="block font-medium text-secondary-ink mb-1">API Key</label>
            <div className="relative flex items-center">
              <input
                type={showKey ? 'text' : 'password'}
                value={current.apiKey}
                onChange={(e) => onUpdateProfile({ apiKey: e.target.value })}
                placeholder="sk-..."
                className="w-full pl-3 pr-9 py-2 rounded-lg border border-line font-mono focus:border-brand outline-none"
              />
              <button
                type="button"
                onClick={onToggleShowKey}
                className="absolute right-2.5 text-subtle-ink hover:text-secondary-ink cursor-pointer"
              >
                {showKey ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block font-medium text-secondary-ink mb-1">
                主控模型名 (Model ID)
                {currentModels.length > 0 && (
                  <span className="ml-1.5 text-xs font-normal text-emerald-600">
                    已拉取 {currentModels.length} 个模型
                  </span>
                )}
              </label>
              <ModelComboInput
                value={current.model}
                onChange={(val) => onUpdateProfile({ model: val })}
                models={currentModels}
                loading={modelsLoading}
                error={modelsError}
                onRefresh={refreshCurrentModels}
                showRefreshButton
                placeholder="如 deepseek-chat / qwen-max / gpt-4o"
              />
            </div>
            <div>
              <label className="block font-medium text-secondary-ink mb-1">
                子任务 / 记忆蒸馏模型 <span className="text-subtle-ink font-normal">(可选)</span>
              </label>
              <ModelComboInput
                value={current.subagentModel ?? ''}
                onChange={(val) => onUpdateProfile({ subagentModel: val })}
                models={currentModels}
                loading={modelsLoading}
                error={modelsError}
                onRefresh={refreshCurrentModels}
                placeholder="如 qwen-turbo / gpt-4o-mini"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3 items-center pt-1">
            <div>
              <label className="block font-medium text-secondary-ink mb-1">最大输出 Tokens</label>
              <input
                type="number"
                min={1024}
                max={128000}
                value={current.maxOutputTokens ?? 16384}
                onChange={(e) =>
                  onUpdateProfile({ maxOutputTokens: Number(e.target.value) || 16384 })
                }
                className="w-full px-3 py-2 rounded-lg border border-line font-mono focus:border-brand outline-none"
              />
            </div>
            <div>
              <label className="block font-medium text-secondary-ink mb-1">上下文窗口上限</label>
              <input
                type="number"
                min={8192}
                max={1000000}
                value={current.contextWindowTokens ?? 64000}
                onChange={(e) =>
                  onUpdateProfile({ contextWindowTokens: Number(e.target.value) || 64000 })
                }
                className="w-full px-3 py-2 rounded-lg border border-line font-mono focus:border-brand outline-none"
              />
            </div>
          </div>

          <div className="rounded-xl border border-line bg-surface-muted/60 p-3 space-y-2">
            <div className="flex flex-wrap items-center gap-3">
              <span className="font-medium text-secondary-ink">看图能力</span>
              <select
                value={current.supportsVision === undefined ? 'auto' : current.supportsVision ? 'yes' : 'no'}
                onChange={(e) =>
                  onUpdateProfile({
                    supportsVision: e.target.value === 'auto' ? undefined : e.target.value === 'yes'
                  })
                }
                className="px-2 py-1 rounded-md border border-line bg-surface text-secondary-ink outline-none focus:border-brand"
              >
                <option value="auto">自动（按模型名猜）</option>
                <option value="yes">能看图</option>
                <option value="no">不能看图</option>
              </select>
              <button
                type="button"
                disabled={visionProbe?.status === 'testing'}
                onClick={onTestVision}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-line bg-surface text-secondary-ink hover:bg-surface-hover disabled:opacity-50 cursor-pointer"
              >
                {visionProbe?.status === 'testing' ? (
                  <LoaderCircle className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Eye className="w-3.5 h-3.5" />
                )}
                <span>{visionProbe?.status === 'testing' ? '测试中…' : '测试看图'}</span>
              </button>
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <span className="font-medium text-secondary-ink">生图能力</span>
              <select
                value={current.supportsImageGen === undefined ? 'auto' : current.supportsImageGen ? 'yes' : 'no'}
                onChange={(e) =>
                  onUpdateProfile({
                    supportsImageGen: e.target.value === 'auto' ? undefined : e.target.value === 'yes'
                  })
                }
                className="px-2 py-1 rounded-md border border-line bg-surface text-secondary-ink outline-none focus:border-brand"
              >
                <option value="auto">自动（按模型名猜）</option>
                <option value="yes">能出图</option>
                <option value="no">不能出图</option>
              </select>
              <span className="text-xs text-subtle-ink">
                只在没有配置「效果图 / 图生图 API」渠道时，才用这个模型直接出图
              </span>
            </div>
            {visionProbe && visionProbe.status !== 'testing' ? (
              <p className={clsx('text-xs', visionProbe.status === 'ok' ? 'text-emerald-700' : 'text-rose-600')}>
                {visionProbe.message}
                {visionProbe.latencyMs !== undefined ? `（${visionProbe.latencyMs}ms）` : ''}
              </p>
            ) : null}
            <p className="text-xs leading-relaxed text-subtle-ink">
              自己加载的模型名字猜不准时，点一次「测试看图」：会发一红一蓝两张测试图，两张都认对才算能看图，结果自动写进上面的选项。
              能看图时，读图纸截图、参考图、建模截图都直接交给它；不能看图时，交给「视觉模型」页配置的模型转述。
              生图能力没有探活（要真出一张图才准），按实际情况手选即可。
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-4 pt-1">
            <label className="inline-flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={Boolean(current.supportsThinking)}
                onChange={(e) => onUpdateProfile({ supportsThinking: e.target.checked })}
                className="rounded border-line-strong text-brand"
              />
              <span className="text-secondary-ink">支持深度思考 / Reasoning 分流</span>
            </label>
            {current.protocol === 'anthropic' ? (
              <>
                <label
                  className="inline-flex items-center gap-2 cursor-pointer"
                  title="若小中转或反代不识别 cache_control 字段返回 HTTP 400，请取消勾选"
                >
                  <input
                    type="checkbox"
                    checked={current.enablePromptCache !== false}
                    onChange={(e) => onUpdateProfile({ enablePromptCache: e.target.checked })}
                    className="rounded border-line-strong text-brand"
                  />
                  <span className="text-secondary-ink">启用 Prompt Caching (cache_control)</span>
                </label>
                <label className="inline-flex items-center gap-2">
                  <span className="text-muted-ink">鉴权请求头:</span>
                  <select
                    value={current.authStyle ?? 'auto'}
                    onChange={(e) =>
                      onUpdateProfile({
                        authStyle: e.target.value as 'auto' | 'bearer' | 'x-api-key'
                      })
                    }
                    className="px-2 py-1 rounded-md border border-line bg-surface text-secondary-ink outline-none focus:border-brand"
                  >
                    <option value="auto">自动兼容 (Bearer + x-api-key)</option>
                    <option value="bearer">Authorization: Bearer</option>
                    <option value="x-api-key">x-api-key</option>
                  </select>
                </label>
              </>
            ) : (
              <label
                className="inline-flex items-center gap-2 cursor-pointer"
                title="接入仅支持 /v1/responses 的 Codex 专用中转时勾选"
              >
                <input
                  type="checkbox"
                  checked={Boolean(current.useResponsesApi)}
                  onChange={(e) => onUpdateProfile({ useResponsesApi: e.target.checked })}
                  className="rounded border-line-strong text-brand"
                />
                <span className="text-secondary-ink">Codex Responses API</span>
              </label>
            )}
          </div>
        </div>
      ) : (
        <div className="flex-1 p-6 flex flex-col items-center justify-center text-center space-y-4 text-xs text-muted-ink">
          <div className="w-11 h-11 rounded-2xl bg-amber-50 border border-amber-200 flex items-center justify-center text-amber-600">
            <KeyRound className="w-5 h-5" />
          </div>
          <div className="space-y-1.5 max-w-md">
            <div className="text-sm font-semibold text-ink">请配置模型 API 渠道</div>
            <p className="text-subtle-ink leading-relaxed">
              启动时不预置空白模板。你可以一键从本机 CC Switch / Claude Code / Codex
              导入已有配置，或手动新增任意 OpenAI / Anthropic 兼容渠道。
            </p>
          </div>
          <div className="flex items-center gap-2.5 pt-1">
            <button
              type="button"
              onClick={onOpenCcSwitchPicker}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-brand text-white font-medium hover:bg-brand-hover cursor-pointer transition-colors"
            >
              <Import className="w-3.5 h-3.5" />
              <span>从 CC Switch 选择导入</span>
            </button>
            <button
              type="button"
              onClick={onAddProfile}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-line bg-surface text-secondary-ink font-medium hover:bg-surface-hover cursor-pointer transition-colors"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>手动新增渠道</span>
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
