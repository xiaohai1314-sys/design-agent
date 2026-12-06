import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ChevronDown, ScanEye, SlidersHorizontal, Star, Trash2, X } from 'lucide-react'
import {
  RENDER_CATEGORIES,
  buildRecognitionInstruction,
  composeRenderParams,
  countRenderSelection,
  emptyRenderSelection,
  loadRenderParamFavorites,
  parseRecognitionJson,
  renderCategoryDef,
  saveRenderParamFavorites,
  sanitizeRenderSelection,
  type RenderCategoryId,
  type RenderParamFavorite,
  type RenderParamSelection
} from '../renderParams'
import { AnchoredPopover } from './PromptTemplatePicker'
import { useWorkspaceStore } from '../store/useWorkspaceStore'

/** 可供识别的参考图（用户自己当场挂载/连入的图片，不涉及任何图库数据） */
export interface RecognitionRefImage {
  path: string
  name: string
}

/**
 * 「渲染器」按钮 + 参数面板（借鉴学长网页画布渲染器形态）：
 * 类型页签 + 参数开关行（选项点选/自定义文本）+ 已选芯片 + 收藏整套参数。
 * 确认只回调最终选择，参数串的存放/拼接由宿主负责（输入框定界段 / 画布节点字段）。
 */
export const RenderParamsButton: React.FC<{
  selection: RenderParamSelection
  onConfirm: (sel: RenderParamSelection) => void
  label?: string
  /** 可供识别的参考图（用户自己挂载的图片）；提供时面板底部出现「从参考图识别」区 */
  refImages?: RecognitionRefImage[]
}> = ({ selection, onConfirm, label = '渲染器', refImages }) => {
  const btnRef = React.useRef<HTMLButtonElement>(null)
  const [anchor, setAnchor] = useState<DOMRect | null>(null)
  const activeCount = countRenderSelection(selection)

  return (
    <>
      <button
        ref={btnRef}
        type="button"
        onClick={() => {
          if (btnRef.current) setAnchor(btnRef.current.getBoundingClientRect())
        }}
        className="inline-flex items-center gap-1 px-2 py-1 rounded-chip border border-line bg-surface text-xs text-muted-ink hover:text-ink hover:border-brand-border transition-colors cursor-pointer"
      >
        <SlidersHorizontal className="w-3.5 h-3.5" />
        {label}
        {activeCount > 0 && (
          <span className="px-1 rounded-full bg-brand text-white text-[10px] leading-4">
            {activeCount}
          </span>
        )}
      </button>
      {anchor && (
        <AnchoredPopover anchor={anchor} width={560} estHeight={520} onClose={() => setAnchor(null)}>
          <RenderParamsPanelBody
            initial={selection}
            refImages={refImages}
            onCancel={() => setAnchor(null)}
            onConfirm={(sel) => {
              onConfirm(sel)
              setAnchor(null)
            }}
          />
        </AnchoredPopover>
      )}
    </>
  )
}

const RenderParamsPanelBody: React.FC<{
  initial: RenderParamSelection
  onConfirm: (sel: RenderParamSelection) => void
  onCancel: () => void
  refImages?: RecognitionRefImage[]
}> = ({ initial, onConfirm, onCancel, refImages }) => {
  const [draft, setDraft] = useState<RenderParamSelection>(() =>
    sanitizeRenderSelection(initial)
  )
  const [expandedKey, setExpandedKey] = useState<string | null>(null)
  const [customText, setCustomText] = useState<Record<string, string>>({})
  const [favorites, setFavorites] = useState<RenderParamFavorite[]>(() =>
    loadRenderParamFavorites()
  )
  const [favName, setFavName] = useState('')

  const def = renderCategoryDef(draft.category)
  const composed = useMemo(() => composeRenderParams(draft), [draft])
  const selectedCount = countRenderSelection(draft)

  const setValue = (key: string, value: string): void => {
    setDraft((prev) => {
      const values = { ...prev.values }
      if (value.trim()) values[key] = value.trim()
      else delete values[key]
      return { ...prev, values }
    })
  }

  const applyFavorite = (fav: RenderParamFavorite): void => {
    setDraft(sanitizeRenderSelection(fav.selection))
    setExpandedKey(null)
  }

  const removeFavorite = (name: string): void => {
    const next = favorites.filter((f) => f.name !== name)
    setFavorites(next)
    saveRenderParamFavorites(next)
  }

  const saveFavorite = (): void => {
    const name = favName.trim()
    if (!name || selectedCount === 0) return
    const next = [
      ...favorites.filter((f) => f.name !== name),
      { name, selection: sanitizeRenderSelection(draft) }
    ]
    setFavorites(next)
    saveRenderParamFavorites(next)
    setFavName('')
  }

  return (
    // 外层是 flex 列：不加 min-h-0 时中间滚动区无法收缩，外层 overflow-hidden 会把底部操作区切掉
    <div className="flex flex-col min-h-0" style={{ maxHeight: '76vh' }}>
      <div className="flex items-center gap-2 px-3 py-2 border-b border-line shrink-0">
        <span className="text-xs font-medium text-ink">渲染器参数</span>
        <span className="text-[11px] text-subtle-ink">点选后拼入提示词，与手写内容分开管理</span>
        <div className="flex-1" />
        <button
          type="button"
          onClick={onCancel}
          className="p-1 rounded-chip text-muted-ink hover:text-ink cursor-pointer"
          title="关闭"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>

      <div className="px-3 pt-2 flex gap-1 flex-wrap shrink-0">
        {RENDER_CATEGORIES.map((c) => (
          <button
            key={c.id}
            type="button"
            onClick={() => {
              // 切类别时丢弃该类别不认识的值，避免旧专属字段计入选中数/被收藏
              setDraft((prev) => sanitizeRenderSelection({ category: c.id, values: prev.values }))
              setExpandedKey(null)
            }}
            className={`px-2 py-0.5 rounded-chip text-[11px] border transition-colors cursor-pointer ${
              draft.category === c.id
                ? 'bg-brand text-white border-brand'
                : 'border-line text-muted-ink hover:text-ink'
            }`}
          >
            {c.label}
          </button>
        ))}
      </div>

      {selectedCount > 0 && (
        <div className="px-3 pt-2 flex flex-wrap gap-1 shrink-0">
          {def.params
            .filter((p) => draft.values[p.key]?.trim())
            .map((p) => (
              <span
                key={p.key}
                className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-chip bg-brand-soft text-brand-deep text-[11px]"
              >
                {p.label}：{draft.values[p.key]}
                <button
                  type="button"
                  onClick={() => setValue(p.key, '')}
                  className="hover:text-ink cursor-pointer"
                  title="移除此参数"
                >
                  <X className="w-3 h-3" />
                </button>
              </span>
            ))}
        </div>
      )}

      <div className="overflow-y-auto min-h-0 flex-1 px-3 py-2 flex flex-col gap-1">
        {def.params.map((param) => {
          const value = draft.values[param.key] ?? ''
          const expanded = expandedKey === param.key
          const isCustom = Boolean(value) && !param.options.includes(value)
          return (
            <div key={param.key} className="border border-line rounded-chip overflow-hidden">
              <button
                type="button"
                onClick={() => setExpandedKey(expanded ? null : param.key)}
                className="w-full flex items-center gap-2 px-2 py-1.5 text-left cursor-pointer hover:bg-surface-hover transition-colors"
              >
                <span className="text-xs text-ink w-16 shrink-0">{param.label}</span>
                <span
                  className={`flex-1 text-xs truncate ${value ? 'text-brand-deep' : 'text-subtle-ink'}`}
                >
                  {value || '未选'}
                </span>
                <ChevronDown
                  className={`w-3.5 h-3.5 text-subtle-ink transition-transform ${expanded ? 'rotate-180' : ''}`}
                />
              </button>
              {expanded && (
                <div className="px-2 pb-2 flex flex-col gap-1.5">
                  <div className="flex flex-wrap gap-1">
                    {param.options.map((opt) => (
                      <button
                        key={opt}
                        type="button"
                        onClick={() => setValue(param.key, value === opt ? '' : opt)}
                        className={`px-2 py-0.5 rounded-chip text-[11px] border transition-colors cursor-pointer ${
                          value === opt
                            ? 'bg-brand text-white border-brand'
                            : 'border-line text-muted-ink hover:text-ink'
                        }`}
                      >
                        {opt}
                      </button>
                    ))}
                  </div>
                  <div className="flex items-center gap-1.5">
                    <input
                      value={customText[param.key] ?? (isCustom ? value : '')}
                      onChange={(e) =>
                        setCustomText((prev) => ({ ...prev, [param.key]: e.target.value }))
                      }
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault()
                          setValue(param.key, customText[param.key] ?? '')
                        }
                      }}
                      placeholder="自定义文本，填入后点右侧按钮"
                      className="flex-1 px-2 py-1 rounded-chip border border-line bg-surface text-xs text-ink outline-none placeholder:text-subtle-ink"
                    />
                    <button
                      type="button"
                      onClick={() => setValue(param.key, customText[param.key] ?? '')}
                      className="px-2 py-1 rounded-chip border border-line text-xs text-muted-ink hover:text-ink cursor-pointer"
                    >
                      填入
                    </button>
                    {value && (
                      <button
                        type="button"
                        onClick={() => setValue(param.key, '')}
                        className="px-2 py-1 rounded-chip border border-line text-xs text-muted-ink hover:text-ink cursor-pointer"
                      >
                        清除
                      </button>
                    )}
                  </div>
                </div>
              )}
            </div>
          )
        })}
      </div>

      {refImages && (
        <RecognitionSection
          refImages={refImages}
          category={draft.category}
          onApply={(sel) =>
            setDraft((prev) => ({
              category: prev.category,
              values: { ...prev.values, ...sel.values }
            }))
          }
        />
      )}

      <div className="px-3 py-2 border-t border-line flex flex-col gap-2 shrink-0">
        <div className="flex items-center gap-1.5 flex-wrap">
          <Star className="w-3.5 h-3.5 text-subtle-ink shrink-0" />
          {favorites.length === 0 && (
            <span className="text-[11px] text-subtle-ink">暂无收藏参数</span>
          )}
          {favorites.map((f) => (
            <span
              key={f.name}
              className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-chip border border-line text-[11px] text-muted-ink"
            >
              <button
                type="button"
                onClick={() => applyFavorite(f)}
                className="hover:text-ink cursor-pointer"
                title="套用这套参数"
              >
                {f.name}
              </button>
              <button
                type="button"
                onClick={() => removeFavorite(f.name)}
                className="hover:text-ink cursor-pointer"
                title="删除收藏"
              >
                <Trash2 className="w-3 h-3" />
              </button>
            </span>
          ))}
        </div>
        <div className="flex items-center gap-1.5">
          <input
            value={favName}
            onChange={(e) => setFavName(e.target.value)}
            placeholder="给当前参数起个名收藏…"
            className="flex-1 px-2 py-1 rounded-chip border border-line bg-surface text-xs text-ink outline-none placeholder:text-subtle-ink"
          />
          <button
            type="button"
            onClick={saveFavorite}
            disabled={!favName.trim() || selectedCount === 0}
            className="px-2 py-1 rounded-chip border border-line text-xs text-muted-ink hover:text-ink disabled:opacity-40 cursor-pointer"
          >
            收藏当前参数
          </button>
          <div className="flex-1" />
          <button
            type="button"
            onClick={() => setDraft(emptyRenderSelection(draft.category))}
            className="px-2 py-1 rounded-chip border border-line text-xs text-muted-ink hover:text-ink cursor-pointer"
          >
            清空
          </button>
          <button
            type="button"
            onClick={onCancel}
            className="px-2 py-1 rounded-chip border border-line text-xs text-muted-ink hover:text-ink cursor-pointer"
          >
            取消
          </button>
          <button
            type="button"
            onClick={() => onConfirm(sanitizeRenderSelection(draft))}
            className="px-3 py-1 rounded-chip bg-brand text-white text-xs font-medium hover:bg-brand-hover transition-colors cursor-pointer"
          >
            确认
          </button>
        </div>
        {composed && (
          <div className="text-[11px] text-subtle-ink truncate" title={composed}>
            将附加：{composed}
          </div>
        )}
      </div>
    </div>
  )
}

// ---------- 从参考图识别参数 ----------

type RecognitionStatus = 'idle' | 'running' | 'done' | 'error'

/**
 * 识别运行器：经既有智能体任务通道（store.sendMessage）发起专用任务——
 * 附用户自己的一张参考图 + 固定指令；随后轮询当前任务最新 assistant 回合，
 * 完成时取其文本走 parseRecognitionJson 回填。不新增任何 IPC。
 * 任务进行中（running）时拒绝并发发起，提示用户等当前任务结束。
 */
function useRenderRecognition(): {
  status: RecognitionStatus
  message: string
  recognize: (
    image: RecognitionRefImage,
    category: RenderCategoryId
  ) => Promise<RenderParamSelection | null>
} {
  const [status, setStatus] = useState<RecognitionStatus>('idle')
  const [message, setMessage] = useState('')
  const timerRef = useRef<number | null>(null)

  const stopTimer = useCallback(() => {
    if (timerRef.current) {
      window.clearInterval(timerRef.current)
      timerRef.current = null
    }
  }, [])

  useEffect(() => stopTimer, [stopTimer])

  const recognize = useCallback(
    async (
      image: RecognitionRefImage,
      category: RenderCategoryId
    ): Promise<RenderParamSelection | null> => {
      const state = useWorkspaceStore.getState()
      const taskId = state.activeTaskId
      if (taskId && state.slices[taskId]?.running) {
        setStatus('error')
        setMessage('当前任务还在执行中，等它完成后再识别')
        return null
      }
      setStatus('running')
      setMessage('已发起识别任务，等待模型回复…')
      const res = await state.sendMessage({
        text: buildRecognitionInstruction(category),
        attachments: [{ path: image.path, name: image.name, kind: 'image' }]
      })
      if (!res.ok) {
        setStatus('error')
        setMessage(res.error || '识别任务发起失败')
        return null
      }
      return new Promise<RenderParamSelection | null>((resolve) => {
        const deadline = Date.now() + 240_000
        const finish = (sel: RenderParamSelection | null) => {
          stopTimer()
          resolve(sel)
        }
        const tick = (): void => {
          const st = useWorkspaceStore.getState()
          const tid = st.activeTaskId
          const turns = tid ? (st.slices[tid]?.turns ?? []) : []
          const last = [...turns]
            .reverse()
            .find(
              (t): t is Extract<typeof t, { role: 'assistant' }> => t.role === 'assistant'
            )
          if (last?.status === 'completed') {
            const sel = parseRecognitionJson(last.content ?? '', category)
            if (sel) {
              setStatus('done')
              setMessage('识别完成，已回填到上方参数')
              finish(sel)
            } else {
              setStatus('error')
              setMessage('模型回复里没有可用的参数 JSON，可把回复粘贴到下方导入框重试')
              finish(null)
            }
          } else if (last?.status === 'error' || last?.status === 'aborted') {
            setStatus('error')
            setMessage('识别任务未完成，可重试或用下方导入框粘贴回复')
            finish(null)
          } else if (Date.now() > deadline) {
            setStatus('error')
            setMessage('识别超时，可把模型回复粘贴到下方导入框完成回填')
            finish(null)
          }
        }
        timerRef.current = window.setInterval(tick, 900)
        tick()
      })
    },
    [stopTimer]
  )

  return { status, message, recognize }
}

const RecognitionSection: React.FC<{
  refImages: RecognitionRefImage[]
  category: RenderCategoryId
  onApply: (sel: RenderParamSelection) => void
}> = ({ refImages, category, onApply }) => {
  const { status, message, recognize } = useRenderRecognition()
  const [pickedPath, setPickedPath] = useState<string>('')
  const [pasteText, setPasteText] = useState('')
  const [pasteMessage, setPasteMessage] = useState('')

  const picked =
    refImages.find((i) => i.path === pickedPath) ?? refImages[0]

  const handleRecognize = async (): Promise<void> => {
    if (!picked) return
    const sel = await recognize(picked, category)
    if (sel) onApply(sel)
  }

  const handleImport = (): void => {
    const sel = parseRecognitionJson(pasteText, category)
    if (sel) {
      onApply(sel)
      setPasteMessage('已导入并回填到上方参数')
    } else {
      setPasteMessage('没有解析出可用参数：需要包含参数键的 JSON 对象')
    }
  }

  return (
    <div className="px-3 py-2 border-t border-line flex flex-col gap-1.5">
      <div className="flex items-center gap-1.5">
        <ScanEye className="w-3.5 h-3.5 text-subtle-ink" />
        <span className="text-xs font-medium text-ink">从参考图识别参数</span>
        <span className="text-[11px] text-subtle-ink">用你刚挂载的图片，运行时发给视觉模型</span>
      </div>
      {refImages.length === 0 ? (
        <div className="text-[11px] text-subtle-ink">
          还没有可用的参考图：先在输入区挂载一张图片（或在画布上把图片连入本节点），再打开面板识别。
        </div>
      ) : (
        <>
          <div className="flex items-center gap-1.5 flex-wrap">
            {refImages.map((img) => (
              <button
                key={img.path}
                type="button"
                onClick={() => setPickedPath(img.path)}
                className={`px-2 py-0.5 rounded-chip text-[11px] border transition-colors cursor-pointer max-w-[180px] truncate ${
                  picked?.path === img.path
                    ? 'bg-brand text-white border-brand'
                    : 'border-line text-muted-ink hover:text-ink'
                }`}
                title={img.path}
              >
                {img.name}
              </button>
            ))}
            <button
              type="button"
              onClick={() => void handleRecognize()}
              disabled={!picked || status === 'running'}
              className="px-2 py-0.5 rounded-chip bg-brand text-white text-[11px] font-medium hover:bg-brand-hover disabled:opacity-40 transition-colors cursor-pointer"
            >
              {status === 'running' ? '识别中…' : '识别并回填'}
            </button>
          </div>
          {message && (
            <div
              className={`text-[11px] ${status === 'error' ? 'text-red-500' : 'text-brand-deep'}`}
            >
              {message}
            </div>
          )}
        </>
      )}
      <div className="flex items-start gap-1.5">
        <textarea
          value={pasteText}
          onChange={(e) => setPasteText(e.target.value)}
          rows={2}
          placeholder="导入识别结果：把模型回复的 JSON 粘贴到这里（识别失败时的兜底通道）"
          className="flex-1 px-2 py-1 rounded-chip border border-line bg-surface text-xs text-ink outline-none placeholder:text-subtle-ink resize-none"
        />
        <button
          type="button"
          onClick={handleImport}
          disabled={!pasteText.trim()}
          className="px-2 py-1 rounded-chip border border-line text-xs text-muted-ink hover:text-ink disabled:opacity-40 cursor-pointer"
        >
          导入
        </button>
      </div>
      {pasteMessage && <div className="text-[11px] text-brand-deep">{pasteMessage}</div>}
    </div>
  )
}
