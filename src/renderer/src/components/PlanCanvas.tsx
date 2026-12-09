import React from 'react'
import clsx from 'clsx'
import {
  ROOF_FORMS,
  type PlanDoc,
  type PRoof,
  type POpening,
  type PSiteCanopy,
  type PSiteRamp,
  type PSiteStep,
  type PSiteTrim,
  type Pt,
  type ReviewPrep,
  type Selection,
  openingPolyline,
  polygonCentroid,
  projectOnWall,
  roomLabelPoint,
  wallPolyline
} from './planReviewModel'
import { OPENING_COLORS, type Drag, type RoofDraw, type SiteDraw, type Tool } from './planReviewShared'

export interface PlanCanvasProps {
  doc: PlanDoc
  prep: ReviewPrep
  tab: 'props' | 'roof' | 'site' | 'issues' | 'layers'
  tool: Tool
  sel: Selection | null
  selWall: PlanDoc['walls'][number] | null
  selRoom: PlanDoc['rooms'][number] | null
  selRoof: PRoof | null
  show: Record<'rooms' | 'openings' | 'columns' | 'stairs' | 'railings' | 'site' | 'axes' | 'roof' | 'roofs', boolean>
  view: { x: number; y: number; w: number; h: number }
  px: number
  fontSize: number
  handle: number
  ex0: number
  ey0: number
  ex1: number
  ey1: number
  backdrop: string | null
  backdropOpacity: number
  overlayWallPath: string
  overlayLabel?: string
  highlightLayerPath: string
  activeHighlightLayer: string | null
  layerVectorTotals: Record<string, number> | undefined
  activeIssue: ReviewPrep['issues'][number] | null
  issueOpen: ReviewPrep['issues']
  roofDraw: RoofDraw | null
  siteDraw: SiteDraw | null
  wallStart: Pt | null
  newWallThickness: number
  cursor: Pt | null
  snapHint: string | undefined
  toast: string | null
  wallsById: Map<string, PlanDoc['walls'][number]>
  svgRef: React.RefObject<SVGSVGElement | null>
  onBackgroundDown: (e: React.PointerEvent<SVGSVGElement>) => void
  onMove: (e: React.PointerEvent<SVGSVGElement>) => void
  onUp: (e: React.PointerEvent<SVGSVGElement>) => void
  onPick: (e: React.PointerEvent, next: Selection, drag?: Drag) => void
  onWallDown: (e: React.PointerEvent, wallId: string) => void
  beginDrag: (e: React.PointerEvent, drag: Drag) => void
  toPlan: (clientX: number, clientY: number) => Pt
  setCursor: (p: Pt | null) => void
  setSel: (s: Selection | null) => void
}

const S = (p: Pt): Pt => [p[0], -p[1]]

/** 平面审核画布：SVG 图元渲染与指针事件接线（自 PlanReviewModal.tsx 原样外移，P1-2 第二批） */
export const PlanCanvas: React.FC<PlanCanvasProps> = (props) => {
  const {
    doc, prep, tab, tool, sel, selWall, selRoom, selRoof, show,
    view, px, fontSize, handle, ex0, ey0, ex1, ey1,
    backdrop, backdropOpacity, overlayWallPath, highlightLayerPath,
    activeHighlightLayer, layerVectorTotals, activeIssue, issueOpen,
    roofDraw, siteDraw, wallStart, newWallThickness, cursor, snapHint, toast,
    wallsById, svgRef,
    onBackgroundDown, onMove, onUp, onPick, onWallDown, beginDrag, toPlan,
    setCursor, setSel
  } = props
  return (
            <svg
              ref={svgRef}
              className={clsx('absolute inset-0 w-full h-full select-none', tool === 'select' && !roofDraw ? 'cursor-grab' : 'cursor-crosshair')}
              viewBox={`${view.x} ${view.y} ${view.w} ${view.h}`}
              preserveAspectRatio="xMidYMid meet"
              onPointerDown={onBackgroundDown}
              onPointerMove={onMove}
              onPointerUp={onUp}
              onPointerLeave={() => setCursor(null)}
              onContextMenu={(e) => e.preventDefault()}
            >
              <rect x={ex0} y={-ey1} width={ex1 - ex0} height={ey1 - ey0} fill="#ffffff" />
              {backdrop && (
                <image href={backdrop} x={ex0} y={-ey1} width={ex1 - ex0} height={ey1 - ey0} preserveAspectRatio="none" opacity={backdropOpacity} style={{ pointerEvents: 'none' }} />
              )}

              {/* 2D 相邻楼层半透明叠图（用于核对层间轴网/外墙是否错位） */}
              {overlayWallPath && (
                <path
                  d={overlayWallPath}
                  fill="none"
                  stroke="#f97316"
                  strokeWidth={2.2 * px}
                  strokeOpacity={0.55}
                  strokeDasharray={`${8 * px} ${5 * px}`}
                  style={{ pointerEvents: 'none' }}
                />
              )}

              {/* 单层轻量矢量悬停高亮（60fps 单 Path 叠加在 PNG 底图上） */}
              {highlightLayerPath && (
                <g style={{ pointerEvents: 'none' }}>
                  <path d={highlightLayerPath} fill="none" stroke="rgba(239,68,68,0.28)" strokeWidth={6 * px} strokeLinecap="round" />
                  <path d={highlightLayerPath} fill="none" stroke="#ef4444" strokeWidth={2.2 * px} strokeLinecap="round" />
                </g>
              )}

              {/* 当前定位的待核异常项醒目瞄准圈 */}
              {activeIssue?.point && (
                <g style={{ pointerEvents: 'none' }}>
                  <circle cx={S(activeIssue.point)[0]} cy={S(activeIssue.point)[1]} r={26 * px} fill="rgba(239,68,68,0.12)" stroke="#dc2626" strokeWidth={2.2 * px} strokeDasharray={`${6 * px} ${4 * px}`} />
                  <circle cx={S(activeIssue.point)[0]} cy={S(activeIssue.point)[1]} r={6 * px} fill="#dc2626" />
                </g>
              )}

              {/* 屋面外轮廓 */}
              {show.roof && doc.roof?.outline && (
                <polygon points={doc.roof.outline.map((p) => S(p).join(',')).join(' ')} fill="none" stroke="#0891b2" strokeDasharray={`${8 * px} ${5 * px}`} strokeWidth={1.5 * px} style={{ pointerEvents: 'none' }} />
              )}

              {/* 轴网 */}
              {show.axes &&
                (doc.axes?.lines ?? []).map((a) => {
                  const far = 1e6
                  const p0 = S([a.point[0] - a.dir[0] * far, a.point[1] - a.dir[1] * far])
                  const p1 = S([a.point[0] + a.dir[0] * far, a.point[1] + a.dir[1] * far])
                  const lp = S(a.point)
                  return (
                    <g key={`axis-${a.label}`} style={{ pointerEvents: 'none' }}>
                      <line x1={p0[0]} y1={p0[1]} x2={p1[0]} y2={p1[1]} stroke="#a855f7" strokeWidth={0.8 * px} strokeDasharray={`${10 * px} ${4 * px} ${2 * px} ${4 * px}`} />
                      <text x={lp[0]} y={lp[1]} fontSize={fontSize} fill="#7e22ce">
                        {a.label}
                      </text>
                    </g>
                  )
                })}

              {/* 房间 */}
              {show.rooms &&
                doc.rooms.map((r) => {
                  const selected = sel?.kind === 'room' && sel.id === r.id
                  const isVoid = r.type === 'void'
                  const fill = isVoid
                    ? 'rgba(148,163,184,0.12)'
                    : r.confidence === 'low'
                      ? 'rgba(239,68,68,0.14)'
                      : r.confidence === 'medium'
                        ? 'rgba(245,158,11,0.14)'
                        : 'rgba(16,185,129,0.10)'
                  if (r.polygon.length < 3) return null
                  const xs = r.polygon.map((p) => p[0])
                  const ys = r.polygon.map((p) => p[1])
                  const [vx0, vy0, vx1, vy1] = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]
                  return (
                    <g key={`room-${r.id}`}>
                      <polygon
                        points={r.polygon.map((p) => S(p).join(',')).join(' ')}
                        fill={fill}
                        stroke={selected ? '#0f766e' : 'rgba(15,118,110,0.35)'}
                        strokeWidth={(selected ? 2.5 : 1) * px}
                        strokeDasharray={r.manual_polygon ? undefined : `${6 * px} ${4 * px}`}
                        onPointerDown={(e) => onPick(e, { kind: 'room', id: r.id }, { kind: 'pan', startClient: [e.clientX, e.clientY], startView: view })}
                      />
                      {isVoid && (
                        <g style={{ pointerEvents: 'none' }} stroke="#64748b" strokeWidth={px} strokeDasharray={`${6 * px} ${4 * px}`}>
                          <line x1={vx0} y1={-vy0} x2={vx1} y2={-vy1} />
                          <line x1={vx0} y1={-vy1} x2={vx1} y2={-vy0} />
                        </g>
                      )}
                    </g>
                  )
                })}

              {/* 室外场地与外附装饰（台阶 / 坡道 / 雨篷 / 装饰壁柱） */}
              {show.site && doc.site && (
                <g>
                  {(doc.site.steps ?? []).map((st) => {
                    const selected = sel?.kind === 'site-step' && sel.id === st.id
                    return (
                      <g key={`sstep-${st.id}`} onPointerDown={(e) => onPick(e, { kind: 'site-step', id: st.id }, { kind: 'site-step', id: st.id, grab: toPlan(e.clientX, e.clientY), base: doc })}>
                        <polygon points={st.box.map((p) => S(p).join(',')).join(' ')} fill="rgba(217,119,6,0.10)" stroke={selected ? '#b45309' : '#d97706'} strokeWidth={(selected ? 2.4 : 1.2) * px} />
                        {(st.treads ?? []).map((t, ti) => (
                          <polygon key={`st-tr-${ti}`} points={t.polygon.map((p) => S(p).join(',')).join(' ')} fill="none" stroke="#f59e0b" strokeWidth={0.8 * px} style={{ pointerEvents: 'none' }} />
                        ))}
                        {(() => {
                          const c = S(polygonCentroid(st.box))
                          return (
                            <text x={c[0]} y={c[1]} fontSize={fontSize * 0.9} textAnchor="middle" fill="#b45309" style={{ pointerEvents: 'none' }}>
                              {`台阶 ${st.id} (${st.count}级)`}
                            </text>
                          )
                        })()}
                      </g>
                    )
                  })}
                  {(doc.site.ramps ?? []).map((rm) => {
                    const selected = sel?.kind === 'site-ramp' && sel.id === rm.id
                    return (
                      <g key={`sramp-${rm.id}`} onPointerDown={(e) => onPick(e, { kind: 'site-ramp', id: rm.id }, { kind: 'site-ramp', id: rm.id, grab: toPlan(e.clientX, e.clientY), base: doc })}>
                        {(rm.segments ?? []).map((seg, si) => (
                          <polygon key={`rm-seg-${si}`} points={seg.polygon.map((p) => S(p).join(',')).join(' ')} fill="rgba(14,165,233,0.12)" stroke={selected ? '#0369a1' : '#0284c7'} strokeWidth={(selected ? 2.4 : 1.2) * px} />
                        ))}
                        {rm.points.length >= 2 && (
                          <polyline points={rm.points.map((p) => S(p).join(',')).join(' ')} fill="none" stroke="#0369a1" strokeWidth={1.5 * px} strokeDasharray={`${5 * px} ${3 * px}`} style={{ pointerEvents: 'none' }} />
                        )}
                      </g>
                    )
                  })}
                  {(doc.site.canopies ?? []).map((cp) => {
                    const selected = sel?.kind === 'site-canopy' && sel.id === cp.id
                    const c = S(polygonCentroid(cp.polygon))
                    return (
                      <g key={`scan-${cp.id}`} onPointerDown={(e) => onPick(e, { kind: 'site-canopy', id: cp.id }, { kind: 'site-canopy', id: cp.id, grab: toPlan(e.clientX, e.clientY), base: doc })}>
                        <polygon points={cp.polygon.map((p) => S(p).join(',')).join(' ')} fill="rgba(139,92,246,0.08)" stroke={selected ? '#6d28d9' : '#8b5cf6'} strokeWidth={(selected ? 2.4 : 1.3) * px} strokeDasharray={`${7 * px} ${4 * px}`} />
                        <text x={c[0]} y={c[1]} fontSize={fontSize * 0.9} textAnchor="middle" fill="#6d28d9" style={{ pointerEvents: 'none' }}>
                          {`雨篷 ${cp.id} (z=${cp.z})`}
                        </text>
                      </g>
                    )
                  })}
                  {(doc.site.trims ?? []).map((tm) => {
                    const selected = sel?.kind === 'site-trim' && sel.id === tm.id
                    return (
                      <polygon
                        key={`strim-${tm.id}`}
                        points={tm.polygon.map((p) => S(p).join(',')).join(' ')}
                        fill={selected ? '#b45309' : '#78716c'}
                        stroke="#292524"
                        strokeWidth={px}
                        onPointerDown={(e) => onPick(e, { kind: 'site-trim', id: tm.id }, { kind: 'site-trim', id: tm.id, grab: toPlan(e.clientX, e.clientY), base: doc })}
                      />
                    )
                  })}
                </g>
              )}

              {/* 楼梯 */}
              {show.stairs &&
                (doc.stairs ?? []).map((s) => {
                  const selected = sel?.kind === 'stair' && sel.id === s.id
                  return (
                    <g key={`stair-${s.id}`} onPointerDown={(e) => onPick(e, { kind: 'stair', id: s.id })}>
                      <polygon points={s.box.map((p) => S(p).join(',')).join(' ')} fill="rgba(100,116,139,0.10)" stroke={selected ? '#334155' : '#64748b'} strokeWidth={(selected ? 2.5 : 1.2) * px} />
                      {(s.flights ?? []).flatMap((f, fi) =>
                        f.steps.map((st, si) => (
                          <polygon key={`st-${fi}-${si}`} points={st.polygon.map((p) => S(p).join(',')).join(' ')} fill="none" stroke="#94a3b8" strokeWidth={0.7 * px} />
                        ))
                      )}
                      {(() => {
                        const c = roomLabelPoint({ id: s.id, name: '', polygon: s.box })
                        const q = S(c)
                        return (
                          <text x={q[0]} y={q[1]} fontSize={fontSize} textAnchor="middle" fill="#334155" style={{ pointerEvents: 'none' }}>
                            {`${s.id} ${s.type === 'double' ? '双跑' : '直跑'} ${s.direction > 0 ? '↑' : '↓'}${s.manual ? '（确认后重排）' : ''}`}
                          </text>
                        )
                      })()}
                    </g>
                  )
                })}

              {/* 墙 */}
              {doc.walls.map((w) => {
                const a = S(w.start)
                const b = S(w.end)
                const selected = sel?.kind === 'wall' && sel.id === w.id
                const stroke = selected ? '#1d4ed8' : w.manual ? '#7c3aed' : '#1f2937'
                return (
                  <g key={`wall-${w.id}`}>
                    {w.curve ? (
                      <polyline
                        points={wallPolyline(w).map((p) => S(p).join(',')).join(' ')}
                        fill="none"
                        stroke={stroke}
                        strokeOpacity={0.85}
                        strokeWidth={w.thickness}
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        style={{ pointerEvents: 'none' }}
                      />
                    ) : (
                      <line x1={a[0]} y1={a[1]} x2={b[0]} y2={b[1]} stroke={stroke} strokeOpacity={0.85} strokeWidth={w.thickness} strokeLinecap="square" style={{ pointerEvents: 'none' }} />
                    )}
                    {/* 命中带：墙很薄时也保证至少 10 像素宽好点 */}
                    <line x1={a[0]} y1={a[1]} x2={b[0]} y2={b[1]} stroke="transparent" strokeWidth={Math.max(w.thickness, 10 * px)} onPointerDown={(e) => onWallDown(e, w.id)} />
                  </g>
                )
              })}

              {/* 柱 */}
              {show.columns &&
                (doc.columns ?? []).map((c) => {
                  const selected = sel?.kind === 'column' && sel.id === c.id
                  return (
                    <rect
                      key={`col-${c.id}`}
                      x={c.center[0] - c.width / 2}
                      y={-c.center[1] - c.depth / 2}
                      width={c.width}
                      height={c.depth}
                      fill={selected ? '#16a34a' : '#4b5563'}
                      stroke="#111827"
                      strokeWidth={px}
                      onPointerDown={(e) => doc && onPick(e, { kind: 'column', id: c.id }, { kind: 'column', id: c.id, grab: toPlan(e.clientX, e.clientY), base: doc })}
                    />
                  )
                })}

              {/* 门窗 */}
              {show.openings &&
                doc.openings.map((o) => {
                  const w = wallsById.get(o.wall)
                  if (!w) return null
                  // 弧形墙上的门洞必须按弧采样，直线画会把洞口画成横穿弧线的弦
                  const pts = openingPolyline(o, w).map(S).map((p) => p.join(',')).join(' ')
                  const selected = sel?.kind === 'opening' && sel.id === o.id
                  const color = OPENING_COLORS[o.type] ?? '#ea580c'
                  return (
                    <g
                      key={`op-${o.id}`}
                      onPointerDown={(e) => {
                        if (!doc) return
                        const t = projectOnWall(toPlan(e.clientX, e.clientY), w).t - o.offset
                        onPick(e, { kind: 'opening', id: o.id }, { kind: 'opening', id: o.id, grabT: t, base: doc })
                      }}
                    >
                      <polyline points={pts} fill="none" stroke="#ffffff" strokeWidth={w.thickness + 2 * px} />
                      <polyline points={pts} fill="none" stroke={color} strokeWidth={Math.max(w.thickness * 0.45, 3 * px)} strokeOpacity={selected ? 1 : 0.85} />
                      {selected && <polyline points={pts} fill="none" stroke="#111827" strokeWidth={w.thickness + 6 * px} strokeOpacity={0.18} />}
                    </g>
                  )
                })}

              {/* 栏杆 */}
              {show.railings &&
                (doc.railings ?? []).map((rl) => {
                  const selected = sel?.kind === 'railing' && sel.id === rl.id
                  const pts = rl.points.map((p) => S([p[0], p[1]]).join(',')).join(' ')
                  return (
                    <g key={`rail-${rl.id}`} onPointerDown={(e) => onPick(e, { kind: 'railing', id: rl.id })}>
                      <polyline points={pts} fill="none" stroke={selected ? '#0369a1' : '#0ea5e9'} strokeWidth={(selected ? 4 : 2.5) * px} />
                      <polyline points={pts} fill="none" stroke="transparent" strokeWidth={12 * px} />
                    </g>
                  )
                })}

              {/* 坡屋顶：檐口轮廓 + 屋脊是人工画的，坡面 / 斜脊 / 天沟 / 山墙是确认后算出来再画回来的。
                  放在墙和房间之后才看得见（轮廓和墙中心线重合）；只有屋顶页签开着时才接点击，
                  免得平时抢了墙的点击 */}
              {show.roofs &&
                (doc.roofs ?? []).map((block) => {
                  const selected = sel?.kind === 'roof' && sel.id === block.id
                  const label = block.outline.length >= 3 ? polygonCentroid(block.outline) : null
                  const pickable = tab === 'roof' && tool === 'select' && !roofDraw
                  return (
                    <g
                      key={`roof-${block.id}`}
                      onPointerDown={(e) => {
                        if (!pickable || !doc || e.button !== 0) return
                        e.stopPropagation()
                        setSel({ kind: 'roof', id: block.id })
                      }}
                    >
                      {(block.faces ?? []).map((f, i) => (
                        <polygon
                          key={`rf-${i}`}
                          points={f.polygon.map((p) => S([p[0], p[1]]).join(',')).join(' ')}
                          fill="rgba(8,145,178,0.13)"
                          stroke="rgba(8,145,178,0.55)"
                          strokeWidth={0.9 * px}
                          style={{ pointerEvents: 'none' }}
                        />
                      ))}
                      {(block.gables ?? []).map((g, i) => (
                        <polygon key={`rg-${i}`} points={g.map((p) => S([p[0], p[1]]).join(',')).join(' ')} fill="rgba(120,113,108,0.22)" stroke="none" style={{ pointerEvents: 'none' }} />
                      ))}
                      {(block.creases ?? []).map((c, i) => (
                        <line
                          key={`rc-${i}`}
                          x1={S([c.points[0][0], c.points[0][1]])[0]}
                          y1={S([c.points[0][0], c.points[0][1]])[1]}
                          x2={S([c.points[1][0], c.points[1][1]])[0]}
                          y2={S([c.points[1][0], c.points[1][1]])[1]}
                          stroke={c.kind === 'valley' ? '#0369a1' : '#7c3aed'}
                          strokeWidth={1.3 * px}
                          strokeDasharray={`${5 * px} ${4 * px}`}
                          style={{ pointerEvents: 'none' }}
                        />
                      ))}
                      {block.outline.length >= 3 && (
                        <polygon
                          points={block.outline.map((p) => S(p).join(',')).join(' ')}
                          fill={selected ? 'rgba(8,145,178,0.10)' : 'none'}
                          stroke={selected ? '#0e7490' : '#0891b2'}
                          strokeWidth={(selected ? 2.6 : 1.8) * px}
                          strokeLinejoin="round"
                          style={{ pointerEvents: 'none' }}
                        />
                      )}
                      {block.ridge && (
                        <line
                          x1={S(block.ridge[0])[0]}
                          y1={S(block.ridge[0])[1]}
                          x2={S(block.ridge[1])[0]}
                          y2={S(block.ridge[1])[1]}
                          stroke="#b91c1c"
                          strokeWidth={(selected ? 3.2 : 2.4) * px}
                          strokeLinecap="round"
                          style={{ pointerEvents: 'none' }}
                        />
                      )}
                      {block.ridge_line && (
                        <line
                          x1={S([block.ridge_line[0][0], block.ridge_line[0][1]])[0]}
                          y1={S([block.ridge_line[0][0], block.ridge_line[0][1]])[1]}
                          x2={S([block.ridge_line[1][0], block.ridge_line[1][1]])[0]}
                          y2={S([block.ridge_line[1][0], block.ridge_line[1][1]])[1]}
                          stroke="#b91c1c"
                          strokeWidth={1.5 * px}
                          strokeDasharray={`${7 * px} ${4 * px}`}
                          style={{ pointerEvents: 'none' }}
                        />
                      )}
                      {label && (
                        <text
                          x={S(label)[0]}
                          y={S(label)[1]}
                          fontSize={fontSize}
                          textAnchor="middle"
                          fill="#0e7490"
                          fontWeight={700}
                          stroke="#ffffff"
                          strokeWidth={3 * px}
                          paintOrder="stroke"
                          style={{ pointerEvents: 'none' }}
                        >
                          {`${block.name ?? '屋面'} ${ROOF_FORMS.find((f) => f.value === block.form)?.label ?? ''} ${block.pitch}°${block.area_m2 ? ` · ${block.area_m2}㎡` : ''}`}
                        </text>
                      )}
                      {/* 命中带：上面的图形都是 pointerEvents:none，靠轮廓上这条透明描边接点击 */}
                      {pickable && block.outline.length >= 3 && (
                        <polygon points={block.outline.map((p) => S(p).join(',')).join(' ')} fill="none" stroke="transparent" strokeWidth={14 * px} />
                      )}
                    </g>
                  )
                })}

              {/* 房间名（可拖动种子点） */}
              {show.rooms &&
                doc.rooms.map((r) => {
                  const q = S(roomLabelPoint(r))
                  const selected = sel?.kind === 'room' && sel.id === r.id
                  return (
                    <g
                      key={`label-${r.id}`}
                      onPointerDown={(e) => doc && onPick(e, { kind: 'room', id: r.id }, r.manual_polygon ? undefined : { kind: 'room-seed', id: r.id, base: doc })}
                      className="cursor-move"
                    >
                      <circle cx={q[0]} cy={q[1]} r={4 * px} fill={selected ? '#0f766e' : '#14b8a6'} />
                      <text x={q[0] + 6 * px} y={q[1] - 4 * px} fontSize={fontSize} fill="#0f172a" fontWeight={600}>
                        {r.name}
                      </text>
                      <text x={q[0] + 6 * px} y={q[1] + fontSize} fontSize={fontSize * 0.85} fill="#475569">
                        {r.polygon.length >= 3 ? `${r.area_m2 ?? ''}㎡${r.confidence === 'low' ? ' 待核' : ''}` : '确认后按墙生成轮廓'}
                      </text>
                    </g>
                  )
                })}

              {/* 选中墙的端点控制柄 */}
              {selWall && tool === 'select' &&
                (['start', 'end'] as const).map((end) => {
                  const q = S(selWall[end])
                  return (
                    <rect
                      key={`h-${end}`}
                      x={q[0] - handle}
                      y={q[1] - handle}
                      width={handle * 2}
                      height={handle * 2}
                      fill="#ffffff"
                      stroke="#1d4ed8"
                      strokeWidth={1.5 * px}
                      className="cursor-move"
                      onPointerDown={(e) => {
                        if (!doc || e.button !== 0) return
                        e.stopPropagation()
                        beginDrag(e, { kind: 'wall-end', id: selWall.id, end, base: doc })
                      }}
                    />
                  )
                })}

              {/* 选中房间的顶点控制柄 */}
              {selRoom && tool === 'select' &&
                selRoom.polygon.map((p, index) => {
                  const q = S(p)
                  return (
                    <circle
                      key={`v-${index}`}
                      cx={q[0]}
                      cy={q[1]}
                      r={handle}
                      fill="#ffffff"
                      stroke="#0f766e"
                      strokeWidth={1.5 * px}
                      className="cursor-move"
                      onPointerDown={(e) => {
                        if (!doc || e.button !== 0) return
                        e.stopPropagation()
                        beginDrag(e, { kind: 'room-vertex', id: selRoom.id, index, base: doc })
                      }}
                    />
                  )
                })}

              {/* 选中屋顶的轮廓顶点 / 屋脊端点控制柄 */}
              {selRoof && tool === 'select' && (
                <>
                  {selRoof.outline.map((p, index) => {
                    const q = S(p)
                    return (
                      <rect
                        key={`rv-${index}`}
                        x={q[0] - handle}
                        y={q[1] - handle}
                        width={handle * 2}
                        height={handle * 2}
                        fill="#ffffff"
                        stroke="#0e7490"
                        strokeWidth={1.5 * px}
                        className="cursor-move"
                        onPointerDown={(e) => {
                          if (!doc || e.button !== 0) return
                          e.stopPropagation()
                          beginDrag(e, { kind: 'roof-vertex', id: selRoof.id, index, base: doc })
                        }}
                      />
                    )
                  })}
                  {selRoof.ridge &&
                    selRoof.ridge.map((p, i) => {
                      const q = S(p)
                      return (
                        <circle
                          key={`rr-${i}`}
                          cx={q[0]}
                          cy={q[1]}
                          r={handle}
                          fill="#ffffff"
                          stroke="#b91c1c"
                          strokeWidth={1.5 * px}
                          className="cursor-move"
                          onPointerDown={(e) => {
                            if (!doc || e.button !== 0) return
                            e.stopPropagation()
                            beginDrag(e, { kind: 'roof-ridge', id: selRoof.id, end: i === 0 ? 0 : 1, base: doc })
                          }}
                        />
                      )
                    })}
                </>
              )}

              {/* 室外场地绘制预览 */}
              {siteDraw && siteDraw.points.length > 0 && cursor && (
                <g style={{ pointerEvents: 'none' }}>
                  {siteDraw.kind === 'ramp' ? (
                    <polyline
                      points={[...siteDraw.points, cursor].map((p) => S(p).join(',')).join(' ')}
                      fill="none"
                      stroke="#0284c7"
                      strokeWidth={2 * px}
                      strokeDasharray={`${6 * px} ${4 * px}`}
                    />
                  ) : (
                    <rect
                      x={Math.min(siteDraw.points[0][0], cursor[0])}
                      y={-Math.max(siteDraw.points[0][1], cursor[1])}
                      width={Math.abs(cursor[0] - siteDraw.points[0][0])}
                      height={Math.abs(cursor[1] - siteDraw.points[0][1])}
                      fill="rgba(217,119,6,0.12)"
                      stroke="#d97706"
                      strokeWidth={1.8 * px}
                      strokeDasharray={`${6 * px} ${4 * px}`}
                    />
                  )}
                </g>
              )}

              {/* 屋顶绘制预览 */}
              {roofDraw && (
                <g style={{ pointerEvents: 'none' }}>
                  <polyline
                    points={[...roofDraw.points, ...(cursor ? [cursor] : [])].map((p) => S(p).join(',')).join(' ')}
                    fill="none"
                    stroke={roofDraw.kind === 'ridge' ? '#b91c1c' : '#0e7490'}
                    strokeWidth={2 * px}
                    strokeDasharray={`${6 * px} ${4 * px}`}
                  />
                  {roofDraw.points.map((p, i) => {
                    const q = S(p)
                    const first = i === 0 && roofDraw.kind === 'outline' && roofDraw.points.length >= 3
                    return <circle key={`rd-${i}`} cx={q[0]} cy={q[1]} r={(first ? 7 : 3.5) * px} fill="none" stroke={roofDraw.kind === 'ridge' ? '#b91c1c' : '#0e7490'} strokeWidth={1.5 * px} />
                  })}
                  {roofDraw.kind === 'outline' && roofDraw.points.length >= 3 && (
                    <line
                      x1={S(roofDraw.points[roofDraw.points.length - 1])[0]}
                      y1={S(roofDraw.points[roofDraw.points.length - 1])[1]}
                      x2={S(roofDraw.points[0])[0]}
                      y2={S(roofDraw.points[0])[1]}
                      stroke="#0e7490"
                      strokeOpacity={0.35}
                      strokeDasharray={`${4 * px} ${4 * px}`}
                      strokeWidth={px}
                    />
                  )}
                </g>
              )}

              {/* 画墙预览 */}
              {tool === 'wall' && wallStart && cursor && (
                <line
                  x1={wallStart[0]}
                  y1={-wallStart[1]}
                  x2={cursor[0]}
                  y2={-cursor[1]}
                  stroke="#7c3aed"
                  strokeOpacity={0.5}
                  strokeWidth={newWallThickness}
                  style={{ pointerEvents: 'none' }}
                />
              )}
              {tool === 'wall' && cursor && <circle cx={cursor[0]} cy={-cursor[1]} r={4 * px} fill="#7c3aed" style={{ pointerEvents: 'none' }} />}

              {/* 待核标记 */}
              {issueOpen.map((i, k) => {
                  if (!i.point) return null
                  const q = S(i.point)
                  return (
                    <g key={`iss-${i.id}`} style={{ pointerEvents: 'none' }}>
                      <circle cx={q[0]} cy={q[1]} r={11 * px} fill="none" stroke={i.level === 'warn' ? '#dc2626' : '#f59e0b'} strokeWidth={2 * px} />
                      <text x={q[0] + 12 * px} y={q[1] - 10 * px} fontSize={fontSize * 0.9} fill={i.level === 'warn' ? '#dc2626' : '#b45309'} fontWeight={700}>
                        {k + 1}
                      </text>
                    </g>
                  )
                })}
            </svg>
  )
}
