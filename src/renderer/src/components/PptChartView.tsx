import React from 'react'
import type { PptChartModel, PptChartType } from '@shared/pptParser'

const COLORS = ['#2563eb', '#ea580c', '#16a34a', '#9333ea', '#0891b2', '#ca8a04', '#dc2626', '#64748b']

/**
 * 原生图表预览：只用 chartN.xml 里的缓存数值画 SVG。
 * 支持柱 / 折线 / 面积 / 饼 / 散点与组合图；3D 图在解析层映射为对应的 2D 类型。
 */
export function PptChartView({
  chart,
  compact
}: {
  chart: PptChartModel
  compact?: boolean
}): React.ReactElement {
  const W = 400
  const H = 240
  const hasTitle = !compact && Boolean(chart.title)
  const padL = compact ? 4 : chart.valueAxisTitle ? 54 : 40
  const padR = compact ? 4 : 12
  const padT = compact ? 4 : hasTitle ? 30 : 14
  const padB = compact ? 4 : chart.categoryAxisTitle ? 48 : 34
  const plotW = W - padL - padR
  const plotH = H - padT - padB
  const values = chart.series.flatMap((s) => s.values)
  if (values.length === 0) {
    return <div className="w-full h-full flex items-center justify-center text-[10px] text-muted-ink">图表数据为空</div>
  }
  const maxV = Math.max(1, ...values)
  const minV = Math.min(0, ...values)
  const span = maxV - minV || 1
  const yOf = (v: number): number => padT + plotH - ((v - minV) / span) * plotH
  const n = Math.max(1, chart.categories.length)
  const typeOf = (s: { type?: PptChartType }): PptChartType => s.type ?? chart.type
  const barSeries = chart.series.filter((s) => typeOf(s) === 'bar')
  const groupW = plotW / n
  const barW = (groupW * 0.8) / Math.max(1, barSeries.length)

  const body: React.ReactNode[] = []
  if (chart.type === 'pie') {
    const series = chart.series[0]
    const total = series.values.reduce((a, b) => a + Math.max(0, b), 0) || 1
    const cx = padL + plotW / 2
    const cy = padT + plotH / 2
    const r = Math.min(plotW, plotH) / 2
    let start = -Math.PI / 2
    series.values.forEach((v, i) => {
      const angle = (Math.max(0, v) / total) * Math.PI * 2
      const end = start + angle
      const large = angle > Math.PI ? 1 : 0
      const x1 = cx + r * Math.cos(start)
      const y1 = cy + r * Math.sin(start)
      const x2 = cx + r * Math.cos(end)
      const y2 = cy + r * Math.sin(end)
      body.push(
        <path
          key={`slice-${i}`}
          d={`M ${cx} ${cy} L ${x1} ${y1} A ${r} ${r} 0 ${large} 1 ${x2} ${y2} Z`}
          fill={COLORS[i % COLORS.length]}
          stroke="#ffffff"
          strokeWidth={1}
        />
      )
      start = end
    })
  } else {
    // 坐标轴与网格（缩略图里省略，避免挤成一团）
    if (!compact) {
      for (let g = 0; g <= 4; g++) {
        const v = minV + (span * g) / 4
        const y = yOf(v)
        body.push(
          <line key={`grid-${g}`} x1={padL} y1={y} x2={padL + plotW} y2={y} stroke="#e5e7eb" strokeWidth={1} />
        )
        body.push(
          <text key={`label-${g}`} x={padL - 4} y={y + 3} textAnchor="end" fontSize={9} fill="#94a3b8">
            {Math.round(v * 100) / 100}
          </text>
        )
      }
    }
    chart.series.forEach((s, si) => {
      const color = COLORS[si % COLORS.length]
      const type = typeOf(s)
      if (type === 'bar') {
        const barIndex = barSeries.indexOf(s)
        s.values.forEach((v, i) => {
          const x = padL + i * groupW + groupW * 0.1 + barIndex * barW
          const top = yOf(Math.max(v, 0))
          const zero = yOf(0)
          body.push(
            <rect
              key={`bar-${si}-${i}`}
              x={x}
              y={Math.min(top, zero)}
              width={Math.max(1, barW * 0.92)}
              height={Math.max(1, Math.abs(zero - top))}
              fill={color}
            />
          )
        })
        return
      }
      const pts = s.values.map((v, i) => {
        const x = padL + (i + 0.5) * groupW
        return { x, y: yOf(v) }
      })
      if (type === 'area') {
        const base = yOf(Math.max(minV, 0))
        const d = `M ${pts[0].x} ${base} ${pts.map((p) => `L ${p.x} ${p.y}`).join(' ')} L ${pts[pts.length - 1].x} ${base} Z`
        body.push(<path key={`area-${si}`} d={d} fill={color} opacity={0.25} />)
      }
      if (type !== 'scatter') {
        body.push(
          <polyline
            key={`line-${si}`}
            points={pts.map((p) => `${p.x},${p.y}`).join(' ')}
            fill="none"
            stroke={color}
            strokeWidth={2}
          />
        )
      }
      if (type === 'scatter' || !compact) {
        pts.forEach((p, i) => (
          <circle key={`pt-${si}-${i}`} cx={p.x} cy={p.y} r={compact ? 1.2 : 2.5} fill={color} />
        ))
      }
    })
  }

  const legendY = chart.categoryAxisTitle ? H - 30 : H - 12
  const legend =
    !compact && chart.series.length > 1
      ? chart.series.map((s, i) => (
          <g key={`legend-${i}`}>
            <rect x={padL + i * 70} y={legendY} width={8} height={8} fill={COLORS[i % COLORS.length]} />
            <text x={padL + i * 70 + 11} y={legendY + 7} fontSize={9} fill="#64748b">
              {s.name.slice(0, 6)}
            </text>
          </g>
        ))
      : null

  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="w-full h-full" preserveAspectRatio="xMidYMid meet">
      {hasTitle && chart.title ? (
        <text x={W / 2} y={16} textAnchor="middle" fontSize={12} fill="#334155">
          {chart.title}
        </text>
      ) : null}
      {body}
      {!compact && chart.valueAxisTitle ? (
        <text
          transform={`rotate(-90 12 ${padT + plotH / 2})`}
          x={12}
          y={padT + plotH / 2}
          textAnchor="middle"
          fontSize={9}
          fill="#64748b"
        >
          {chart.valueAxisTitle}
        </text>
      ) : null}
      {!compact && chart.categoryAxisTitle ? (
        <text x={padL + plotW / 2} y={H - 6} textAnchor="middle" fontSize={9} fill="#64748b">
          {chart.categoryAxisTitle}
        </text>
      ) : null}
      {legend}
    </svg>
  )
}
