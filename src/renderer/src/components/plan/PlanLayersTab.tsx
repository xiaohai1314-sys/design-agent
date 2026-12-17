import React from 'react'
import clsx from 'clsx'
import { RotateCcw, Search } from 'lucide-react'
import type { CalibrationLayerTemplate } from '@shared/ipc'
import { LAYER_ROLES, type ReviewPrep } from '../planReviewModel'

interface PlanLayersTabProps {
  prep: ReviewPrep
  layerTemplates?: CalibrationLayerTemplate[]
  layerRoles: Record<string, string>
  setLayerRoles: (
    r: Record<string, string> | ((prev: Record<string, string>) => Record<string, string>)
  ) => void
  tplNameDraft: string
  setTplNameDraft: (s: string | ((prev: string) => string)) => void
  onSaveLayerTemplate?: (name: string, roles: Record<string, string>) => Promise<void>
  setToast: (t: string | null) => void
  layerFilter: string
  setLayerFilter: React.Dispatch<React.SetStateAction<string>>
  activeHighlightLayer: string | null
  pinnedLayer: string | null
  setHoveredLayer: (s: string | null | ((cur: string | null) => string | null)) => void
  setPinnedLayer: (s: string | null | ((cur: string | null) => string | null)) => void
  submitting: boolean
  handleReextract: () => Promise<void>
}

export const PlanLayersTab: React.FC<PlanLayersTabProps> = ({
  prep,
  layerTemplates,
  layerRoles,
  setLayerRoles,
  tplNameDraft,
  setTplNameDraft,
  onSaveLayerTemplate,
  setToast,
  layerFilter,
  setLayerFilter,
  activeHighlightLayer,
  pinnedLayer,
  setHoveredLayer,
  setPinnedLayer,
  submitting,
  handleReextract
}) => (
              <div className="space-y-2.5">
                <div className="text-subtle-ink leading-relaxed">
                  鼠标悬停任意图层可在画布上红线高亮对应图元，点击图元名可锁定高亮；改完用途后点下方重新识别。
                </div>
                {layerTemplates && layerTemplates.length > 0 && (
                  <div className="rounded-lg border border-line bg-surface-muted/80 p-2 space-y-1.5">
                    <div className="text-[11px] font-semibold text-secondary-ink">快速套用图层模板</div>
                    <div className="flex flex-wrap gap-1">
                      {layerTemplates.map((tpl) => (
                        <button
                          key={tpl.id}
                          type="button"
                          onClick={() => {
                            setLayerRoles((prev) => {
                              const next = { ...prev }
                              const upperMap = new Map(Object.entries(tpl.roles).map(([k, v]) => [k.toUpperCase(), v]))
                              for (const l of prep.layers) {
                                const hit = tpl.roles[l.name] ?? upperMap.get(l.name.toUpperCase())
                                if (hit) next[l.name] = hit
                              }
                              return next
                            })
                            setToast(`已套用模板「${tpl.name}」`)
                          }}
                          className="px-2 py-0.5 rounded bg-surface border border-line text-[11px] hover:border-brand hover:text-brand cursor-pointer"
                        >
                          {tpl.name}
                        </button>
                      ))}
                    </div>
                    {onSaveLayerTemplate && (
                      <div className="flex items-center gap-1 pt-1">
                        <input
                          value={tplNameDraft}
                          onChange={(e) => setTplNameDraft(e.target.value)}
                          placeholder="保存当前映射为模板名…"
                          className="flex-1 min-w-0 px-2 py-1 rounded border border-line-strong bg-surface text-[11px]"
                        />
                        <button
                          type="button"
                          disabled={!tplNameDraft.trim()}
                          onClick={() => {
                            const name = tplNameDraft.trim()
                            if (!name) return
                            void onSaveLayerTemplate(name, layerRoles).then(() => {
                              setTplNameDraft('')
                              setToast(`已保存图层模板「${name}」`)
                            })
                          }}
                          className="px-2 py-1 rounded bg-brand text-white text-[11px] disabled:opacity-40 cursor-pointer shrink-0"
                        >
                          存模板
                        </button>
                      </div>
                    )}
                  </div>
                )}
                <div className="relative">
                  <Search className="w-3 h-3 text-subtle-ink absolute left-2.5 top-2" />
                  <input
                    type="text"
                    value={layerFilter}
                    onChange={(e) => setLayerFilter(e.target.value)}
                    placeholder="搜索图层名…"
                    className="w-full pl-7 pr-2 py-1.5 rounded-md border border-line bg-surface text-[11px] outline-none focus:border-brand"
                  />
                </div>
                <div className="space-y-1">
                  {(() => {
                    const q = layerFilter.trim().toLowerCase()
                    const shown = q ? prep.layers.filter((l) => l.name.toLowerCase().includes(q)) : prep.layers
                    if (q && shown.length === 0) {
                      return <div className="text-subtle-ink text-[11px] px-1 py-1">无匹配图层</div>
                    }
                    return shown.map((layer) => {
                    const hasVec = Boolean(prep.layer_vectors?.[layer.name]?.length)
                    const isHi = activeHighlightLayer === layer.name
                    return (
                      <div
                        key={layer.name}
                        onMouseEnter={() => hasVec && setHoveredLayer(layer.name)}
                        onMouseLeave={() => setHoveredLayer((cur) => (cur === layer.name ? null : cur))}
                        className={clsx(
                          'flex items-center gap-1.5 px-1.5 py-1 rounded-md transition-colors',
                          isHi ? 'bg-rose-50 ring-1 ring-rose-300' : 'hover:bg-surface-hover'
                        )}
                      >
                        <button
                          type="button"
                          onClick={() => hasVec && setPinnedLayer((cur) => (cur === layer.name ? null : layer.name))}
                          title={hasVec ? '悬停高亮，点击锁定/取消红线高亮' : layer.name}
                          className={clsx(
                            'flex-1 text-left truncate text-xs cursor-pointer',
                            isHi ? 'text-rose-700 font-semibold' : 'text-secondary-ink'
                          )}
                        >
                          {pinnedLayer === layer.name ? '● ' : ''}
                          {layer.name}
                        </button>
                        <span className="text-subtle-ink w-9 text-right text-[11px]">{layer.count || ''}</span>
                        <select
                          value={layerRoles[layer.name] ?? ''}
                          onChange={(e) => setLayerRoles((m) => ({ ...m, [layer.name]: e.target.value }))}
                          className={clsx('w-24 px-1 py-0.5 rounded border text-[11px]', layerRoles[layer.name] ? 'border-brand-border bg-brand-soft' : 'border-line-strong')}
                        >
                          {LAYER_ROLES.map((role) => (
                            <option key={role.value} value={role.value}>
                              {role.label}
                            </option>
                          ))}
                        </select>
                      </div>
                      )
                    })
                  })()}
                </div>
                <button type="button" disabled={submitting} onClick={() => void handleReextract()} className="w-full inline-flex items-center justify-center gap-1.5 py-1.5 rounded-lg bg-shade-strong text-white disabled:opacity-40 cursor-pointer">
                  <RotateCcw className="w-3.5 h-3.5" />
                  按这些图层重新识别
                </button>
              </div>
)
