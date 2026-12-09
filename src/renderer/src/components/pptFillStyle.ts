import type { CSSProperties } from 'react'
import type { PptGradientFill } from '@shared/pptParser'

/** OOXML 角度自 x 轴顺时针；CSS `linear-gradient` 0deg 指向顶部，故整体 +90 */
export function pptGradientCss(gradient: PptGradientFill): string {
  const stops = gradient.stops.map((s) => `${s.colorHex} ${s.posPct}%`).join(', ')
  return gradient.radial
    ? `radial-gradient(circle, ${stops})`
    : `linear-gradient(${(gradient.angleDeg + 90) % 360}deg, ${stops})`
}

/** 填充优先级：图片 > 渐变 > 纯色，与 OOXML 里同时存在时的实际表现一致 */
export function pptFillStyle(fill: {
  hex?: string
  gradient?: PptGradientFill
  imageDataUrl?: string
}): CSSProperties | undefined {
  if (fill.imageDataUrl) {
    return {
      backgroundImage: `url("${fill.imageDataUrl}")`,
      backgroundSize: 'cover',
      backgroundPosition: 'center',
      backgroundRepeat: 'no-repeat'
    }
  }
  if (fill.gradient && fill.gradient.stops.length >= 2) {
    return { backgroundImage: pptGradientCss(fill.gradient) }
  }
  if (fill.hex) return { backgroundColor: fill.hex }
  return undefined
}
