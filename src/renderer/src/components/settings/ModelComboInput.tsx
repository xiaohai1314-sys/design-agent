import { useEffect, useRef, useState } from 'react'
import { Check, ChevronDown, LoaderCircle, RefreshCw } from 'lucide-react'
import clsx from 'clsx'

export interface ModelComboInputProps {
  value: string
  onChange: (value: string) => void
  models: string[]
  loading?: boolean
  error?: string | null
  placeholder?: string
  onRefresh?: () => void
  showRefreshButton?: boolean
  /** 紧凑尺寸，用于备用渠道这类窄行 */
  compact?: boolean
}

/**
 * 可手动输入 + 可下拉搜索选择的模型输入框。
 * 既支持从中转站 /models 拉取的模型列表中下拉点选，也保留随时手动输入自定义 Model ID 的能力。
 */
export function ModelComboInput({
  value,
  onChange,
  models,
  loading = false,
  error = null,
  placeholder,
  onRefresh,
  showRefreshButton = false,
  compact = false
}: ModelComboInputProps): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const [filterText, setFilterText] = useState('')
  const containerRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const handleClickOutside = (e: MouseEvent): void => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false)
      }
    }
    document.addEventListener('mousedown', handleClickOutside)
    return () => document.removeEventListener('mousedown', handleClickOutside)
  }, [open])

  const q = filterText.trim().toLowerCase()
  const filtered = q ? models.filter((m) => m.toLowerCase().includes(q)) : models

  return (
    <div ref={containerRef} className="relative">
      <div className="relative flex items-center gap-1.5">
        <div className="relative flex-1 flex items-center">
          <input
            type="text"
            value={value}
            onFocus={() => {
              setFilterText('')
              if (models.length > 0) setOpen(true)
            }}
            onChange={(e) => {
              onChange(e.target.value)
              setFilterText(e.target.value)
              if (models.length > 0) setOpen(true)
            }}
            placeholder={placeholder}
            className={clsx(
              'w-full pr-8 border border-line font-mono focus:border-brand outline-none bg-surface',
              compact ? 'pl-2.5 py-1.5 rounded-md text-xs' : 'pl-3 py-2 rounded-lg'
            )}
          />
          <button
            type="button"
            tabIndex={-1}
            title={models.length > 0 ? `展开模型列表 (${models.length})` : '拉取并展开模型列表'}
            onClick={() => {
              if (models.length === 0 && onRefresh && !loading) {
                onRefresh()
                setOpen(true)
              } else {
                setFilterText('')
                setOpen((prev) => !prev)
              }
            }}
            className="absolute right-2 p-0.5 text-subtle-ink hover:text-secondary-ink cursor-pointer"
          >
            {loading ? (
              <LoaderCircle className="w-3.5 h-3.5 animate-spin text-brand" />
            ) : (
              <ChevronDown
                className={clsx('w-3.5 h-3.5 transition-transform', open && 'rotate-180')}
              />
            )}
          </button>
        </div>

        {showRefreshButton && onRefresh && (
          <button
            type="button"
            disabled={loading}
            onClick={() => {
              onRefresh()
              setOpen(true)
            }}
            title="从中转站拉取最新模型列表"
            className="shrink-0 inline-flex items-center gap-1 px-2.5 py-2 rounded-lg border border-line bg-surface text-[11px] text-secondary-ink hover:bg-surface-hover disabled:opacity-50 cursor-pointer"
          >
            <RefreshCw className={clsx('w-3 h-3 text-brand', loading && 'animate-spin')} />
            <span>{loading ? '拉取中' : '拉取模型'}</span>
          </button>
        )}
      </div>

      {open && (
        <div className="absolute left-0 right-0 mt-1 z-30 rounded-xl border border-line bg-surface shadow-lg overflow-hidden">
          <div className="px-2.5 py-1.5 bg-surface-muted border-b border-line flex items-center justify-between text-[11px] text-subtle-ink">
            <span>
              {loading
                ? '正在从中转站拉取可用模型…'
                : models.length > 0
                  ? `共 ${models.length} 个模型${q ? `（匹配 ${filtered.length} 个）` : ''}`
                  : error || '暂未拉取到模型列表，可直接手动输入'}
            </span>
            {q && models.length > 0 && (
              <button
                type="button"
                onClick={() => setFilterText('')}
                className="text-brand hover:underline cursor-pointer"
              >
                显示全部
              </button>
            )}
          </div>
          {filtered.length > 0 && (
            <div className="max-h-56 overflow-y-auto py-1">
              {filtered.map((m) => {
                const isSelected = m === value
                return (
                  <button
                    key={m}
                    type="button"
                    onMouseDown={(e) => {
                      e.preventDefault()
                      onChange(m)
                      setFilterText('')
                      setOpen(false)
                    }}
                    className={clsx(
                      'w-full px-3 py-1.5 text-left text-xs font-mono flex items-center justify-between gap-2 cursor-pointer transition-colors',
                      isSelected
                        ? 'bg-brand-soft text-brand font-medium'
                        : 'text-secondary-ink hover:bg-surface-hover'
                    )}
                  >
                    <span className="truncate">{m}</span>
                    {isSelected && <Check className="w-3.5 h-3.5 shrink-0 text-brand" />}
                  </button>
                )
              })}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
