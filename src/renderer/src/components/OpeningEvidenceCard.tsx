import React from 'react'
import clsx from 'clsx'
import type { CalibrationEvidenceComponent, CalibrationEvidenceSource } from '@shared/ipc'

const SOURCE_LABELS: Record<string, string> = {
  plan: '平面',
  schedule: '门窗表',
  elevation: '立面'
}

const STATUS_LABELS: Record<string, string> = {
  matched: '已匹配',
  conflict: '有冲突',
  plan_only: '仅平面'
}

function sourceLabel(kind: string): string {
  return SOURCE_LABELS[kind] ?? kind
}

function fileBaseName(file: string | null | undefined): string {
  if (!file) return '未记录文件'
  const parts = file.split(/[\\/]/)
  return parts[parts.length - 1] || file
}

function valueSummary(label: string, value: number | null, sources: string[]): string {
  const sourceText = sources.length ? `（${sources.map(sourceLabel).join('/')}）` : ''
  return `${label} ${value ?? '—'}mm${sourceText}`
}

/** 本层构件证据列表：点选条目即可选中并定位对应门窗。 */
export const FloorEvidenceList: React.FC<{
  components: CalibrationEvidenceComponent[]
  onSelect: (openingId: string | null) => void
}> = ({ components, onSelect }) => (
  <div className="rounded-lg border border-line p-2.5 space-y-1.5 bg-surface-muted/60">
    <div className="flex items-center justify-between">
      <span className="font-semibold text-ink">本层构件证据</span>
      <span className="text-subtle-ink">{components.length} 个</span>
    </div>
    <div className="space-y-1">
      {components.map((item) => (
        <button
          key={item.component_id}
          type="button"
          onClick={() => onSelect(item.opening_id)}
          className="w-full text-left px-2 py-1 rounded border border-line bg-surface hover:bg-surface-hover cursor-pointer flex items-center justify-between gap-2"
        >
          <span className="truncate">
            {item.component_id}
            {item.code ? ` · ${item.code}` : ''}
          </span>
          <span
            className={clsx(
              'shrink-0 text-[10px] px-1.5 py-0.5 rounded-full',
              item.status === 'conflict'
                ? 'bg-rose-100 text-rose-700'
                : item.status === 'matched'
                  ? 'bg-emerald-100 text-emerald-700'
                  : 'bg-surface-hover text-secondary-ink'
            )}
          >
            {STATUS_LABELS[item.status] ?? item.status}
          </span>
        </button>
      ))}
    </div>
  </div>
)

/** 单个门窗洞口的构件证据卡：定位、宽/高/窗台取值来源、立面校准文件与冲突。 */
export const OpeningEvidenceCard: React.FC<{ component: CalibrationEvidenceComponent; onClose?: () => void }> = ({
  component,
  onClose
}) => {
  const loc = component.location
  const span = loc.span_mm
  const locationText = [
    loc.wall ? `墙 ${loc.wall}` : null,
    typeof loc.offset_mm === 'number' ? `距墙起点 ${loc.offset_mm}mm` : null,
    span ? `范围 ${span[0]}–${span[1]}mm` : null
  ]
    .filter(Boolean)
    .join(' · ')
  const elevation = component.sources.find((item: CalibrationEvidenceSource) => item.kind === 'elevation')
  const schedule = component.sources.find((item: CalibrationEvidenceSource) => item.kind === 'schedule')

  return (
    <div className="rounded-lg border border-line bg-surface-muted/70 p-2.5 space-y-1.5">
      <div className="flex items-center justify-between gap-2">
        <span className="font-semibold text-ink">构件证据</span>
        <div className="flex items-center gap-1.5">
          <span
            className={clsx(
              'px-1.5 py-0.5 rounded-full text-[10px]',
              component.status === 'conflict'
                ? 'bg-rose-100 text-rose-700'
                : component.status === 'matched'
                  ? 'bg-emerald-100 text-emerald-700'
                  : 'bg-surface-hover text-secondary-ink'
            )}
          >
            {STATUS_LABELS[component.status] ?? component.status}
          </span>
          {onClose && (
            <button
              type="button"
              onClick={onClose}
              aria-label="关闭构件证据"
              className="text-subtle-ink hover:text-ink cursor-pointer leading-none px-0.5"
            >
              ×
            </button>
          )}
        </div>
      </div>
      <div className="text-subtle-ink leading-relaxed">
        <div>
          {component.component_id}
          {component.code ? ` · ${component.code}` : ''} · {component.type === 'window' ? '窗' : component.type === 'door' ? '门' : component.type || '洞口'}
        </div>
        <div>{locationText || '未记录定位'}</div>
      </div>
      <div className="space-y-0.5 text-secondary-ink">
        <div>{valueSummary('宽', component.width, component.values.width.sources)}</div>
        <div>{valueSummary('高', component.height, component.values.height.sources)}</div>
        <div>{valueSummary('窗台', component.sill, component.values.sill.sources)}</div>
      </div>
      {schedule && (
        <div className="text-subtle-ink">
          门窗表：{schedule.code ?? component.code ?? '—'}
          {schedule.width != null && schedule.height != null ? ` · ${schedule.width}×${schedule.height}mm` : ''}
          {schedule.count != null ? ` · 数量 ${schedule.count}` : ''}
          {schedule.file ? ` · ${fileBaseName(schedule.file)}` : ''}
        </div>
      )}
      {elevation && (
        <div className="text-subtle-ink leading-relaxed">
          立面来源：{fileBaseName(elevation.file)}
          {(elevation.frame_label || elevation.frame) && ` · 图幅 ${elevation.frame_label || elevation.frame}`}
          {elevation.title ? ` · ${elevation.title}` : ''}
        </div>
      )}
      {component.conflicts.length > 0 && (
        <div className="rounded border border-rose-200 bg-rose-50 px-2 py-1 text-rose-700 space-y-0.5">
          {component.conflicts.map((conflict) => (
            <div key={`${conflict.field}-${conflict.message}`}>{conflict.message}</div>
          ))}
        </div>
      )}
    </div>
  )
}
