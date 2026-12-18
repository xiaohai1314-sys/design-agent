import clsx from 'clsx'
import { ArrowLeft, Building2, Check, RefreshCw, SlidersHorizontal } from 'lucide-react'
import React from 'react'
import type { CalibrationBuildingReport } from '@shared/ipc'
import type { CalibrationStepProps } from './calibrationShared'
import { OVERLAY_BASE_COLOR, OVERLAY_CMP_COLOR } from './calibrationShared'

/**
 * Step 3: 平立剖联动校准 + 2D 多层叠图。
 * overlaySvgData 计算逻辑留在主组件（依赖 draftOffsets 等主状态），此处只渲染。
 */
export const CalibrationStep3: React.FC<
  CalibrationStepProps & {
    report: CalibrationBuildingReport
    draftParapet: string
    setDraftParapet: (v: string) => void
    draftGroundElev: string
    setDraftGroundElev: (v: string) => void
    draftHeights: Record<string, string>
    setDraftHeights: React.Dispatch<React.SetStateAction<Record<string, string>>>
    heightTouched: Record<string, boolean>
    setHeightTouched: React.Dispatch<React.SetStateAction<Record<string, boolean>>>
    draftOffsets: Record<string, [string, string]>
    setDraftOffsets: React.Dispatch<React.SetStateAction<Record<string, [string, string]>>>
    overlayBaseLevel: number | null
    setOverlayBaseLevel: (v: number | null) => void
    overlayCmpLevel: number | null
    setOverlayCmpLevel: (v: number | null) => void
    conflictChoices: Record<string, 'plan' | 'elev'>
    setConflictChoices: React.Dispatch<React.SetStateAction<Record<string, 'plan' | 'elev'>>>
    overlaySvgData: {
      basePath: string
      cmpPath: string
      viewBox: string
      strokeW: number
    } | null
    handleApplyDecisions: (goStep4: boolean) => void
    setStep: (s: 2 | 4) => void
    goToStep4AtLevel: (level: number) => void
  }
> = ({
  busyText,
  report,
  draftParapet,
  setDraftParapet,
  draftGroundElev,
  setDraftGroundElev,
  draftHeights,
  setDraftHeights,
  heightTouched,
  setHeightTouched,
  draftOffsets,
  setDraftOffsets,
  overlayBaseLevel,
  setOverlayBaseLevel,
  overlayCmpLevel,
  setOverlayCmpLevel,
  conflictChoices,
  setConflictChoices,
  overlaySvgData,
  handleApplyDecisions,
  setStep,
  goToStep4AtLevel
}) => (
  <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
    <div className="flex-1 min-h-0 flex overflow-hidden">
      {/* 左侧：上 2D 多层半透明叠图 + 下层高与对齐偏移表 */}
      <div className="flex-1 min-w-0 flex flex-col overflow-hidden">
        {/* 2D 多层半透明叠图区 */}
        <div className="flex-1 min-h-[260px] flex flex-col bg-surface-hover border-b border-line overflow-hidden">
          <div className="h-10 shrink-0 px-4 bg-surface border-b border-line flex items-center justify-between gap-2 text-xs">
            <div className="flex items-center gap-2">
              <Building2 className="w-3.5 h-3.5 text-brand" />
              <span className="font-semibold text-secondary-ink">2D 多层半透明叠图检查（一眼查轴网错位）</span>
            </div>
            <div className="flex items-center gap-2">
              <span className="inline-flex items-center gap-1 text-xs text-brand">
                <span className="w-2.5 h-0.5 inline-block" style={{ backgroundColor: OVERLAY_BASE_COLOR }} /> 基准层
              </span>
              <select
                value={overlayBaseLevel ?? ''}
                onChange={(e) => setOverlayBaseLevel(Number(e.target.value))}
                className="px-2 py-0.5 rounded border border-brand-border bg-brand-soft text-xs"
              >
                {report.floors.map((fl) => (
                  <option key={fl.level} value={fl.level}>
                    {fl.name} ({fl.level}F)
                  </option>
                ))}
              </select>
              <span className="inline-flex items-center gap-1 text-xs text-orange-700 ml-1">
                <span className="w-2.5 h-0.5 bg-orange-500 inline-block" /> 叠加对比层
              </span>
              <select
                value={overlayCmpLevel ?? ''}
                onChange={(e) => setOverlayCmpLevel(e.target.value === '' ? null : Number(e.target.value))}
                className="px-2 py-0.5 rounded border border-orange-300 bg-orange-50 text-xs"
              >
                <option value="">不叠加</option>
                {report.floors.map((fl) => (
                  <option key={fl.level} value={fl.level}>
                    {fl.name} ({fl.level}F)
                  </option>
                ))}
              </select>
            </div>
          </div>
          <div className="flex-1 min-h-0 p-3 flex items-center justify-center">
            {overlaySvgData ? (
              <svg className="w-full h-full bg-surface rounded-xl border border-line" viewBox={overlaySvgData.viewBox} preserveAspectRatio="xMidYMid meet">
                <path
                  d={overlaySvgData.basePath}
                  fill="none"
                  stroke={OVERLAY_BASE_COLOR}
                  strokeWidth={overlaySvgData.strokeW}
                  strokeLinecap="round"
                />
                {overlaySvgData.cmpPath && (
                  <path
                    d={overlaySvgData.cmpPath}
                    fill="none"
                    stroke={OVERLAY_CMP_COLOR}
                    strokeWidth={overlaySvgData.strokeW * 1.05}
                    strokeOpacity={0.72}
                    strokeDasharray={`${overlaySvgData.strokeW * 4} ${overlaySvgData.strokeW * 2.5}`}
                    strokeLinecap="round"
                  />
                )}
              </svg>
            ) : (
              <div className="text-xs text-subtle-ink">暂无墙体数据</div>
            )}
          </div>
        </div>

        {/* 楼层层高链 + 对齐偏移微调表 */}
        <div className="h-[260px] shrink-0 overflow-y-auto bg-surface p-4 space-y-3">
          <div className="flex items-center justify-between flex-wrap gap-2">
            <div className="text-xs font-semibold text-secondary-ink flex items-center gap-1.5">
              <SlidersHorizontal className="w-3.5 h-3.5 text-brand" />
              <span>各层标高链与对齐偏移微调</span>
            </div>
            <div className="flex items-center gap-3 text-xs">
              <label className="flex items-center gap-1.5">
                <span className="text-subtle-ink">屋面女儿墙 (mm)</span>
                <input
                  value={draftParapet}
                  onChange={(e) => setDraftParapet(e.target.value)}
                  placeholder="自动"
                  className="w-20 px-2 py-0.5 rounded border border-line-strong text-right"
                />
              </label>
              <label className="flex items-center gap-1.5">
                <span className="text-subtle-ink">室外地坪标高 (mm)</span>
                <input
                  value={draftGroundElev}
                  onChange={(e) => setDraftGroundElev(e.target.value)}
                  placeholder="无/0"
                  className="w-20 px-2 py-0.5 rounded border border-line-strong text-right"
                />
              </label>
            </div>
          </div>

          <table className="w-full text-xs border-collapse">
            <thead>
              <tr className="border-b border-line text-xs text-subtle-ink text-left">
                <th className="py-1.5 pr-2">楼层</th>
                <th className="py-1.5 pr-2">楼面标高</th>
                <th className="py-1.5 pr-2">本层层高 (mm)</th>
                <th className="py-1.5 pr-2">对齐微调 ΔX / ΔY (mm)</th>
                <th className="py-1.5 pr-2">构件统计</th>
                <th className="py-1.5">状态</th>
              </tr>
            </thead>
            <tbody>
              {report.floors.map((fl) => {
                const lk = String(fl.level)
                const off = draftOffsets[lk] ?? ['0', '0']
                return (
                  <tr key={fl.level} className="border-b border-line">
                    <td className="py-2 pr-2 font-medium text-ink">
                      {fl.name} <span className="text-xs text-subtle-ink">({fl.level}F)</span>
                    </td>
                    <td className="py-2 pr-2 font-mono text-muted-ink">{(fl.elevation / 1000).toFixed(3)} m</td>
                    <td className="py-2 pr-2">
                      <input
                        type="number"
                        value={draftHeights[lk] ?? String(fl.height)}
                        onChange={(e) => {
                          setDraftHeights((p) => ({ ...p, [lk]: e.target.value }))
                          setHeightTouched((p) => ({ ...p, [lk]: true }))
                        }}
                        className={clsx('w-24 px-2 py-0.5 rounded border text-right', heightTouched[lk] ? 'border-brand' : 'border-line-strong')}
                        title={heightTouched[lk] ? '已修改：应用时写入并确认为人工层高' : '预填当前层高；未修改时不会自动确认默认值'}
                      />
                    </td>
                    <td className="py-2 pr-2">
                      <div className="flex items-center gap-1">
                        <input
                          type="number"
                          value={off[0]}
                          onChange={(e) => setDraftOffsets((p) => ({ ...p, [lk]: [e.target.value, off[1]] }))}
                          className="w-16 px-1.5 py-0.5 rounded border border-line-strong text-right"
                          title="向右平移毫米"
                        />
                        <input
                          type="number"
                          value={off[1]}
                          onChange={(e) => setDraftOffsets((p) => ({ ...p, [lk]: [off[0], e.target.value] }))}
                          className="w-16 px-1.5 py-0.5 rounded border border-line-strong text-right"
                          title="向上平移毫米"
                        />
                      </div>
                    </td>
                    <td className="py-2 pr-2 text-muted-ink">
                      墙 {fl.wall_count} · 洞 {fl.opening_count} · 房 {fl.room_count}
                      {fl.has_site && <span className="ml-1.5 px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700 text-xs">含室外场地</span>}
                    </td>
                    <td className="py-2">
                      {fl.low_conf_rooms > 0 || fl.warnings_count > 0 ? (
                        <span className="text-amber-700 text-xs">
                          待核 {fl.low_conf_rooms + fl.warnings_count} 项
                        </span>
                      ) : (
                        <span className="text-emerald-700 text-xs">正常</span>
                      )}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      </div>

      {/* 右侧：平立剖冲突与差异报告 + 一键裁决 */}
      <aside className="w-[390px] shrink-0 bg-surface border-l border-line flex flex-col overflow-hidden">
        <div className="p-3.5 border-b border-line bg-surface-muted/70 flex items-center justify-between">
          <div>
            <div className="text-xs font-semibold text-ink">平立剖体检与冲突裁决</div>
            <div className="text-xs text-subtle-ink mt-0.5">
              共 {report.conflicts.length} 条记录 · 外立面腰线 {report.facade.cornice_count} 道
            </div>
          </div>
          <button
            type="button"
            disabled={Boolean(busyText)}
            onClick={() => handleApplyDecisions(false)}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-line-strong bg-surface text-xs hover:bg-surface-hover cursor-pointer"
          >
            <RefreshCw className="w-3 h-3" />
            <span>刷新应用</span>
          </button>
        </div>
        <div className="flex-1 min-h-0 overflow-y-auto p-3 space-y-2.5">
          {(report.warnings ?? []).length > 0 && (
            <div className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-800 space-y-1">
              {(report.warnings ?? []).map((w, i) => (
                <div key={i}>{w}</div>
              ))}
            </div>
          )}
          {report.conflicts.length === 0 && (
            <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-xs text-emerald-800">
              未发现平立剖冲突或异常标高，各层对齐与尺寸链完整，可直接进入第 4 步精修确认！
            </div>
          )}
          {report.conflicts.map((c) => {
            const chosen = conflictChoices[c.id] ?? (c.current_choice === 'plan' ? 'plan' : 'elev')
            const canDecide = c.category === 'window_sill' || c.category === 'parapet'
            return (
              <div
                key={c.id}
                className={clsx(
                  'rounded-xl border p-3 space-y-2 text-xs',
                  c.severity === 'warn' ? 'border-amber-200 bg-amber-50/40' : 'border-line bg-surface'
                )}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="font-semibold text-ink leading-snug">{c.title}</div>
                  <span
                    className={clsx(
                      'px-1.5 py-0.5 rounded text-xs shrink-0 font-medium',
                      c.severity === 'warn' ? 'bg-amber-100 text-amber-800' : 'bg-brand-soft text-brand'
                    )}
                  >
                    {c.severity === 'warn' ? '需确认' : '已校准'}
                  </span>
                </div>
                <div className="text-xs text-muted-ink leading-relaxed">{c.detail}</div>
                {(c.plan_value || c.elev_value) && (
                  <div className="flex items-center gap-2 text-xs text-subtle-ink">
                    {c.plan_value && <span>平面：{c.plan_value}</span>}
                    {c.elev_value && <span>立面：{c.elev_value}</span>}
                  </div>
                )}
                {canDecide && (
                  <div className="flex items-center gap-1.5 pt-1">
                    <button
                      type="button"
                      onClick={() => setConflictChoices((p) => ({ ...p, [c.id]: 'plan' }))}
                      className={clsx(
                        'flex-1 py-1 rounded-lg border text-xs cursor-pointer',
                        chosen === 'plan'
                          ? 'border-brand bg-brand-soft text-brand-deep font-semibold'
                          : 'border-line text-muted-ink hover:bg-surface-hover'
                      )}
                    >
                      采纳平面值
                    </button>
                    <button
                      type="button"
                      onClick={() => setConflictChoices((p) => ({ ...p, [c.id]: 'elev' }))}
                      className={clsx(
                        'flex-1 py-1 rounded-lg border text-xs cursor-pointer',
                        chosen === 'elev'
                          ? 'border-brand bg-brand-soft text-brand-deep font-semibold'
                          : 'border-line text-muted-ink hover:bg-surface-hover'
                      )}
                    >
                      采纳立面实测
                    </button>
                  </div>
                )}
                {c.level != null && !canDecide && (
                  <button
                    type="button"
                    onClick={() => goToStep4AtLevel(c.level!)}
                    className="text-xs text-brand hover:underline cursor-pointer"
                  >
                    去第 4 步定位精修该层 →
                  </button>
                )}
              </div>
            )
          })}
        </div>
      </aside>
    </div>

    <footer className="h-13 shrink-0 px-5 bg-surface border-t border-line flex items-center justify-between text-xs">
      <button
        type="button"
        onClick={() => setStep(2)}
        className="px-3.5 py-1.5 rounded-lg border border-line text-secondary-ink hover:bg-surface-hover cursor-pointer"
      >
        ← 返回图层映射
      </button>
      <button
        type="button"
        disabled={Boolean(busyText)}
        onClick={() => handleApplyDecisions(true)}
        className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-brand text-white font-medium hover:bg-brand-hover disabled:opacity-40 cursor-pointer"
      >
        <Check className="w-3.5 h-3.5" />
        <span>保存平立剖校准，进入第 4 步异常精修 →</span>
      </button>
    </footer>
  </div>
)
