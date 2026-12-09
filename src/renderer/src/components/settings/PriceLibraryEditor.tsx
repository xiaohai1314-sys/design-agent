import React, { useCallback, useEffect, useMemo, useState } from 'react'
import { AlertTriangle, Download, Plus, RefreshCw, Save, Search, Trash2 } from 'lucide-react'
import clsx from 'clsx'
import type { PriceLibraryItemsResult, PriceLibraryStats } from '@shared/ipc'
import { BASIS_LABELS, validatePriceItems } from '@shared/priceLibraryRules'

/**
 * 单价库明细编辑（设置 → 记忆与资料）。
 *
 * 为什么要有它：整条算量链路里唯一会**静默出错**的地方就是「条目 → 工程量口径」的映射——
 * 映射错了，单价再准乘出来也是错的，而用户从结果里看不出来。所以这里把口径列交到用户手上，
 * 并且手动指定过的条目（basisSource='manual'）不会被重新推断覆盖。
 *
 * 不做的事：不给参考价、不自动改用户的价，只提示「可能填错」。
 */

type EditableItem = PriceLibraryItemsResult['items'][number]

const basisOptions = Object.entries(BASIS_LABELS)

const emptyItem = (): EditableItem => ({
  name: '',
  price: 0,
  basis: 'lump_sum',
  basisSource: 'manual',
  unit: BASIS_LABELS.lump_sum.unit
})

export const PriceLibraryEditor: React.FC<{ onSaved?: (stats: PriceLibraryStats) => void }> = ({
  onSaved
}) => {
  const [items, setItems] = useState<EditableItem[]>([])
  const [exists, setExists] = useState(false)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [dirty, setDirty] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [onlyIssues, setOnlyIssues] = useState(false)
  const [expanded, setExpanded] = useState(false)

  const load = useCallback(async (): Promise<void> => {
    setLoading(true)
    setMessage(null)
    try {
      const res = await window.designAgent.pricing.getItems()
      setItems(res.items)
      setExists(res.exists)
      setDirty(false)
    } catch (err) {
      setMessage(`读取失败：${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  const warnings = useMemo(() => validatePriceItems(items), [items])
  const warningByIndex = useMemo(() => {
    const map = new Map<number, (typeof warnings)[number]['warnings']>()
    for (const w of warnings) map.set(w.index, w.warnings)
    return map
  }, [warnings])

  const errorCount = useMemo(
    () => warnings.reduce((n, row) => n + row.warnings.filter((w) => w.level === 'error').length, 0),
    [warnings]
  )
  const unmappedCount = useMemo(
    () => items.filter((i) => (i.basis ?? 'lump_sum') === 'lump_sum').length,
    [items]
  )

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase()
    return items
      .map((item, index) => ({ item, index }))
      .filter(({ item, index }) => {
        if (onlyIssues) {
          const hasError = (warningByIndex.get(index) ?? []).some((w) => w.level === 'error')
          if (!hasError && (item.basis ?? 'lump_sum') !== 'lump_sum') return false
        }
        if (!q) return true
        return [item.name, item.category, item.spec, item.unit]
          .filter(Boolean)
          .some((v) => String(v).toLowerCase().includes(q))
      })
  }, [items, query, onlyIssues, warningByIndex])

  const patch = (index: number, next: Partial<EditableItem>): void => {
    setItems((prev) => prev.map((item, i) => (i === index ? { ...item, ...next } : item)))
    setDirty(true)
  }

  const changeBasis = (index: number, basis: string): void => {
    // 手动改过就锁住来源，之后重新推断/重新导入都不会覆盖
    patch(index, {
      basis,
      basisSource: 'manual',
      unit: BASIS_LABELS[basis]?.unit ?? items[index]?.unit
    })
  }

  const save = async (): Promise<void> => {
    setSaving(true)
    setMessage(null)
    try {
      const res = await window.designAgent.pricing.saveItems(items)
      if (!res.ok) {
        setMessage(`保存失败：${res.error ?? '未知错误'}`)
        return
      }
      setDirty(false)
      if (res.stats) onSaved?.(res.stats)
      setMessage(`已保存 ${items.length} 条单价`)
    } catch (err) {
      setMessage(`保存失败：${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setSaving(false)
    }
  }

  const downloadTemplate = async (): Promise<void> => {
    try {
      const res = await window.designAgent.pricing.downloadTemplate()
      if (res.canceled) return
      setMessage(res.ok ? `模板已保存：${res.path}` : `模板保存失败：${res.error ?? '未知错误'}`)
    } catch (err) {
      setMessage(`模板保存失败：${err instanceof Error ? err.message : String(err)}`)
    }
  }

  return (
    <div className="rounded-xl border border-line">
      <div className="flex items-center justify-between gap-2 px-3 py-2 border-b border-line">
        <div className="flex items-center gap-2 min-w-0">
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            className="text-sm font-medium text-secondary-ink hover:text-ink cursor-pointer"
          >
            {expanded ? '收起单价明细' : '编辑单价明细'}
          </button>
          <span className="text-xs text-subtle-ink truncate">
            {loading
              ? '读取中…'
              : `${items.length} 条${unmappedCount ? ` · ${unmappedCount} 条按项包干` : ''}${
                  errorCount ? ` · ${errorCount} 处需修正` : ''
                }`}
          </span>
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={() => void downloadTemplate()}
            className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-line bg-surface text-xs text-muted-ink hover:bg-surface-hover cursor-pointer"
            title="下载 xlsx 模板（含口径说明页）"
          >
            <Download className="w-3 h-3" />
            <span>模板</span>
          </button>
          <button
            type="button"
            onClick={() => void load()}
            className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-line bg-surface text-xs text-muted-ink hover:bg-surface-hover cursor-pointer"
            title="重新读取文件"
          >
            <RefreshCw className="w-3 h-3" />
            <span>重读</span>
          </button>
          <button
            type="button"
            disabled={saving || !dirty}
            onClick={() => void save()}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-shade-strong text-white text-xs disabled:opacity-50 cursor-pointer"
          >
            <Save className="w-3 h-3" />
            <span>{saving ? '保存中…' : '保存'}</span>
          </button>
        </div>
      </div>

      {message && <div className="px-3 py-1.5 text-xs text-brand border-b border-line">{message}</div>}

      {expanded && (
        <div className="p-3 space-y-2">
          <div className="flex items-center gap-2">
            <div className="relative flex-1">
              <Search className="w-3 h-3 absolute left-2 top-1/2 -translate-y-1/2 text-subtle-ink" />
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="搜索名称 / 分类 / 规格"
                className="w-full pl-7 pr-2 py-1.5 rounded-lg border border-line text-xs outline-none focus:border-brand"
              />
            </div>
            <label className="flex items-center gap-1 text-xs text-muted-ink cursor-pointer select-none">
              <input
                type="checkbox"
                checked={onlyIssues}
                onChange={(e) => setOnlyIssues(e.target.checked)}
                className="w-3.5 h-3.5 rounded accent-[#1F4E5F]"
              />
              只看待处理
            </label>
            <button
              type="button"
              onClick={() => {
                setItems((prev) => [...prev, emptyItem()])
                setDirty(true)
              }}
              className="inline-flex items-center gap-1 px-2 py-1.5 rounded-lg border border-line text-xs text-secondary-ink hover:bg-canvas cursor-pointer"
            >
              <Plus className="w-3 h-3" />
              新增
            </button>
          </div>

          {!exists && items.length === 0 && (
            <div className="text-xs text-muted-ink">
              还没有单价表。可以先「模板」下载一份填好，再回到上方导入。
            </div>
          )}

          <div className="max-h-[380px] overflow-y-auto rounded-lg border border-line">
            <table className="w-full text-xs">
              <thead className="bg-canvas sticky top-0 z-10">
                <tr className="text-subtle-ink">
                  <th className="text-left font-normal px-2 py-1.5">名称</th>
                  <th className="text-left font-normal px-2 py-1.5 w-24">单位</th>
                  <th className="text-right font-normal px-2 py-1.5 w-24">单价</th>
                  <th className="text-right font-normal px-2 py-1.5 w-20">损耗率</th>
                  <th className="text-left font-normal px-2 py-1.5 w-44">工程量口径</th>
                  <th className="w-8" />
                </tr>
              </thead>
              <tbody>
                {visible.map(({ item, index }) => {
                  const rowWarnings = warningByIndex.get(index) ?? []
                  const hasError = rowWarnings.some((w) => w.level === 'error')
                  return (
                    <tr key={index} className={clsx('border-t border-line', hasError && 'bg-rose-50/40')}>
                      <td className="px-2 py-1">
                        <input
                          value={item.name}
                          onChange={(e) => patch(index, { name: e.target.value })}
                          className="w-full px-1.5 py-1 rounded border border-transparent hover:border-line focus:border-brand outline-none bg-transparent"
                        />
                        {rowWarnings.length > 0 && (
                          <div className="mt-0.5 flex items-start gap-1 text-[11px] text-amber-700">
                            <AlertTriangle className="w-3 h-3 mt-0.5 shrink-0" />
                            <span>{rowWarnings.map((w) => w.message).join('；')}</span>
                          </div>
                        )}
                      </td>
                      <td className="px-2 py-1">
                        <input
                          value={item.unit ?? ''}
                          onChange={(e) => patch(index, { unit: e.target.value })}
                          className="w-full px-1.5 py-1 rounded border border-transparent hover:border-line focus:border-brand outline-none bg-transparent"
                        />
                      </td>
                      <td className="px-2 py-1">
                        <input
                          type="number"
                          value={Number.isFinite(item.price) ? item.price : 0}
                          onChange={(e) => patch(index, { price: Number(e.target.value) })}
                          className="w-full px-1.5 py-1 rounded border border-transparent hover:border-line focus:border-brand outline-none bg-transparent text-right"
                        />
                      </td>
                      <td className="px-2 py-1">
                        <input
                          type="number"
                          step="0.01"
                          value={item.waste ?? 0}
                          onChange={(e) => patch(index, { waste: Number(e.target.value) })}
                          className="w-full px-1.5 py-1 rounded border border-transparent hover:border-line focus:border-brand outline-none bg-transparent text-right"
                        />
                      </td>
                      <td className="px-2 py-1">
                        <select
                          value={item.basis ?? 'lump_sum'}
                          onChange={(e) => changeBasis(index, e.target.value)}
                          className={clsx(
                            'w-full px-1.5 py-1 rounded border outline-none bg-transparent',
                            (item.basis ?? 'lump_sum') === 'lump_sum'
                              ? 'border-amber-300 text-amber-700'
                              : 'border-transparent hover:border-line'
                          )}
                        >
                          {basisOptions.map(([key, meta]) => (
                            <option key={key} value={key}>
                              {meta.label}（{meta.unit}）
                            </option>
                          ))}
                        </select>
                        <div className="text-[11px] text-subtle-ink mt-0.5">
                          {item.basisSource === 'manual' ? '已手动指定' : '按名称自动推断'}
                        </div>
                      </td>
                      <td className="px-1 py-1">
                        <button
                          type="button"
                          onClick={() => {
                            setItems((prev) => prev.filter((_, i) => i !== index))
                            setDirty(true)
                          }}
                          title="删除该条"
                          className="p-1 rounded text-subtle-ink hover:text-rose-600 hover:bg-rose-50 cursor-pointer"
                        >
                          <Trash2 className="w-3 h-3" />
                        </button>
                      </td>
                    </tr>
                  )
                })}
                {visible.length === 0 && (
                  <tr>
                    <td colSpan={6} className="px-2 py-6 text-center text-subtle-ink">
                      {items.length === 0 ? '暂无条目' : '没有匹配的条目'}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>

          <div className="text-[11px] text-subtle-ink leading-relaxed">
            「工程量口径」决定这一条乘哪个工程量：口径选错，单价再准结果也是错的。
            标黄的是按名称没推断出来的条目，建议逐条指定；手动指定后不会被重新导入覆盖。
            单价与损耗率只提示异常，不会自动改写。
          </div>
        </div>
      )}
    </div>
  )
}
