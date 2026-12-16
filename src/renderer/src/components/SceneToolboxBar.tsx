import React, { useEffect, useMemo, useState } from 'react'
import {
  ArrowLeft,
  ChevronDown,
  Compass,
  FileSpreadsheet,
  FileText,
  Paperclip,
  Presentation,
  Search,
  Send,
  Sparkles,
  Upload,
  Wand2,
  X
} from 'lucide-react'
import clsx from 'clsx'
import type { AgentAttachment, SceneParam } from '@shared/protocol'
import {
  FEATURE_CATALOG,
  FEATURE_CATEGORIES,
  FEATURE_FORMS,
  composeFeatureSubmission,
  filterFeatures,
  validateFeatureDraft,
  type FeatureCatalogItem,
  type FeatureFormDraft,
  type FeatureSubmission
} from '../features/taskForm/compose'
import { loadFeatureDrafts, saveFeatureDrafts } from '../features/taskForm/draftStorage'
import { FeatureCover } from './ui/FeatureCover'
import { EmptyState } from './ui/EmptyState'
import { Button } from './ui/Button'

export interface ScenePresetParamDef {
  name: string
  options: string[]
  defaultValue: string
}

export interface SceneToolboxPreset {
  id: string
  category: string
  title: string
  desc: string
  prompt: string
  params: ScenePresetParamDef[]
  /** 来自任务目录时透传的场景参数（featureCode / skills / templates 等），微调路径必须原样带给运行时 */
  sceneParam?: SceneParam
}

const CATEGORY_STYLE: Record<string, { badge: string; icon: React.FC<{ className?: string }> }> = {
  策划: { badge: 'bg-sky-50 text-sky-700 border-sky-200/70', icon: Compass },
  概念方案: { badge: 'bg-indigo-50 text-indigo-700 border-indigo-200/70', icon: Sparkles },
  深化建模: { badge: 'bg-violet-50 text-violet-700 border-violet-200/70', icon: FileSpreadsheet },
  生图: { badge: 'bg-amber-50 text-amber-700 border-amber-200/70', icon: Wand2 },
  汇报: { badge: 'bg-emerald-50 text-emerald-700 border-emerald-200/70', icon: Presentation },
  施工: { badge: 'bg-orange-50 text-orange-700 border-orange-200/70', icon: FileText },
  评审: { badge: 'bg-rose-50 text-rose-700 border-rose-200/70', icon: FileText },
  检索: { badge: 'bg-teal-50 text-teal-700 border-teal-200/70', icon: Search }
}

export const FunctionToolChips: React.FC<{
  preset: SceneToolboxPreset
  paramValues: Record<string, string>
  onChangeParam: (name: string, val: string) => void
  onClear: () => void
}> = ({ preset, paramValues, onChangeParam, onClear }) => {
  const [openKey, setOpenKey] = useState<string | null>(null)

  return (
    <div className="flex items-center gap-1.5 flex-wrap py-1">
      <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-lg bg-brand text-white text-xs font-medium">
        <span>{preset.title}</span>
        <button
          type="button"
          onClick={onClear}
          title="退出场景工具"
          className="hover:text-white/75 cursor-pointer"
        >
          <X className="w-3 h-3" />
        </button>
      </span>

      {preset.params.map((p) => {
        const cur = paramValues[p.name] || p.defaultValue
        const isOpen = openKey === p.name
        return (
          <div key={p.name} className="relative">
            <button
              type="button"
              onClick={() => setOpenKey(isOpen ? null : p.name)}
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg border border-brand-border bg-brand-soft text-xs text-brand-deep hover:bg-brand-soft-hover cursor-pointer transition-colors"
            >
              <span className="text-brand/80">{p.name}:</span>
              <span className="font-medium">{cur}</span>
              <ChevronDown className="w-3 h-3 text-brand/70" />
            </button>

            {isOpen && (
              <>
                <div className="fixed inset-0 z-30" onClick={() => setOpenKey(null)} />
                <div className="absolute left-0 bottom-7 z-40 min-w-32 rounded-xl border border-line bg-surface shadow-xl p-1 space-y-0.5">
                  {p.options.map((opt) => (
                    <button
                      key={opt}
                      type="button"
                      onClick={() => {
                        onChangeParam(p.name, opt)
                        setOpenKey(null)
                      }}
                      className={clsx(
                        'w-full px-2.5 py-1 rounded-lg text-left text-xs cursor-pointer transition-colors',
                        cur === opt
                          ? 'bg-brand-soft text-brand font-semibold'
                          : 'text-secondary-ink hover:bg-surface-hover'
                      )}
                    >
                      {opt}
                    </button>
                  ))}
                </div>
              </>
            )}
          </div>
        )
      })}
    </div>
  )
}

interface ToolboxPanelProps {
  initialFeatureCode?: string | null
  onClearInitialFeature?: () => void
  onBack?: () => void
  onSubmitFeature: (submission: FeatureSubmission) => Promise<void>
  onFillComposer: (submission: FeatureSubmission) => Promise<void>
}

export const ToolboxPanel: React.FC<ToolboxPanelProps> = ({
  initialFeatureCode,
  onClearInitialFeature,
  onBack,
  onSubmitFeature,
  onFillComposer
}) => {
  const [category, setCategory] = useState<string>('全部')
  const [searchQuery, setSearchQuery] = useState('')
  const [selectedFeature, setSelectedFeature] = useState<FeatureCatalogItem | null>(null)
  const [openedDirectly, setOpenedDirectly] = useState(false)
  const [draftsByCode, setDraftsByCode] = useState<Record<string, FeatureFormDraft>>(() =>
    loadFeatureDrafts()
  )
  const [missingCodes, setMissingCodes] = useState<string[]>([])
  const [submitting, setSubmitting] = useState(false)

  const draft: FeatureFormDraft = selectedFeature
    ? (draftsByCode[selectedFeature.featureCode] ?? { fields: {} })
    : { fields: {} }

  useEffect(() => {
    saveFeatureDrafts(draftsByCode)
  }, [draftsByCode])

  const updateDraft = (updater: (prev: FeatureFormDraft) => FeatureFormDraft): void => {
    if (!selectedFeature) return
    const code = selectedFeature.featureCode
    setDraftsByCode((prev) => ({
      ...prev,
      [code]: updater(prev[code] ?? { fields: {} })
    }))
  }

  useEffect(() => {
    if (!initialFeatureCode) return
    const found = FEATURE_CATALOG.find((f) => f.featureCode === initialFeatureCode)
    if (found) {
      setSelectedFeature(found)
      setOpenedDirectly(true)
      setMissingCodes([])
    }
    onClearInitialFeature?.()
  }, [initialFeatureCode, onClearInitialFeature])

  const openFeatureForm = (feature: FeatureCatalogItem): void => {
    setSelectedFeature(feature)
    setOpenedDirectly(false)
    setMissingCodes([])
  }

  const categoryCounts = useMemo(() => {
    const counts: Record<string, number> = { 全部: FEATURE_CATALOG.length, 推荐: 0 }
    for (const item of FEATURE_CATALOG) {
      if (item.recommendTab) counts['推荐'] = (counts['推荐'] ?? 0) + 1
      counts[item.category] = (counts[item.category] ?? 0) + 1
    }
    return counts
  }, [])

  const filtered = useMemo(
    () => filterFeatures(FEATURE_CATALOG, category, searchQuery),
    [category, searchQuery]
  )

  if (selectedFeature) {
    const fields = [...(FEATURE_FORMS[selectedFeature.featureCode]?.fields ?? [])].sort(
      (a, b) => a.order - b.order
    )
    const style = CATEGORY_STYLE[selectedFeature.category] ?? CATEGORY_STYLE['策划']
    const Icon = style.icon

    const updateFieldText = (code: string, text: string): void => {
      updateDraft((prev) => ({
        fields: {
          ...prev.fields,
          [code]: {
            text,
            attachments: prev.fields[code]?.attachments ?? []
          }
        }
      }))
      setMissingCodes((prev) => prev.filter((c) => c !== code))
    }

    const pickFieldFiles = async (code: string): Promise<void> => {
      const picked = await window.designAgent.agent.pickFiles()
      if (picked.length === 0) return
      updateDraft((prev) => {
        const curFiles = prev.fields[code]?.attachments ?? []
        const seen = new Set(curFiles.map((a) => a.path))
        const nextFiles: AgentAttachment[] = [...curFiles, ...picked.filter((p) => !seen.has(p.path))]
        return {
          fields: {
            ...prev.fields,
            [code]: {
              text: prev.fields[code]?.text ?? '',
              attachments: nextFiles
            }
          }
        }
      })
      setMissingCodes((prev) => prev.filter((c) => c !== code))
    }

    const removeFieldFile = (code: string, path: string): void => {
      updateDraft((prev) => {
        const cur = prev.fields[code]
        if (!cur) return prev
        return {
          fields: {
            ...prev.fields,
            [code]: {
              ...cur,
              attachments: cur.attachments.filter((a) => a.path !== path)
            }
          }
        }
      })
    }

    const handleFormAction = async (mode: 'submit' | 'fill'): Promise<void> => {
      const missing = validateFeatureDraft(fields, draft)
      if (missing.length > 0) {
        setMissingCodes(missing)
        return
      }
      const submission = composeFeatureSubmission(selectedFeature, fields, draft)
      setSubmitting(true)
      try {
        if (mode === 'submit') {
          await onSubmitFeature(submission)
        } else {
          await onFillComposer(submission)
        }
      } finally {
        setSubmitting(false)
      }
    }

    return (
      <div className="flex-1 overflow-y-auto px-6 py-6 bg-canvas">
        <div className="max-w-3xl mx-auto space-y-5">
          <button
            type="button"
            onClick={() => {
              if (openedDirectly && onBack) {
                setSelectedFeature(null)
                setOpenedDirectly(false)
                onBack()
              } else {
                setSelectedFeature(null)
              }
            }}
            className="inline-flex items-center gap-1.5 text-xs text-muted-ink hover:text-ink cursor-pointer transition-colors"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>{openedDirectly && onBack ? '返回' : `返回 ${FEATURE_CATALOG.length} 项任务目录`}</span>
          </button>

          <div className="rounded-card border border-line bg-surface p-4 flex items-start justify-between gap-4 shadow-2xs">
            <div className="space-y-1.5">
              <div className="flex items-center gap-2">
                <span className={clsx('px-2 py-0.5 rounded-md border text-xs font-medium', style.badge)}>
                  {selectedFeature.category}
                </span>
                <span className="text-xs font-mono text-muted-ink">
                  {selectedFeature.featureCode}
                </span>
              </div>
              <h2 className="text-base font-semibold text-ink">{selectedFeature.title}</h2>
              <p className="text-xs text-secondary-ink leading-relaxed">{selectedFeature.description}</p>
            </div>
            <div className="w-10 h-10 rounded-xl bg-brand-soft border border-brand-border flex items-center justify-center shrink-0">
              <Icon className="w-5 h-5 text-brand" />
            </div>
          </div>

          <div className="space-y-4">
            {fields.map((field) => {
              const fd = draft.fields[field.code] ?? { text: '', attachments: [] }
              const isMissing = missingCodes.includes(field.code)
              return (
                <div
                  key={field.code}
                  className={clsx(
                    'rounded-card border p-4 space-y-2.5 transition-colors bg-surface',
                    isMissing ? 'border-rose-400 bg-rose-50/20' : 'border-line'
                  )}
                >
                  <div className="flex items-center justify-between gap-2">
                    <label className="text-[14px] font-semibold text-ink flex items-center gap-1.5">
                      <span>{field.label}</span>
                      {field.required ? (
                        <span className="text-rose-500 font-normal text-xs">* 必填</span>
                      ) : (
                        <span className="text-muted-ink font-normal text-xs">(选填)</span>
                      )}
                    </label>
                    <span className="text-xs text-muted-ink">
                      {field.widget === 'file'
                        ? '上传图纸/图片/文档'
                        : field.widget === 'textFile'
                          ? '文字说明或附件二选一（也可同时提供）'
                          : '文字要求'}
                    </span>
                  </div>

                  {field.widget !== 'file' && (
                    <textarea
                      rows={field.required ? 3 : 2}
                      value={fd.text}
                      onChange={(e) => updateFieldText(field.code, e.target.value)}
                      placeholder={field.placeholder || `请输入${field.label}…`}
                      className="w-full rounded-xl border border-line bg-surface-muted/70 px-3 py-2 text-[13px] text-ink placeholder:text-subtle-ink focus:bg-surface focus:border-brand outline-none resize-y leading-relaxed transition-colors"
                    />
                  )}

                  {field.widget !== 'text' && (
                    <div className="space-y-2">
                      <button
                        type="button"
                        onClick={() => void pickFieldFiles(field.code)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-dashed border-line-strong bg-surface-muted hover:bg-brand-soft hover:border-brand text-xs text-secondary-ink hover:text-brand cursor-pointer transition-colors"
                      >
                        <Upload className="w-3.5 h-3.5 text-brand" />
                        <span>选择本机文件 / 图纸 / 图片…</span>
                      </button>

                      {fd.attachments.length > 0 && (
                        <div className="flex flex-wrap gap-1.5">
                          {fd.attachments.map((att) => (
                            <span
                              key={att.path}
                              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-line bg-surface-muted text-xs text-ink"
                            >
                              <Paperclip className="w-3 h-3 text-muted-ink" />
                              <span className="max-w-52 truncate">{att.name}</span>
                              <button
                                type="button"
                                onClick={() => removeFieldFile(field.code, att.path)}
                                className="text-muted-ink hover:text-rose-600 cursor-pointer"
                              >
                                <X className="w-3 h-3" />
                              </button>
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                  )}

                  {isMissing && (
                    <div className="text-xs text-rose-600">
                      {field.widget === 'file'
                        ? `请先上传「${field.label}」相关文件`
                        : field.widget === 'textFile'
                          ? `请填写说明文字或上传「${field.label}」附件`
                          : `请填写「${field.label}」`}
                    </div>
                  )}
                </div>
              )
            })}
          </div>

          <div className="flex items-center justify-end gap-2.5 pt-2 pb-6">
            <Button
              variant="secondary"
              size="md"
              disabled={submitting}
              onClick={() => void handleFormAction('fill')}
            >
              填入对话输入框微调
            </Button>
            <Button
              variant="primary"
              size="md"
              disabled={submitting}
              onClick={() => void handleFormAction('submit')}
            >
              <Send className="w-3.5 h-3.5" />
              <span>{submitting ? '创建并发送中…' : '创建新任务并立即执行'}</span>
            </Button>
          </div>
        </div>
      </div>
    )
  }

  return (
    <div className="flex-1 overflow-y-auto px-6 py-6 bg-canvas">
      <div className="max-w-5xl mx-auto space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h1 className="text-[20px] font-semibold tracking-tight text-ink">
              AI 空间设计任务目录（{FEATURE_CATALOG.length} 项专业工作流）
            </h1>
            <p className="text-[13px] text-muted-ink mt-1">
              按建筑/室内/景观全阶段划分 8 大品类，选中任务卡片后填写结构化表单即可一键发起分析、出图、建模或汇报
            </p>
          </div>

          <div className="relative w-full sm:w-72 shrink-0">
            <Search className="w-3.5 h-3.5 text-muted-ink absolute left-3 top-2.5" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="搜索任务或别名（如：白模、CAD、规范）"
              className="w-full pl-8 pr-7 py-2 rounded-xl border border-line bg-surface focus:border-brand text-xs text-ink placeholder:text-subtle-ink outline-none transition-colors"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                className="absolute right-2.5 top-2.5 text-muted-ink hover:text-ink cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>

        {/* 8 大分类 + 推荐页签 */}
        <div className="flex items-center gap-1.5 flex-wrap">
          {FEATURE_CATEGORIES.map((cat) => {
            const active = category === cat
            return (
              <button
                key={cat}
                type="button"
                onClick={() => setCategory(cat)}
                className={clsx(
                  'inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-medium transition-colors cursor-pointer border',
                  active
                    ? 'bg-brand text-white border-brand shadow-2xs'
                    : 'bg-surface text-secondary-ink border-line hover:border-brand-border hover:text-brand'
                )}
              >
                <span>{cat}</span>
                <span
                  className={clsx(
                    'text-xs tabular-nums',
                    active ? 'text-white/80' : 'text-muted-ink'
                  )}
                >
                  {categoryCounts[cat] ?? 0}
                </span>
              </button>
            )
          })}
        </div>

        {/* 任务卡片网格 */}
        {filtered.length === 0 ? (
          <EmptyState
            icon={<Search className="w-5 h-5" />}
            title={`未找到匹配「${searchQuery}」的任务卡片`}
            description="请尝试更换关键词，或切换回「全部」分类浏览完整工作流目录。"
            action={
              <button
                type="button"
                onClick={() => {
                  setSearchQuery('')
                  setCategory('全部')
                }}
                className="px-3.5 py-1.5 rounded-lg bg-brand text-white text-xs font-medium hover:bg-brand-hover cursor-pointer transition-colors"
              >
                查看全部任务
              </button>
            }
          />
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5 pb-6">
            {filtered.map((item) => {
              const style = CATEGORY_STYLE[item.category] ?? CATEGORY_STYLE['策划']
              const Icon = style.icon
              const fieldCount = FEATURE_FORMS[item.featureCode]?.fields?.length ?? 0
              const reqCount =
                FEATURE_FORMS[item.featureCode]?.fields?.filter((f) => f.required).length ?? 0
              return (
                <button
                  key={item.featureCode}
                  type="button"
                  onClick={() => openFeatureForm(item)}
                  className="group p-4 rounded-card da-card-surface text-left cursor-pointer flex flex-col gap-2"
                >
                  <FeatureCover cover={item.cover} alt={item.title} />
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5">
                      <span
                        className={clsx(
                          'px-2 py-0.5 rounded-md border text-xs font-medium',
                          style.badge
                        )}
                      >
                        {item.category}
                      </span>
                      <span className="text-xs font-mono text-muted-ink">
                        {item.featureCode}
                      </span>
                    </div>
                    <div className="flex items-center gap-1">
                      <Icon className="w-4 h-4 text-muted-ink group-hover:text-brand transition-colors" />
                    </div>
                  </div>

                  <div className="text-[14px] font-semibold text-ink group-hover:text-brand transition-colors">
                    {item.title}
                  </div>
                  <p className="text-[13px] text-muted-ink leading-relaxed flex-1 line-clamp-2">
                    {item.description}
                  </p>

                  <div className="flex items-center justify-between gap-2 pt-2 border-t border-line/70">
                    <div className="flex flex-wrap gap-1 min-w-0">
                      {item.searchAlias.slice(0, 2).map((alias) => (
                        <span
                          key={alias}
                          className="px-1.5 py-0.5 rounded bg-surface-muted text-xs text-secondary-ink truncate max-w-24"
                        >
                          {alias}
                        </span>
                      ))}
                    </div>
                    <span className="text-xs text-muted-ink shrink-0">
                      {reqCount}/{fieldCount} 项必填
                    </span>
                  </div>
                </button>
              )
            })}
          </div>
        )}
      </div>
    </div>
  )
}
