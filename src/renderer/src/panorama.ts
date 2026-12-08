/**
 * 全景模式（功能三）的纯逻辑：提示词约束段（与渲染参数段同为「带标记的尾段」约定，
 * 可叠加、可剥离、互不干扰）与全景查看器的角度数学。
 * 约束段写明等距圆柱投影（equirectangular）2:1、水平 360° 无缝衔接与建议尺寸——
 * 尺寸只是写给智能体的建议（出图尺寸最终由生图工具入参决定），不冒充已强制。
 */

export const PANORAMA_SIZE_HINT = '2048x1024'

export const PANORAMA_SEGMENT_TEXT =
  `全景模式：生成等距圆柱投影（equirectangular）全景图，画面宽高比严格 2:1，` +
  `水平 360° 全景，左右边缘无缝衔接（首尾相接不露接缝），垂直方向为完整上下视野，` +
  `地平线位于画面垂直正中，不要出现鱼眼畸变、不要拼接接缝、不要黑边；` +
  `如工具支持尺寸参数，建议使用 ${PANORAMA_SIZE_HINT}（2:1）。`

const SEGMENT_MARKER = '「全景模式」'
const SEGMENT_RE = /\n?「全景模式」[^\n]*/g

/** 把全景约束段作为独立尾段附加到提示词末尾（重复附加幂等，先剥旧段） */
export function applyPanoramaSegment(text: string): string {
  const base = stripPanoramaSegment(text).replace(/\s+$/, '')
  const segment = `${SEGMENT_MARKER}${PANORAMA_SEGMENT_TEXT}`
  return base ? `${base}\n${segment}` : segment
}

export function stripPanoramaSegment(text: string): string {
  return text.replace(SEGMENT_RE, '').replace(/\n{3,}/g, '\n\n')
}

export function extractPanoramaSegment(text: string): string | null {
  const m = SEGMENT_RE.exec(text)
  SEGMENT_RE.lastIndex = 0
  return m ? m[0].replace(/^\n/, '') : null
}

export function hasPanoramaSegment(text: string): boolean {
  return text.includes(SEGMENT_MARKER)
}

// ---------- 查看器角度数学 ----------

/** 俯仰角夹紧到 ±85°（避免翻到球极点） */
export function clampPitch(deg: number): number {
  return Math.min(85, Math.max(-85, deg))
}

/** 水平角归一化到 (-180, 180] */
export function normalizeYaw(deg: number): number {
  let y = deg % 360
  if (y > 180) y -= 360
  if (y <= -180) y += 360
  return y
}

/** 视场角夹紧（缩放范围） */
export function clampFov(deg: number): number {
  return Math.min(110, Math.max(30, deg))
}

/** 节点是否按全景图对待：显式标记优先，其次自然宽高比接近 2:1（1.9–2.1，21:9 宽图不再误判） */
export function looksLikePanorama(input: {
  panorama?: boolean
  naturalWidth?: number
  naturalHeight?: number
}): boolean {
  if (input.panorama) return true
  const { naturalWidth: w, naturalHeight: h } = input
  if (w && h && h > 0) {
    const ratio = w / h
    return ratio >= 1.9 && ratio <= 2.1
  }
  return false
}
