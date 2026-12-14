import { useState } from 'react'
import { ExternalLink, Eye, EyeOff, Search } from 'lucide-react'
import type { ModelSettingsState } from '@shared/ipc'

export interface WebSearchTabProps {
  draft: ModelSettingsState
  setDraft: (draft: ModelSettingsState) => void
}

type TestState = {
  ok: boolean
  provider?: string
  results?: Array<{ title: string; url: string; snippet: string }>
  error?: string
}

/** 设置 → 联网搜索通道 */
export function WebSearchTab({ draft, setDraft }: WebSearchTabProps): React.JSX.Element {
  const [showKey, setShowKey] = useState(false)
  const [testQuery, setTestQuery] = useState('建筑设计 防火规范 最新版')
  const [testing, setTesting] = useState(false)
  const [testResult, setTestResult] = useState<TestState | null>(null)

  const provider = draft.webSearch?.provider ?? 'duckduckgo'

  const runTest = async (): Promise<void> => {
    if (testing) return
    setTesting(true)
    setTestResult(null)
    try {
      const res = await window.designAgent.webSearch.test({
        query: testQuery,
        config: draft.webSearch
      })
      setTestResult(res)
    } catch (err) {
      setTestResult({ ok: false, error: err instanceof Error ? err.message : String(err) })
    } finally {
      setTesting(false)
    }
  }

  return (
    <div className="flex-1 p-6 space-y-4 overflow-y-auto text-[13px]">
      <div className="p-3.5 rounded-xl bg-sky-50/70 border border-sky-100 text-sky-900 leading-relaxed">
        挂载 <code className="font-mono">web_search</code>{' '}
        工具后，即使使用普通自定义大模型 API，智能体（及子任务）也可实时搜索最新材料工艺参数、设计案例或公开条文。默认使用免
        Key 的 DuckDuckGo 通道（国内被反爬拦截时自动回退 Bing 中国站），也可按需切换为 Tavily 或博查（Bocha）API。
      </div>

      <label className="inline-flex items-center gap-2 cursor-pointer">
        <input
          type="checkbox"
          checked={draft.webSearch?.enabled ?? true}
          onChange={(e) =>
            setDraft({
              ...draft,
              webSearch: {
                provider,
                apiKey: draft.webSearch?.apiKey ?? '',
                enabled: e.target.checked
              }
            })
          }
          className="w-4 h-4 rounded accent-[#1F4E5F]"
        />
        <span className="font-semibold text-ink">启用联网搜索工具 (web_search)</span>
      </label>

      <div>
        <label className="block font-medium text-secondary-ink mb-1">搜索引擎通道</label>
        <select
          value={provider}
          onChange={(e) => {
            const nextProvider = e.target.value as 'duckduckgo' | 'bing' | 'tavily' | 'bocha'
            setDraft({
              ...draft,
              webSearch: {
                enabled: draft.webSearch?.enabled ?? true,
                // 切换服务商必须清空 Key：脱敏值保留会被 restoreSecrets 原样回填，
                // 把 A 厂商的 Key 发往 B 厂商服务器（跨厂商泄露）
                apiKey: draft.webSearch?.provider === nextProvider ? (draft.webSearch?.apiKey ?? '') : '',
                provider: nextProvider
              }
            })
          }}
          className="w-full px-3 py-2 rounded-lg border border-line bg-surface outline-none focus:border-brand"
        >
          <option value="duckduckgo">DuckDuckGo HTML（免费免 API Key，被拦截时自动回退 Bing）</option>
          <option value="bing">Bing 中国站（免费免 API Key，国内可直连）</option>
          <option value="tavily">Tavily Search API（需填写 API Key）</option>
          <option value="bocha">博查 Bocha AI Search（国内中文检索佳，需 Key）</option>
        </select>
        {provider === 'duckduckgo' && (
          <div className="mt-1.5 text-xs text-amber-700 leading-relaxed">
            国内网络直连 DuckDuckGo 常被反爬拦截或超时；被拦截时会自动改用 Bing 中国站。若两条都失败，请改用博查或
            Tavily 并填入对应 Key。
          </div>
        )}
      </div>

      {(provider === 'tavily' || provider === 'bocha') && (
        <div>
          <label className="block font-medium text-secondary-ink mb-1">搜索服务 API Key</label>
          <div className="relative">
            <input
              type={showKey ? 'text' : 'password'}
              value={draft.webSearch?.apiKey ?? ''}
              onChange={(e) =>
                setDraft({
                  ...draft,
                  webSearch: {
                    ...draft.webSearch!,
                    apiKey: e.target.value
                  }
                })
              }
              placeholder="tvly-... / sk-..."
              className="w-full px-3 py-2 pr-10 rounded-lg border border-line font-mono outline-none focus:border-brand"
            />
            <button
              type="button"
              onClick={() => setShowKey((v) => !v)}
              title={showKey ? '隐藏 Key' : '显示 Key'}
              className="absolute right-2 top-1/2 -translate-y-1/2 p-1 rounded text-subtle-ink hover:text-ink hover:bg-surface-hover cursor-pointer"
            >
              {showKey ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
            </button>
          </div>
        </div>
      )}

      <div className="rounded-xl border border-line p-3.5 space-y-2">
        <div className="font-semibold text-ink">测试搜索</div>
        <div className="text-xs text-subtle-ink leading-relaxed">
          用当前草稿配置真实发起一次检索，确认 Key 与网络可用（无需先保存）。
        </div>
        <div className="flex items-center gap-2">
          <input
            type="text"
            value={testQuery}
            onChange={(e) => setTestQuery(e.target.value)}
            placeholder="输入测试关键词"
            className="flex-1 px-2.5 py-1.5 rounded-lg border border-line text-xs outline-none focus:border-brand"
          />
          <button
            type="button"
            disabled={testing || !testQuery.trim()}
            onClick={() => void runTest()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-shade-strong text-white text-xs font-medium disabled:opacity-50 cursor-pointer"
          >
            <Search className="w-3.5 h-3.5" />
            <span>{testing ? '检索中…' : '测试搜索'}</span>
          </button>
        </div>
        {testResult && (
          <div className="text-xs leading-relaxed">
            {testResult.ok ? (
              <div className="space-y-1">
                <div className="text-emerald-700">
                  检索成功 · 实际通道 {testResult.provider} · {testResult.results?.length ?? 0} 条结果
                </div>
                {(testResult.results ?? []).slice(0, 3).map((r, i) => (
                  <a
                    key={i}
                    href={r.url}
                    target="_blank"
                    rel="noreferrer"
                    className="flex items-center gap-1 text-sky-700 hover:underline truncate"
                    title={r.url}
                  >
                    <ExternalLink className="w-3 h-3 shrink-0" />
                    <span className="truncate">{r.title || r.url}</span>
                  </a>
                ))}
              </div>
            ) : (
              <div className="text-rose-600">检索失败：{testResult.error ?? '未知错误'}</div>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
