import React from 'react'
import clsx from 'clsx'
import { type PlanDoc, type Pt, type Selection, roundPt, tempId } from '../planReviewModel'
import { type RoofDraw, type SideTab, type SiteDraw, type Tool } from '../planReviewShared'
import { NumRow } from '../planReviewWidgets'

interface PlanSiteTabProps {
  doc: PlanDoc
  updateDoc: (mutate: (draft: PlanDoc) => void) => void
  siteDraw: SiteDraw | null
  setSiteDraw: (d: SiteDraw | null) => void
  setTool: (t: Tool) => void
  setRoofDraw: (d: RoofDraw | null) => void
  setWallStart: (p: Pt | null) => void
  setToast: (t: string | null) => void
  setSel: (s: Selection | null) => void
  setTab: (t: SideTab) => void
}

export const PlanSiteTab: React.FC<PlanSiteTabProps> = ({
  doc,
  updateDoc,
  siteDraw,
  setSiteDraw,
  setTool,
  setRoofDraw,
  setWallStart,
  setToast,
  setSel,
  setTab
}) => (
              <div className="space-y-3">
                <div className="text-subtle-ink leading-relaxed">
                  首层出入口的室外台阶、无障碍坡道、雨篷与装饰壁柱。纯室内户型留空即可（不会生成勒脚和场地构件）。
                </div>
                <div className="grid grid-cols-2 gap-1.5">
                  {(
                    [
                      ['step', '加室外台阶'],
                      ['ramp', '加无障碍坡道'],
                      ['canopy', '加入口雨篷'],
                      ['pilaster', '加装饰壁柱']
                    ] as const
                  ).map(([kind, label]) => (
                    <button
                      key={kind}
                      type="button"
                      onClick={() => {
                        setTool('select')
                        setRoofDraw(null)
                        setWallStart(null)
                        setSiteDraw({ kind, points: [] })
                        setToast(kind === 'ramp' ? '依次点坡底→坡顶中心线，按 Enter 完成' : '在门外依次点矩形两个对角点')
                      }}
                      className={clsx(
                        'py-1.5 px-2 rounded-lg border text-center cursor-pointer',
                        siteDraw?.kind === kind ? 'bg-shade-strong text-white border-shade-strong' : 'bg-surface-muted hover:bg-surface-hover border-line'
                      )}
                    >
                      + {label}
                    </button>
                  ))}
                </div>
                {siteDraw && (
                  <div className="rounded-lg bg-brand-soft border border-brand-border p-2 text-brand-deep space-y-1.5">
                    <div>
                      {siteDraw.kind === 'ramp'
                        ? `正在画坡道中心线（已点 ${siteDraw.points.length} 点），至少 2 点后按回车或点下方按钮结束`
                        : `正在画区域：请点${siteDraw.points.length === 0 ? '第一个角点（贴墙侧）' : '对角终点（朝外侧）'}`}
                    </div>
                    <div className="flex gap-1.5">
                      {siteDraw.kind === 'ramp' && siteDraw.points.length >= 2 && (
                        <button
                          type="button"
                          onClick={() => {
                            const id = tempId('RP')
                            const gz = doc.site?.ground_elevation && doc.site.ground_elevation < -20 ? doc.site.ground_elevation : -450
                            updateDoc((d) => {
                              d.site = d.site ?? {}
                              d.site.ramps = [...(d.site.ramps ?? []), { id, points: siteDraw.points.map(roundPt), width: 1500, z_start: gz, z_end: -20, curb_height: 100, handrail: true, manual: true }]
                            })
                            setSiteDraw(null)
                            setSel({ kind: 'site-ramp', id })
                            setTab('props')
                          }}
                          className="flex-1 py-1 rounded bg-brand text-white cursor-pointer"
                        >
                          完成坡道
                        </button>
                      )}
                      <button type="button" onClick={() => setSiteDraw(null)} className="flex-1 py-1 rounded bg-surface border border-line-strong text-secondary-ink cursor-pointer">
                        取消
                      </button>
                    </div>
                  </div>
                )}
                <div className="rounded-lg border border-line p-2.5 space-y-2">
                  <NumRow
                    label="默认室外标高"
                    value={doc.site?.ground_elevation ?? 0}
                    onChange={(v) =>
                      updateDoc((d) => {
                        if (v === 0 && !d.site?.steps?.length && !d.site?.ramps?.length && !d.site?.canopies?.length && !d.site?.trims?.length) {
                          delete d.site
                        } else {
                          d.site = { ...(d.site ?? {}), ground_elevation: Math.min(0, v) }
                        }
                      })
                    }
                  />
                  <div className="text-subtle-ink">0 表示室内平接无勒脚；负值（如 -450、-150）在首层外轮廓生成对应高差勒脚。</div>
                </div>
              </div>
)
