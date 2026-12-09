/**
 * 对话生图「出图参数」段（功能一补全）：画幅 / 张数 / Seed / 负向词 / 重绘强度。
 * 与渲染器参数、全景、视频开关同一「定界段」约定——托管在输入文本末尾，
 * 开启时整段替换、关闭时整段剥离；智能体读到该段后把值传给 generate_image 的
 * size / batch / seed / negative_prompt 参数，重绘强度传给 edit_image_with_ref 的 strength，
 * 而不是只当成提示词正文。
 */

export interface ImageGenParamSelection {
  /** 画幅尺寸，如 1024x1024 / 1536x1024 / 2048x1024 */
  size?: string
  /** 出图张数 1–4 */
  count?: number
  /** 随机种子（支持 seed 的渠道生效） */
  seed?: number
  /** 负向提示词（支持 negative_prompt 的渠道生效） */
  negative?: string
  /** 重绘强度 0–1（图生图/局部重绘生效，越小越贴近原图） */
  strength?: number
}

export const IMAGE_SIZE_OPTIONS: Array<{ label: string; size: string }> = [
  { label: '1:1 方图（1024×1024）', size: '1024x1024' },
  { label: '3:2 横图（1536×1024）', size: '1536x1024' },
  { label: '2:3 竖图（1024×1536）', size: '1024x1536' },
  { label: '全景 2:1（2048×1024）', size: '2048x1024' },
  { label: '4:3 横图（1024×768）', size: '1024x768' }
]

const SEGMENT_MARKER = '「出图参数」'
const SEGMENT_RE = /\n?「出图参数」[^\n]*/g

export function hasImageGenParams(text: string): boolean {
  return text.includes(SEGMENT_MARKER)
}

export function stripImageGenParams(text: string): string {
  return text.replace(SEGMENT_RE, '').replace(/\n{3,}/g, '\n\n')
}

/** 从已有文本里读回参数（面板打开时回显上次选择） */
export function extractImageGenParams(text: string): ImageGenParamSelection {
  const m = /「出图参数」([^\n]*)/.exec(text)
  const sel: ImageGenParamSelection = {}
  if (!m) return sel
  const body = m[1]
  const size = /画幅\s*([0-9]+x[0-9]+)/i.exec(body)
  if (size) sel.size = size[1].toLowerCase()
  const count = /张数\s*(\d+)/.exec(body)
  if (count) sel.count = Math.min(4, Math.max(1, Number(count[1])))
  const seed = /Seed\s*(-?\d+)/i.exec(body)
  if (seed) sel.seed = Number(seed[1])
  const neg = /负向词：([^；。]+)/.exec(body)
  if (neg) sel.negative = neg[1].trim()
  const strength = /重绘强度\s*(0?\.\d+|1(?:\.0+)?|0|1)/.exec(body)
  if (strength) sel.strength = Math.min(1, Math.max(0, Number(strength[1])))
  return sel
}

/**
 * 生成/替换参数段；没有任何有效值时返回剥离后的正文（等同关闭）。
 * 文案明确告诉智能体这是结构化参数，必须传进工具参数而不是只当正文。
 */
export function applyImageGenParams(text: string, sel: ImageGenParamSelection): string {
  const base = stripImageGenParams(text).replace(/\s+$/, '')
  const parts: string[] = []
  if (sel.size) parts.push(`画幅 ${sel.size}`)
  if (sel.count && sel.count > 1) parts.push(`张数 ${sel.count}`)
  if (sel.seed !== undefined && Number.isFinite(sel.seed)) parts.push(`Seed ${Math.trunc(sel.seed)}`)
  const neg = sel.negative?.trim()
  if (neg) parts.push(`负向词：${neg}`)
  if (sel.strength !== undefined && Number.isFinite(sel.strength)) {
    parts.push(`重绘强度 ${Math.min(1, Math.max(0, sel.strength)).toFixed(2)}`)
  }
  if (parts.length === 0) return base
  const segment = `${SEGMENT_MARKER}${parts.join('；')}。调用 generate_image 时必须把 size / batch / seed / negative_prompt 传进对应参数；重绘强度传给 edit_image_with_ref 的 strength（仅图生图/局部修改有效）；不要只当提示词正文，不支持的渠道会忽略相应参数。`
  return base ? `${base}\n${segment}` : segment
}
