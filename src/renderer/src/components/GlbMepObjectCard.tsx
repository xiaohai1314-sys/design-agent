import React from 'react'
import clsx from 'clsx'
import type { GlbDesignAgentObject, GlbMepClash } from './glbObjectIndex'

const DISCIPLINE_LABELS: Record<string, string> = {
  structure: '结构',
  hvac: '暖通',
  plumbing: '给排水',
  architecture: '建筑',
  electrical: '电气'
}

const KIND_LABELS: Record<string, string> = {
  beam: '梁',
  duct: '风管',
  pipe: '管线',
  opening: '洞口'
}

const DIFF_LABELS: Record<string, string> = {
  new: '新增',
  existing: '仍存在',
  resolved: '已消除',
  unverified: '无法复核'
}

function clashLabel(clash: GlbMepClash): string {
  const status = clash.diff_status ? DIFF_LABELS[clash.diff_status] ?? clash.diff_status : ''
  return status ? `[${status}] ` : ''
}

/** 机电碰撞构件卡：3D 点击梁/风管/管线/洞口时显示构件信息与相关碰撞记录。 */
export const GlbMepObjectCard: React.FC<{ record: GlbDesignAgentObject; onClose?: () => void }> = ({
  record,
  onClose
}) => {
  const clashes = Array.isArray(record.clashes) ? record.clashes : []
  const kindLabel = KIND_LABELS[record.mep_kind ?? ''] ?? record.mep_kind ?? '构件'
  const disciplineLabel = DISCIPLINE_LABELS[record.discipline ?? ''] ?? record.discipline ?? ''
  return (
    <div className="rounded-lg border border-line bg-surface-muted/95 p-2.5 space-y-1.5 text-xs shadow-modal">
      <div className="flex items-center justify-between gap-2">
        <span className="font-semibold text-ink">机电构件</span>
        <div className="flex items-center gap-1.5">
          <span
            className={clsx(
              'px-1.5 py-0.5 rounded-full text-[10px]',
              clashes.length > 0 ? 'bg-rose-100 text-rose-700' : 'bg-emerald-100 text-emerald-700'
            )}
          >
            {clashes.length > 0 ? `碰撞 ${clashes.length}` : '无碰撞'}
          </span>
          {onClose && (
            <button
              type="button"
              onClick={onClose}
              aria-label="关闭构件碰撞信息"
              className="text-subtle-ink hover:text-ink cursor-pointer leading-none px-0.5"
            >
              ×
            </button>
          )}
        </div>
      </div>
      <div className="text-subtle-ink leading-relaxed">
        <div className="text-ink font-medium">
          {record.id}
          {record.name && record.name !== record.id ? ` · ${record.name}` : ''}
        </div>
        <div>
          {kindLabel}
          {disciplineLabel ? ` · ${disciplineLabel}` : ''} · 楼层 {record.level}
        </div>
      </div>
      {clashes.length > 0 ? (
        <div className="space-y-1 max-h-48 overflow-auto">
          {clashes.map((clash, index) => (
            <div
              key={`${clash.id ?? 'clash'}-${index}`}
              className={clsx(
                'rounded border px-2 py-1 space-y-0.5',
                clash.diff_status === 'resolved'
                  ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                  : clash.diff_status === 'unverified'
                    ? 'border-slate-200 bg-slate-50 text-slate-700'
                    : 'border-rose-200 bg-rose-50 text-rose-800'
              )}
            >
              <div className="font-medium">
                {clashLabel(clash)}
                {clash.pair ?? '碰撞'}
                {typeof clash.overlap_m3 === 'number' ? ` · 重叠 ${clash.overlap_m3}m³` : ''}
              </div>
              <div>{clash.message || `${clash.level ?? record.level} 与 ${clash.other?.id ?? '其他构件'} 碰撞`}</div>
              {clash.other?.id && (
                <div className="opacity-80">
                  对方：{clash.other.id}
                  {clash.other.kind ? `（${KIND_LABELS[clash.other.kind] ?? clash.other.kind}）` : ''}
                  {clash.other.discipline ? ` · ${DISCIPLINE_LABELS[clash.other.discipline] ?? clash.other.discipline}` : ''}
                </div>
              )}
            </div>
          ))}
        </div>
      ) : (
        <div className="text-subtle-ink">未发现跨专业碰撞。</div>
      )}
    </div>
  )
}
