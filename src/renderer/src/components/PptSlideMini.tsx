import React from 'react'
import type { PptSlideModel } from '@shared/pptParser'
import { pptFillStyle } from './pptFillStyle'
import { PptChartView } from './PptChartView'
import { PptDiagramView } from './PptDiagramView'

/**
 * 缩略栏用的只读缩略图：按百分比定位重画元素盒子。
 * 不追求像素级还原（图表/SmartArt 仍是占位），但比「前 18 个字」能看出页面版式。
 */
export const PptSlideMini = React.memo(function PptSlideMini({
  slide,
  aspectRatio
}: {
  slide: PptSlideModel
  aspectRatio: number
}) {
  return (
    <div
      className="relative w-full overflow-hidden bg-white"
      style={{
        aspectRatio: String(aspectRatio || 16 / 9),
        ...pptFillStyle({
          hex: slide.backgroundHex,
          gradient: slide.backgroundGradient,
          imageDataUrl: slide.backgroundImageDataUrl
        })
      }}
    >
      {slide.elements.map((el) => (
        <div
          key={el.elementId}
          className="absolute overflow-hidden"
          style={{
            left: `${el.xPct}%`,
            top: `${el.yPct}%`,
            width: `${el.wPct}%`,
            height: `${el.hPct}%`,
            ...pptFillStyle({
              hex: el.fillHex,
              gradient: el.fillGradient,
              imageDataUrl: el.fillImageDataUrl
            }),
            ...(el.rotationDeg
              ? { transform: `rotate(${el.rotationDeg}deg)`, transformOrigin: 'center' }
              : {})
          }}
        >
          {el.kind === 'image' && el.imageDataUrl ? (
            <img
              src={el.imageDataUrl}
              alt=""
              draggable={false}
              className="w-full h-full object-contain"
            />
          ) : el.kind === 'chart' && el.chart ? (
            <PptChartView chart={el.chart} compact />
          ) : el.kind === 'diagram' ? (
            <PptDiagramView shapes={el.diagramShapes} items={el.diagramItems} compact />
          ) : el.text ? (
            <div className="w-full h-full text-[5px] leading-[1.1] text-black/80 break-words">
              {el.text}
            </div>
          ) : null}
        </div>
      ))}
    </div>
  )
})
