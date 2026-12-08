import React, { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { History, Play, Trash2, X } from 'lucide-react'
import { imageChannelsOf } from '@shared/imageChannels'
import type { ImageGenChannel } from '@shared/protocol'
import { buildReusePlan, sizeRatioLabel, type ImageRecipe } from '../imageRecipes'
import {
  deleteRecipe,
  ensureRecipeTracker,
  getRecipes,
  subscribeRecipes
} from '../imageRecipeTracker'
import { matchImageChannel } from '../promptTemplates'
import { useWorkspaceStore } from '../store/useWorkspaceStore'
import { AnchoredPopover } from './PromptTemplatePicker'
import { Thumb } from './canvas/CanvasParts'

/**
 * 一键同款的渠道切换（与模版绑定同一套逻辑）：先按配方记录的渠道名精确匹配，
 * 匹配不到再按模型名找同名渠道；命中且非主渠道时只覆盖当次生成，不改全局主渠道。
 * 返回提示文案（null = 无需提示，配方没记渠道/模型）。
 */
export function useRecipeChannelSwitch(): (recipe: ImageRecipe) => Promise<string | null> {
  const modelSettings = useWorkspaceStore((s) => s.modelSettings)
  const setPendingImageChannelId = useWorkspaceStore((s) => s.setPendingImageChannelId)
  return async (recipe: ImageRecipe): Promise<string | null> => {
    if (!recipe.channelName && !recipe.model) return null
    if (!modelSettings?.imageGen?.enabled) return '生图未启用，未切换渠道'
    const imageGen = modelSettings.imageGen
    const channels = imageChannelsOf(imageGen).filter((c) => c.enabled)
    let matched: ImageGenChannel | null = null
    if (recipe.channelName) {
      matched = channels.find((c) => c.name === recipe.channelName) ?? null
    }
    if (!matched && recipe.model) {
      matched = matchImageChannel(channels, recipe.model)
    }
    if (!matched) {
      return `配方渠道「${recipe.channelName ?? recipe.model}」未启用或不存在，未切换`
    }
    if (channels[0]?.id === matched.id) {
      // 显式清空之前可能选中的备用渠道单次覆盖，避免残留
      setPendingImageChannelId(null)
      return null
    }
    // 只覆盖当次生成，不改全局主渠道（一键同款不应静默改写用户设置）
    setPendingImageChannelId(matched.id)
    return `本轮将优先使用「${matched.name}」（${matched.model}），不改全局主渠道`
  }
}

function statusChip(recipe: ImageRecipe): { label: string; cls: string } {
  if (recipe.status === 'success') return { label: '已完成', cls: 'bg-emerald-50 text-emerald-700' }
  if (recipe.status === 'failed') return { label: '未出图', cls: 'bg-rose-50 text-rose-600' }
  return { label: '进行中', cls: 'bg-amber-50 text-amber-700' }
}

function formatRecipeTime(ts: number): string {
  const d = new Date(ts)
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${d.getMonth() + 1}/${d.getDate()} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

/**
 * 「生图历史」按钮 + 配方列表弹层（对话生图区与画布工具栏共用）：
 * 按时间倒序列出配方（缩略图/模版名/渠道模型/状态），每条可一键同款与删除。
 * 同款的实际回填由宿主 onReuse 完成（对话侧填输入框+挂附件；画布侧新建生图节点），
 * 本组件只负责列表、探活参考图存在性与结果文案展示。同款只回填、不自动发送。
 */
export const RecipeHistoryButton: React.FC<{
  label?: string
  onReuse: (recipe: ImageRecipe) => Promise<string>
}> = ({ label = '生图历史', onReuse }) => {
  const btnRef = useRef<HTMLButtonElement>(null)
  const [anchor, setAnchor] = useState<DOMRect | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)
  const recipes = useSyncExternalStore(subscribeRecipes, getRecipes)

  useEffect(() => {
    ensureRecipeTracker()
  }, [])

  const handleReuse = async (recipe: ImageRecipe): Promise<void> => {
    setBusyId(recipe.id)
    try {
      const msg = await onReuse(recipe)
      setNotice(msg)
    } catch (err) {
      setNotice(err instanceof Error ? err.message : String(err))
    } finally {
      setBusyId(null)
    }
  }

  return (
    <>
      <button
        ref={btnRef}
        type="button"
        onClick={() => {
          setNotice(null)
          setAnchor(btnRef.current?.getBoundingClientRect() ?? null)
        }}
        className="inline-flex items-center gap-1 px-2 py-1 rounded-chip border border-line bg-surface text-xs text-secondary-ink hover:bg-surface-hover cursor-pointer"
        title="查看历史生图配方，一键同款复现"
      >
        <History className="w-3.5 h-3.5" />
        {label}
        {recipes.length > 0 && <span className="text-subtle-ink">{recipes.length}</span>}
      </button>
      {anchor && (
        <AnchoredPopover anchor={anchor} width={380} estHeight={430} onClose={() => setAnchor(null)}>
          <div className="flex items-center justify-between px-3 py-2 border-b border-line">
            <span className="text-xs font-semibold text-ink">生图历史（配方）</span>
            <button
              type="button"
              onClick={() => setAnchor(null)}
              className="p-1 rounded text-muted-ink hover:text-ink cursor-pointer"
              title="关闭"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
          <div className="flex-1 min-h-0 overflow-y-auto">
            {recipes.length === 0 ? (
              <div className="px-3 py-6 text-xs text-subtle-ink text-center">
                还没有生图记录。在生图模式发图或运行画布生图节点后，配方会自动留存在这里。
              </div>
            ) : (
              recipes.map((recipe) => {
                const chip = statusChip(recipe)
                const thumbPath = recipe.resultPaths[0] ?? recipe.refPaths[0]
                const title =
                  recipe.templateName ||
                  (recipe.finalPrompt ?? recipe.prompt).split('\n')[0].slice(0, 42)
                const meta = [
                  recipe.channelName || recipe.model
                    ? `${recipe.channelName ?? ''}${recipe.model ? ` / ${recipe.model}` : ''}`
                    : '渠道未记录',
                  recipe.size
                    ? `${recipe.size}${sizeRatioLabel(recipe.size) ? `（${sizeRatioLabel(recipe.size)}）` : ''}`
                    : null,
                  recipe.source === 'canvas' ? '画布节点' : '对话生图',
                  formatRecipeTime(recipe.createdAt)
                ]
                  .filter(Boolean)
                  .join(' · ')
                return (
                  <div
                    key={recipe.id}
                    className="flex gap-2.5 px-3 py-2 border-b border-line/60 last:border-b-0"
                  >
                    <Thumb path={thumbPath} className="w-14 h-11 rounded shrink-0" alt={title} />
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span className="text-xs font-medium text-ink truncate" title={title}>
                          {title}
                        </span>
                        <span
                          className={`shrink-0 px-1 py-px rounded text-[10px] ${chip.cls}`}
                        >
                          {chip.label}
                        </span>
                      </div>
                      <div className="text-[11px] text-subtle-ink truncate" title={meta}>
                        {meta}
                      </div>
                      <div className="flex items-center gap-1.5 mt-1">
                        <button
                          type="button"
                          disabled={recipe.status === 'pending' || busyId === recipe.id}
                          onClick={() => void handleReuse(recipe)}
                          className="inline-flex items-center gap-1 px-2 py-0.5 rounded-chip bg-brand text-white text-[11px] font-medium hover:bg-brand-hover disabled:opacity-40 cursor-pointer"
                          title="把这条配方的提示词/渠道/参考图回填，确认后再发送"
                        >
                          <Play className="w-3 h-3" />
                          一键同款
                        </button>
                        <button
                          type="button"
                          onClick={() => deleteRecipe(recipe.id)}
                          className="inline-flex items-center gap-1 px-2 py-0.5 rounded-chip border border-line text-[11px] text-muted-ink hover:text-rose-600 cursor-pointer"
                          title="删除这条配方记录（不删图片文件）"
                        >
                          <Trash2 className="w-3 h-3" />
                          删除
                        </button>
                      </div>
                    </div>
                  </div>
                )
              })
            )}
          </div>
          {notice && (
            <div className="px-3 py-2 border-t border-line text-[11px] text-brand-deep bg-brand-soft/40">
              {notice}
            </div>
          )}
        </AnchoredPopover>
      )}
    </>
  )
}
